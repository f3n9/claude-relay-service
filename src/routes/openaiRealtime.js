const http = require('http')
const { randomUUID } = require('crypto')
const express = require('express')
const { WebSocket, WebSocketServer } = require('ws')

// Azure GA voice endpoints do not use the Responses API version.
function azureVoiceTarget(url, live, model) {
  if (
    !['.openai.azure.com', '.services.ai.azure.com', '.cognitiveservices.azure.com'].some(
      (suffix) => url.hostname.endsWith(suffix)
    )
  ) {
    return false
  }
  url.pathname = live ? '/openai/v1/live/sessions' : '/openai/v1/realtime'
  url.searchParams.delete('api-version')
  url.searchParams.delete('model')
  if (!live && model) {
    url.searchParams.set('model', model)
  }
  return true
}

function liveDeployment(model, override) {
  return model === 'gpt-live-1.1-codex' && override ? override : model
}

function liveStart(data, model) {
  const event = JSON.parse(data.toString())
  if (
    !['session.update', 'session.start'].includes(event?.type) ||
    !event.session ||
    typeof event.session !== 'object' ||
    Array.isArray(event.session) ||
    !model
  ) {
    throw new Error('Expected Live session configuration')
  }
  return JSON.stringify({ ...event, type: 'session.start', session: { ...event.session, model } })
}

function bridge(source, target, firstFrame) {
  source.on('message', (data, binary) => {
    if (target.readyState !== WebSocket.OPEN) {
      return
    }
    if (target.bufferedAmount > 8 * 1024 * 1024) {
      source.close(1013)
      return
    }
    if (firstFrame) {
      try {
        target.send(firstFrame(data))
        firstFrame = null
      } catch {
        source.close(1008, 'Invalid Live session configuration')
      }
      return
    }
    target.send(data, { binary })
  })
  source.once('close', (code) => target.close(code === 1000 ? 1000 : 1011))
  source.on('error', () => target.terminate())
}

function attachRealtime(
  server,
  {
    authenticateApiKey,
    checkOpenAIPermissions,
    getOpenAIAuthToken,
    createProxyAgent,
    logger,
    apiKeyService
  }
) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 })
  const app = express()
  app.disable('x-powered-by')
  app.get(
    ['/openai', '/openai/realtime', '/openai/v1/realtime', '/openai/live', '/openai/v1/live'],
    authenticateApiKey,
    async (req, res) => {
      const { socket } = req
      const fail = (status) => {
        if (!socket.destroyed && !res.headersSent && res.socket) {
          res.status(status).set('Connection', 'close').end()
        }
      }
      try {
        if (!checkOpenAIPermissions(req.apiKey)) {
          return fail(403)
        }
        const query = new URLSearchParams(req.url.split('?')[1])
        const model = query.get('model')
        const intent = query.get('intent')
        const live =
          /\/live\/?$/.test(req.path) ||
          (!/\/realtime\/?$/.test(req.path) && model?.startsWith('gpt-live-'))
        const endpoint = live ? 'live' : 'realtime'
        const key = req.apiKey
        if (key.enableModelRestriction === true || key.enableModelRestriction === 'true') {
          if (!model || key.restrictedModels?.includes(model)) {
            return fail(403)
          }
        }
        const session = req.headers['x-session-id'] || req.headers.session_id
        const { account, accountId, accountType, accessToken, proxy } = await getOpenAIAuthToken(
          key,
          session,
          model
        )
        if (socket.destroyed) {
          return
        }
        const api = accountType === 'openai-responses'
        const url = new URL(api ? account.baseApi : 'https://chatgpt.com/backend-api/codex')
        const prefix = url.pathname.replace(/\/+$/, '')
        url.pathname = `${prefix}${api && !prefix.endsWith('/v1') ? '/v1' : ''}/${endpoint}`
        url.protocol = url.protocol === 'http:' ? 'ws:' : 'wss:'
        if (model) {
          url.searchParams.set('model', model)
        }
        if (intent) {
          url.searchParams.set('intent', intent)
        }
        if (api && account.apiVersion && url.hostname !== 'api.openai.com') {
          url.searchParams.set('api-version', account.apiVersion)
        }
        const azure = api && azureVoiceTarget(url, live, model)
        const deployment =
          azure && live ? liveDeployment(model, process.env.AZURE_OPENAI_LIVE_DEPLOYMENT) : model
        if (
          azure &&
          live &&
          (!deployment ||
            (key.enableModelRestriction &&
              key.enableModelRestriction !== 'false' &&
              key.restrictedModels?.includes(deployment)))
        ) {
          return fail(deployment ? 403 : 400)
        }
        const headers = azure
          ? { 'api-key': account.apiKey }
          : { authorization: `Bearer ${api ? account.apiKey : accessToken}` }
        if (!api) {
          headers['chatgpt-account-id'] = account.accountId || account.chatgptUserId || accountId
        }
        for (const name of [
          'openai-beta',
          'openai-alpha',
          'x-session-id',
          'user-agent',
          'originator',
          'version'
        ]) {
          if (req.headers[name]) {
            headers[name] = req.headers[name]
          }
        }
        const upstream = new WebSocket(url, {
          headers,
          agent: proxy ? createProxyAgent(proxy) : undefined,
          handshakeTimeout: 12000,
          maxPayload: 16 * 1024 * 1024
        })
        socket.once('close', () => upstream.terminate())
        socket.once('end', () => socket.destroy())
        let rejected = false
        upstream.once('unexpected-response', (_, response) => {
          const status = response.statusCode
          rejected = true
          let redirectHost
          if (response.headers.location) {
            try {
              redirectHost = new URL(response.headers.location, url).hostname
            } catch {
              redirectHost = 'invalid'
            }
          }
          logger?.warn('Realtime upstream rejected handshake', {
            upgradeId: req.upgradeTrace.upgradeId,
            accountId,
            endpoint,
            status,
            host: url.hostname,
            path: url.pathname,
            model: deployment,
            redirectHost,
            requestId: response.headers['apim-request-id'] || response.headers['x-request-id']
          })
          response.destroy()
          upstream.terminate()
          fail(status >= 400 ? status : 502)
        })
        upstream.on('error', (err) => {
          if (rejected) {
            return
          }
          logger?.warn('Realtime upstream connection error', {
            accountId,
            endpoint,
            code: err.code
          })
          fail(502)
        })
        upstream.once('open', () => {
          if (socket.destroyed) {
            upstream.terminate()
            return
          }
          res.detachSocket(socket)
          socket.once('close', () => res.emit('close'))
          wss.handleUpgrade(req, socket, req.upgradeHead, (client) => {
            logger?.info('WebSocket upgrade accepted', {
              ...req.upgradeTrace,
              accountId,
              endpoint,
              status: 101
            })
            bridge(client, upstream, azure && live ? (data) => liveStart(data, deployment) : null)
            bridge(upstream, client)
            upstream.on('message', (data, binary) => {
              if (binary) {
                return
              }
              let event
              try {
                event = JSON.parse(data.toString())
              } catch {
                return
              }
              if (event?.type !== 'response.done') {
                return
              }
              const usage = event.response?.usage
              if (!usage) {
                return
              }
              const cached = usage.input_token_details?.cached_tokens || 0
              apiKeyService
                .recordUsage(
                  key.id,
                  Math.max(0, (usage.input_tokens || 0) - cached),
                  usage.output_tokens || 0,
                  0,
                  cached,
                  event.response.model || deployment || 'gpt-realtime',
                  accountId,
                  accountType
                )
                .catch(() => logger.warn('Realtime usage recording failed', { accountId }))
            })
          })
        })
      } catch (err) {
        logger?.warn('Realtime setup failed', { code: err.code })
        fail(err.statusCode || 502)
      }
    }
  )
  server.on('upgrade', (req, socket, head) => {
    const path = req.url.split('?')[0].slice(0, 160)
    const trace = { upgradeId: randomUUID(), path }
    req.upgradeTrace = trace
    logger?.info('WebSocket upgrade received', trace)
    socket.on('error', () => socket.destroy())
    if (
      req.headers.upgrade?.toLowerCase() !== 'websocket' ||
      req.method !== 'GET' ||
      !req.headers['sec-websocket-key']
    ) {
      return socket.destroy()
    }
    // Upgrade requests bypass Express. Keep the auth response alive until the socket closes.
    const res = new http.ServerResponse(req)
    res.assignSocket(socket)
    res.once('finish', () => {
      logger?.warn('WebSocket upgrade rejected', { ...trace, status: res.statusCode })
      socket.end()
    })
    socket.setTimeout(0)
    req.upgradeHead = head
    app(req, res)
  })
}
module.exports = { attachRealtime, azureVoiceTarget, liveDeployment, liveStart }

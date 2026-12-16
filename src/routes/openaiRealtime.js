const http = require('http')
const express = require('express')
const { WebSocket, WebSocketServer } = require('ws')

function bridge(source, target) {
  source.on('message', (data, binary) => {
    if (target.readyState !== WebSocket.OPEN) {
      return
    }
    if (target.bufferedAmount > 8 * 1024 * 1024) {
      source.close(1013)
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
        const headers = { authorization: `Bearer ${api ? account.apiKey : accessToken}` }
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
        upstream.once('unexpected-response', (_, response) => {
          const status = response.statusCode
          logger?.warn('Realtime upstream rejected handshake', { accountId, endpoint, status })
          response.destroy()
          upstream.terminate()
          fail(status >= 400 ? status : 502)
        })
        upstream.on('error', (err) => {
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
            bridge(client, upstream)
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
                  event.response.model || model || 'gpt-realtime',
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
    res.once('finish', () => socket.end())
    socket.setTimeout(0)
    req.upgradeHead = head
    app(req, res)
  })
}
module.exports = { attachRealtime }

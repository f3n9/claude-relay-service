const http = require('http')
const { once } = require('events')
const { WebSocketServer, WebSocket } = require('ws')
const { attachRealtime } = require('../src/routes/openaiRealtime')

test('Codex voice upgrade authenticates before scheduling and relays both ways', async () => {
  const upstream = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await once(upstream, 'listening')
  const server = http.createServer()
  const account = {
    baseApi: `http://127.0.0.1:${upstream.address().port}/openai`,
    apiKey: 'provider-test'
  }
  const select = jest.fn(async () => ({ accountType: 'openai-responses', account }))
  attachRealtime(server, {
    authenticateApiKey(req, res, next) {
      if (!req.headers.authorization) {
        return res.sendStatus(401)
      }
      req.apiKey = { id: 'test' }
      next()
    },
    checkOpenAIPermissions: () => true,
    getOpenAIAuthToken: select
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `ws://127.0.0.1:${server.address().port}/openai`
  upstream.on('connection', (peer, req) => {
    peer.send(JSON.stringify([req.url, req.headers.authorization, req.headers.cookie]))
    peer.on('message', (data, binary) => peer.send(data, { binary }))
  })
  try {
    await expect(once(new WebSocket(`${base}/realtime`), 'open')).rejects.toThrow('401')
    await expect(once(new WebSocket(`${base}/responses`), 'open')).rejects.toThrow('404')
    expect(select).not.toHaveBeenCalled()
    for (const path of ['', '/realtime', '/v1/realtime', '/v1/live']) {
      const client = new WebSocket(`${base + path}?model=gpt-realtime&unrelated=drop`, {
        headers: { Authorization: 'Bearer relay-test', Cookie: 'test=private' }
      })
      const [hello] = await once(client, 'message')
      expect(JSON.parse(hello.toString())).toEqual([
        `/openai/v1/${path.endsWith('live') ? 'live' : 'realtime'}?model=gpt-realtime`,
        'Bearer provider-test',
        null
      ])
      client.send('test')
      const [data, binary] = await once(client, 'message')
      expect(data.toString()).toBe('test')
      expect(binary).toBe(false)
      client.send(Buffer.from([1, 2, 3]))
      const [audio, isBinary] = await once(client, 'message')
      expect(isBinary).toBe(true)
      expect(audio).toEqual(Buffer.from([1, 2, 3]))
      client.close()
      await once(client, 'close')
    }
    const voice = new WebSocket(`${base}?model=gpt-live-1.1-codex`, {
      headers: { Authorization: 'Bearer relay-test' }
    })
    const [hello] = await once(voice, 'message')
    expect(JSON.parse(hello.toString())[0]).toBe('/openai/v1/live?model=gpt-live-1.1-codex')
    voice.close()
    await once(voice, 'close')
    const rejected = http.createServer((_req, res) => res.writeHead(404).end())
    rejected.listen(0, '127.0.0.1')
    await once(rejected, 'listening')
    try {
      account.baseApi = `http://127.0.0.1:${rejected.address().port}/v1`
      await expect(
        once(
          new WebSocket(`${base}/realtime`, { headers: { Authorization: 'Bearer relay-test' } }),
          'open'
        )
      ).rejects.toThrow('404')
    } finally {
      rejected.close()
    }
  } finally {
    server.close()
    for (const peer of upstream.clients) {
      peer.terminate()
    }
    upstream.close()
  }
})

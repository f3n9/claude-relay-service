const { EventEmitter } = require('events')
const { PassThrough } = require('stream')
const express = require('express')
const request = require('supertest')

jest.mock('axios', () => jest.fn())

jest.mock('../src/utils/proxyHelper', () => ({
  createProxyAgent: jest.fn()
}))

jest.mock('../src/utils/headerFilter', () => ({
  cdnHeaders: [],
  filterForOpenAI: jest.fn()
}))

jest.mock('../src/services/account/openaiResponsesAccountService', () => ({
  getAccount: jest.fn(),
  updateAccount: jest.fn(),
  updateAccountUsage: jest.fn(),
  updateUsageQuota: jest.fn()
}))

jest.mock('../src/services/apiKeyService', () => ({
  recordUsage: jest.fn()
}))

jest.mock('../src/services/scheduler/unifiedOpenAIScheduler', () => ({
  markAccountRateLimited: jest.fn(),
  _deleteSessionMapping: jest.fn()
}))

jest.mock('../src/utils/upstreamErrorHelper', () => ({
  markTempUnavailable: jest.fn(),
  parseRetryAfter: jest.fn(),
  sanitizeErrorForClient: jest.fn((data) => data)
}))

jest.mock('../src/utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn()
}))

jest.mock('../config/config', () => ({
  requestTimeout: 60000
}))

const axios = require('axios')
const { filterForOpenAI } = require('../src/utils/headerFilter')
const openaiResponsesAccountService = require('../src/services/account/openaiResponsesAccountService')
const openaiResponsesRelayService = require('../src/services/relay/openaiResponsesRelayService')
const logger = require('../src/utils/logger')

function createReq(overrides = {}) {
  const req = new EventEmitter()
  Object.assign(req, {
    method: 'POST',
    path: '/responses',
    headers: {
      'user-agent': 'client-ua/1.0',
      'x-codex-beta-features': 'custom_tool_input',
      'x-api-key': 'relay-api-key',
      'content-type': 'application/json'
    },
    body: {
      model: 'gpt-4.1',
      stream: false
    }
  })

  Object.assign(req, overrides)
  return req
}

function createRes() {
  const res = new EventEmitter()
  res.headersSent = false
  res.status = jest.fn().mockImplementation(() => res)
  res.json = jest.fn().mockImplementation(() => res)
  res.setHeader = jest.fn()
  res.end = jest.fn()
  return res
}

function getHeader(headers, name) {
  if (Object.prototype.hasOwnProperty.call(headers || {}, name)) {
    return headers[name]
  }
  const lowerName = name.toLowerCase()
  for (const [key, value] of Object.entries(headers || {})) {
    if (key.toLowerCase() === lowerName) {
      return value
    }
  }
  return undefined
}

async function flushAsyncEvents() {
  await new Promise((resolve) => setImmediate(resolve))
}

describe('openaiResponsesRelayService passThrough behavior', () => {
  beforeEach(() => {
    jest.clearAllMocks()

    openaiResponsesAccountService.updateAccount.mockResolvedValue({ success: true })
    openaiResponsesAccountService.updateAccountUsage.mockResolvedValue({ success: true })
    openaiResponsesAccountService.updateUsageQuota.mockResolvedValue({ success: true })

    axios.mockResolvedValue({
      status: 200,
      statusText: 'OK',
      headers: {},
      data: {
        ok: true
      }
    })
  })

  it('preserves incoming headers when passThrough is enabled', async () => {
    expect(typeof openaiResponsesRelayService._isPassThroughEnabled).toBe('function')

    openaiResponsesAccountService.getAccount.mockResolvedValue({
      id: 'resp-1',
      name: 'Responses Account',
      baseApi: 'https://example.com/v1',
      apiVersion: '2026-01-01-preview',
      apiKey: 'upstream-api-key',
      userAgent: 'account-ua/9.9',
      passThrough: 'true',
      dailyQuota: '0'
    })

    filterForOpenAI.mockReturnValue({ filtered: 'legacy' })

    const req = createReq()
    const res = createRes()

    await openaiResponsesRelayService.handleRequest(
      req,
      res,
      { id: 'resp-1', name: 'Responses Account', passThrough: 'true' },
      { id: 'key-1' }
    )

    expect(axios).toHaveBeenCalledTimes(1)
    const options = axios.mock.calls[0][0]

    expect(options.url).toBe('https://example.com/v1/responses?api-version=2026-01-01-preview')
    expect(filterForOpenAI).not.toHaveBeenCalled()
    expect(getHeader(options.headers, 'x-codex-beta-features')).toBe('custom_tool_input')
    expect(getHeader(options.headers, 'user-agent')).toBe('client-ua/1.0')
    expect(getHeader(options.headers, 'authorization')).toBe('Bearer upstream-api-key')
    expect(getHeader(options.headers, 'x-api-key')).toBeUndefined()
  })

  it.each(
    [
      'gpt-6.3-astra',
      'gpt-6.2-astra',
      'gpt-6.2-sol',
      'gpt-6.1-sol',
      'gpt-6.1-terra',
      'gpt-6-astra',
      'gpt-6-sol',
      'gpt-6-luna',
      'gpt-5.6-sol'
    ].flatMap((model) => [false, true].map((passThrough) => [model, passThrough]))
  )(
    'forwards %s image and file content to Azure with passThrough %s',
    async (model, passThrough) => {
      const account = {
        id: 'resp-1',
        name: 'Azure',
        apiKey: 'provider-secret',
        dailyQuota: '0',
        passThrough,
        baseApi: 'https://provider.services.ai.azure.com/openai/v1'
      }
      openaiResponsesAccountService.getAccount.mockResolvedValue(account)
      filterForOpenAI.mockReturnValue({})
      const body = {
        model,
        stream: false,
        reasoning: { effort: 'high' },
        input: [
          {
            role: 'user',
            content: [
              { type: 'input_text', text: 'Compare these attachments.' },
              { type: 'input_image', image_url: 'data:image/png;base64,aW1hZ2U=', detail: 'high' },
              { type: 'input_image', image_url: 'https://example.test/photo.png', detail: 'auto' },
              { type: 'input_image', file_id: 'file-image-from-selected-provider', detail: 'low' },
              {
                type: 'input_file',
                filename: 'report.pdf',
                file_data: 'data:application/pdf;base64,JVBERi0xLjcK',
                detail: 'high'
              },
              { type: 'input_file', file_id: 'file-from-selected-provider' },
              { type: 'input_file', file_url: 'https://example.test/report.docx' }
            ]
          }
        ]
      }
      const original = JSON.parse(JSON.stringify(body))
      await openaiResponsesRelayService.handleRequest(
        createReq({ path: '/v1/responses', body }),
        createRes(),
        account,
        { id: 'key-1' }
      )
      expect(axios).toHaveBeenCalledTimes(1)
      const options = axios.mock.calls[0][0]
      expect(new URL(options.url).pathname).toBe('/openai/v1/responses')
      expect(options.data).toEqual(original)
      expect(body).toEqual(original)
    }
  )

  it('keeps legacy filtered-header behavior when passThrough is disabled', async () => {
    openaiResponsesAccountService.getAccount.mockResolvedValue({
      id: 'resp-1',
      name: 'Responses Account',
      baseApi: 'https://example.com/v1',
      apiKey: 'upstream-api-key',
      userAgent: 'account-ua/9.9',
      passThrough: 'false',
      dailyQuota: '0'
    })

    filterForOpenAI.mockReturnValue({
      'user-agent': 'filtered-client',
      'x-openai-meta': 'keep-me'
    })

    const req = createReq()
    const res = createRes()

    await openaiResponsesRelayService.handleRequest(
      req,
      res,
      { id: 'resp-1', name: 'Responses Account', passThrough: 'false' },
      { id: 'key-1' }
    )

    expect(filterForOpenAI).toHaveBeenCalledWith(req.headers)
    const options = axios.mock.calls[0][0]
    expect(options.url).toBe('https://example.com/v1/responses?api-version=2025-04-01-preview')
    expect(getHeader(options.headers, 'x-openai-meta')).toBe('keep-me')
    expect(getHeader(options.headers, 'User-Agent')).toBe('account-ua/9.9')
    expect(getHeader(options.headers, 'authorization')).toBe('Bearer upstream-api-key')
  })

  it.each([false, true])(
    'relays GPT-6 image requests over real HTTP with passThrough %s',
    async (passThrough) => {
      const received = []
      const upstream = express()
      upstream.use(express.json())
      upstream.post('/openai/v1/responses', (req, res) => {
        received.push(req.body)
        res.json({ id: 'response-test', model: req.body.model, output: [] })
      })
      const server = upstream.listen(0, '127.0.0.1')
      await new Promise((resolve) => server.once('listening', resolve))
      try {
        const account = {
          id: 'http-image-test',
          apiKey: 'provider-test-key',
          dailyQuota: '0',
          passThrough,
          baseApi: `http://127.0.0.1:${server.address().port}/openai/v1`
        }
        openaiResponsesAccountService.getAccount.mockResolvedValue(account)
        filterForOpenAI.mockReturnValue({})
        axios.mockImplementation(jest.requireActual('axios'))
        const relay = express()
        relay.use(express.json())
        const routes = express.Router()
        routes.post('/v1/responses', async (req, res) => {
          await openaiResponsesRelayService.handleRequest(req, res, account, { id: 'key-1' })
        })
        relay.use('/openai', routes)
        for (const model of [
          'gpt-6.3-astra',
          'gpt-6.2-astra',
          'gpt-6.2-sol',
          'gpt-6.1-sol',
          'gpt-6.1-terra',
          'gpt-6-astra',
          'gpt-6-sol',
          'gpt-6-luna'
        ]) {
          const body = {
            model,
            stream: false,
            reasoning: { effort: 'high' },
            input: [
              {
                role: 'user',
                content: [
                  { type: 'input_text', text: 'Describe this image.' },
                  {
                    type: 'input_image',
                    image_url:
                      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=',
                    detail: 'high'
                  },
                  {
                    type: 'input_image',
                    image_url: 'https://example.test/photo.png',
                    detail: 'auto'
                  },
                  { type: 'input_image', file_id: 'file-image-test', detail: 'low' }
                ]
              }
            ]
          }
          const res = await request(relay).post('/openai/v1/responses').send(body)
          expect(res.status).toBe(200)
          expect(res.body.model).toBe(model)
          expect(received[received.length - 1]).toEqual(body)
        }
        expect(received).toHaveLength(8)
      } finally {
        await new Promise((resolve) => server.close(resolve))
      }
    }
  )
})

describe('openaiResponsesRelayService _appendApiVersion', () => {
  it('replaces existing api-version query key case-insensitively without duplicating it', () => {
    const result = openaiResponsesRelayService._appendApiVersion(
      'https://example.com/v1/responses?API-Version=2023-01-01&foo=bar',
      '2026-01-01-preview'
    )

    expect(result).toBe('https://example.com/v1/responses?API-Version=2026-01-01-preview&foo=bar')
  })
})

describe('openaiResponsesRelayService stream error logging', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  function createStreamRes() {
    const res = createRes()
    res.write = jest.fn()
    res.destroyed = false
    res.writableEnded = false
    res.closed = false
    return res
  }

  it('does not cancel or destroy an upstream stream when the client request body closes normally', async () => {
    openaiResponsesAccountService.getAccount.mockResolvedValue({
      id: 'close-test',
      baseApi: 'https://example.com/v1',
      apiKey: 'test-key',
      dailyQuota: '0'
    })
    const stream = new PassThrough()
    axios.mockResolvedValue({ status: 200, headers: {}, data: stream })
    const req = createReq({ complete: true, body: { model: 'gpt-4.1', stream: true } })
    const res = createStreamRes()
    await openaiResponsesRelayService.handleRequest(req, res, { id: 'close-test' }, { id: 'key-1' })
    req.emit('close')
    const { signal } = axios.mock.calls[0][0]
    expect(signal.aborted).toBe(false)
    expect(stream.destroyed).toBe(false)
    stream.end('data: {"type":"response.completed","response":{"status":"completed"}}\n\n')
    await flushAsyncEvents()
    expect(res.write).toHaveBeenCalled()
    expect(res.end).toHaveBeenCalled()
    expect(logger.error).not.toHaveBeenCalled()
  })

  it('cancels the upstream only for a response connection closed before completion', async () => {
    openaiResponsesAccountService.getAccount.mockResolvedValue({
      id: 'disconnect-test',
      baseApi: 'https://example.com/v1',
      apiKey: 'test-key',
      dailyQuota: '0'
    })
    const stream = new PassThrough()
    axios.mockResolvedValue({ status: 200, headers: {}, data: stream })
    const req = createReq({ complete: true, body: { model: 'gpt-4.1', stream: true } })
    const res = createStreamRes()
    await openaiResponsesRelayService.handleRequest(
      req,
      res,
      { id: 'disconnect-test' },
      { id: 'key-1' }
    )
    res.destroyed = true
    res.emit('close')
    expect(axios.mock.calls[0][0].signal.aborted).toBe(true)
    expect(axios.mock.calls[0][0].signal.reason).toBe('client_disconnected')
    stream.destroy()
  })

  it('does not abort the upstream when the downstream response closes after a normal end', async () => {
    openaiResponsesAccountService.getAccount.mockResolvedValue({
      id: 'normal-close-test',
      baseApi: 'https://example.com/v1',
      apiKey: 'test-key',
      dailyQuota: '0'
    })
    const req = createReq()
    const res = createStreamRes()
    res.end.mockImplementation(() => {
      res.writableEnded = true
      res.emit('close')
    })
    res.json.mockImplementation(() => res.end())
    axios.mockResolvedValue({ status: 200, headers: {}, data: { ok: true } })
    await openaiResponsesRelayService.handleRequest(
      req,
      res,
      { id: 'normal-close-test' },
      { id: 'key-1' }
    )
    expect(axios.mock.calls[0][0].signal.aborted).toBe(false)
    expect(req.listenerCount('aborted')).toBe(0)
    expect(res.listenerCount('close')).toBe(0)
  })

  it('does not treat client cancellation before upstream headers as a relay failure', async () => {
    openaiResponsesAccountService.getAccount.mockResolvedValue({
      id: 'before-headers-test',
      baseApi: 'https://example.com/v1',
      apiKey: 'test-key',
      dailyQuota: '0'
    })
    const req = createReq()
    const res = createStreamRes()
    axios.mockImplementation(
      (options) =>
        new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort', () => {
            reject(Object.assign(new Error('canceled'), { code: 'ERR_CANCELED' }))
          })
          res.destroyed = true
          res.emit('close')
        })
    )
    await openaiResponsesRelayService.handleRequest(
      req,
      res,
      { id: 'before-headers-test' },
      { id: 'key-1' }
    )
    expect(logger.error).not.toHaveBeenCalled()
    expect(logger.info).toHaveBeenCalledWith(
      'OpenAI-Responses request canceled by client',
      expect.any(Object)
    )
    expect(res.status).not.toHaveBeenCalledWith(502)
    expect(req.listenerCount('aborted')).toBe(0)
    expect(res.listenerCount('close')).toBe(0)
  })

  it('logs canceled stream errors compactly without dumping axios config', async () => {
    const req = createReq({
      body: { model: 'gpt-4.1', stream: true },
      aborted: true
    })
    const res = createStreamRes()
    const response = { data: new EventEmitter() }

    await openaiResponsesRelayService._handleStreamResponse(
      response,
      res,
      { id: 'resp-1', dailyQuota: '0' },
      { id: 'key-1' },
      'gpt-4.1',
      jest.fn(),
      req
    )

    const canceledError = {
      name: 'CanceledError',
      code: 'ERR_CANCELED',
      message: 'canceled',
      config: { huge: 'x'.repeat(20000) }
    }
    response.data.emit('error', canceledError)

    expect(logger.info).toHaveBeenCalledWith(
      'OpenAI-Responses stream canceled',
      expect.objectContaining({
        name: 'CanceledError',
        code: 'ERR_CANCELED',
        message: 'canceled'
      })
    )
    expect(logger.error).not.toHaveBeenCalledWith('Stream error:', canceledError)
    expect(res.status).not.toHaveBeenCalledWith(502)
  })

  it('logs non-canceled stream errors with compact fields only', async () => {
    const req = createReq({
      body: { model: 'gpt-4.1', stream: true }
    })
    const res = createStreamRes()
    const response = { data: new EventEmitter() }

    await openaiResponsesRelayService._handleStreamResponse(
      response,
      res,
      { id: 'resp-1', dailyQuota: '0' },
      { id: 'key-1' },
      'gpt-4.1',
      jest.fn(),
      req
    )

    const upstreamError = {
      name: 'AxiosError',
      code: 'ECONNRESET',
      message: 'socket hang up',
      config: { huge: 'x'.repeat(20000) },
      response: {
        status: 502,
        statusText: 'Bad Gateway'
      }
    }
    response.data.emit('error', upstreamError)

    const streamErrorCall = logger.error.mock.calls.find((args) => args[0] === 'Stream error:')
    expect(streamErrorCall).toBeDefined()
    expect(streamErrorCall[1]).toMatchObject({
      name: 'AxiosError',
      code: 'ECONNRESET',
      message: 'socket hang up',
      status: 502,
      statusText: 'Bad Gateway'
    })
    expect(streamErrorCall[1].config).toBeUndefined()
  })

  it('treats ECONNABORTED timeouts as upstream errors instead of canceled streams', async () => {
    const req = createReq({
      body: { model: 'gpt-4.1', stream: true }
    })
    const res = createStreamRes()
    const response = { data: new EventEmitter() }

    await openaiResponsesRelayService._handleStreamResponse(
      response,
      res,
      { id: 'resp-1', dailyQuota: '0' },
      { id: 'key-1' },
      'gpt-4.1',
      jest.fn(),
      req
    )

    const timeoutError = {
      name: 'AxiosError',
      code: 'ECONNABORTED',
      message: 'timeout exceeded',
      config: { huge: 'x'.repeat(20000) },
      response: {
        status: 504,
        statusText: 'Gateway Timeout'
      }
    }
    response.data.emit('error', timeoutError)

    expect(logger.info).not.toHaveBeenCalledWith(
      'OpenAI-Responses stream canceled',
      expect.any(Object)
    )

    const streamErrorCall = logger.error.mock.calls.find((args) => args[0] === 'Stream error:')
    expect(streamErrorCall).toBeDefined()
    expect(streamErrorCall[1]).toMatchObject({
      name: 'AxiosError',
      code: 'ECONNABORTED',
      message: 'timeout exceeded',
      status: 504,
      statusText: 'Gateway Timeout'
    })
    expect(streamErrorCall[1].config).toBeUndefined()
    expect(res.status).toHaveBeenCalledWith(502)
    expect(res.json).toHaveBeenCalledWith({ error: { message: 'Upstream stream error' } })
  })

  it('returns 502 when the upstream stream ends before any terminal event is received', async () => {
    const req = createReq({
      body: { model: 'gpt-4.1', stream: true }
    })
    const res = createStreamRes()
    const response = { data: new EventEmitter() }

    await openaiResponsesRelayService._handleStreamResponse(
      response,
      res,
      { id: 'resp-1', dailyQuota: '0' },
      { id: 'key-1' },
      'gpt-4.1',
      jest.fn(),
      req
    )

    response.data.emit('end')
    await flushAsyncEvents()

    expect(res.write).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(502)
    expect(res.json).toHaveBeenCalledWith({
      error: { message: 'Upstream stream ended before completion' }
    })
    expect(res.end).not.toHaveBeenCalled()
  })

  it('emits an SSE error when the upstream stream ends after partial output without a terminal event', async () => {
    const req = createReq({
      body: { model: 'gpt-4.1', stream: true }
    })
    const res = createStreamRes()
    const response = { data: new EventEmitter() }

    await openaiResponsesRelayService._handleStreamResponse(
      response,
      res,
      { id: 'resp-1', dailyQuota: '0' },
      { id: 'key-1' },
      'gpt-4.1',
      jest.fn(),
      req
    )

    response.data.emit(
      'data',
      Buffer.from(
        'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"hi"}\n\n'
      )
    )
    response.data.emit('end')
    await flushAsyncEvents()

    expect(res.write).toHaveBeenNthCalledWith(1, expect.any(Buffer))
    expect(res.write).toHaveBeenNthCalledWith(2, expect.stringContaining('event: error\n'))
    expect(res.write).toHaveBeenNthCalledWith(2, expect.stringContaining('"code":"E007"'))
    expect(res.end).toHaveBeenCalledTimes(1)
    expect(res.status).not.toHaveBeenCalledWith(502)
  })

  it('records OpenAI-Responses cached tokens as cache reads while keeping uncached input as input', async () => {
    const req = createReq()
    const res = createRes()

    await openaiResponsesRelayService._handleNormalResponse(
      {
        status: 200,
        data: {
          model: 'gpt-5.4',
          usage: {
            input_tokens: 180,
            output_tokens: 20,
            total_tokens: 200,
            input_tokens_details: {
              cached_tokens: 50
            }
          }
        }
      },
      res,
      { id: 'resp-1', dailyQuota: '0' },
      { id: 'key-1' },
      'gpt-5.4',
      req
    )

    const apiKeyService = require('../src/services/apiKeyService')
    expect(apiKeyService.recordUsage).toHaveBeenCalledWith(
      'key-1',
      130,
      20,
      0,
      50,
      'gpt-5.4',
      'resp-1',
      'openai-responses',
      null,
      expect.objectContaining({
        stream: false,
        statusCode: 200
      })
    )
  })
})

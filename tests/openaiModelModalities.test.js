const { normalizeModelCatalog } = require('../src/utils/openaiModelCatalog')

const visionModels = [
  'gpt-6.2-astra',
  'gpt-6.2-sol',
  'gpt-6.1-terra',
  'gpt-6.1-sol',
  'gpt-6-sol',
  'gpt-6-luna',
  'gpt-6-astra',
  'gpt-6-cyber',
  'gpt-5.6-sol',
  'gpt-5.6-terra',
  'gpt-5.6-luna',
  'gpt-5.6',
  'gpt-5.5',
  'gpt-5.5-2026-04-23',
  'gpt-5.4',
  'gpt-5.4-2026-03-05',
  'gpt-5.3-codex',
  'gpt-image-2',
  'gpt-image-2-2026-04-21',
  'gpt-5',
  'gpt-5-2025-08-07',
  'gpt-5-mini',
  'gpt-5-mini-2025-08-07',
  'gpt-5-nano',
  'gpt-5-nano-2025-08-07',
  'gpt-5.1',
  'gpt-5.1-2025-11-13',
  'gpt-5.2',
  'gpt-5.2-2025-12-11',
  'gpt-4.1',
  'gpt-4.1-2025-04-14',
  'gpt-4.1-mini',
  'gpt-4.1-mini-2025-04-14',
  'gpt-4.1-nano',
  'gpt-4.1-nano-2025-04-14',
  'gpt-4o',
  'gpt-4o-2024-11-20',
  'gpt-4o-2024-08-06',
  'gpt-4o-2024-05-13',
  'gpt-4o-mini',
  'gpt-4o-mini-2024-07-18'
]
const audioModels = [
  ['gpt-6.3-astra', ['text', 'image', 'audio']],
  ['gpt-audio', ['text', 'audio']],
  ['gpt-audio-2025-08-28', ['text', 'audio']],
  ['gpt-audio-mini', ['text', 'audio']],
  ['gpt-audio-mini-2025-10-06', ['text', 'audio']],
  ['gpt-audio-mini-2025-12-15', ['text', 'audio']],
  ['gpt-realtime', ['text', 'image', 'audio']],
  ['gpt-realtime-2025-08-28', ['text', 'image', 'audio']],
  ['gpt-realtime-mini', ['text', 'image', 'audio']],
  ['gpt-realtime-mini-2025-10-06', ['text', 'image', 'audio']],
  ['gpt-realtime-mini-2025-12-15', ['text', 'image', 'audio']]
]

const catalog = (id, fields = {}, format = 'data') =>
  normalizeModelCatalog({ [format]: [{ [format === 'data' ? 'id' : 'slug']: id, ...fields }] }, {})

test.each(visionModels)('declares documented text/image input for %s', (id) => {
  for (const format of ['data', 'models']) {
    expect(catalog(id, {}, format).models[0].input_modalities).toEqual(['text', 'image'])
  }
})

test.each(audioModels)('declares audio only on documented audio model %s', (id, modalities) => {
  for (const format of ['data', 'models']) {
    expect(catalog(id, {}, format).models[0].input_modalities).toEqual(modalities)
  }
})

test.each(['data', 'models'])(
  'preserves upstream modality restrictions and extensions in %s',
  (format) => {
    for (const input_modalities of [[], ['text'], ['text', 'audio'], ['text', 'image', 'audio']]) {
      const result = catalog('gpt-5.6-sol', { input_modalities }, format)
      expect(result.models[0].input_modalities).toEqual(input_modalities)
    }
    const result = catalog(
      'custom-audio-deployment',
      { input_modalities: ['text', 'audio'] },
      format
    )
    expect(result.models[0].input_modalities).toEqual(['text', 'audio'])
  }
)

test.each([
  'custom-deployment',
  'gpt-5.6-sol-custom',
  'gpt-5.5-2099-01-01',
  'text-embedding-3-small'
])('does not guess multimodal support for %s', (id) => {
  expect(catalog(id).models[0].input_modalities).toEqual(['text'])
  // Native Codex catalogs without the field retain their existing client-default behavior.
  expect(catalog(id, {}, 'models').models[0]).not.toHaveProperty('input_modalities')
})

test('keeps model IDs, upstream data and unrelated native metadata intact', () => {
  const original = {
    models: [
      {
        slug: 'gpt-5.6-sol',
        context_window: 500000,
        supported_reasoning_levels: [],
        default_reasoning_level: null
      }
    ],
    data: [{ id: 'gpt-5.6-sol', owned_by: 'azure' }]
  }
  const payload = JSON.parse(JSON.stringify(original))
  const result = normalizeModelCatalog(payload, {})
  expect(result.models[0]).toEqual({ ...original.models[0], input_modalities: ['text', 'image'] })
  expect(result.data).toEqual(original.data)
  expect(payload).toEqual(original)
})

test('keeps filters effective and does not invent file/video modalities or extra models', () => {
  const payload = {
    data: ['gpt-5.6-sol', 'gpt-5.6-luna', 'gpt-4o', 'gpt-audio'].map((id) => ({ id }))
  }
  const result = normalizeModelCatalog(
    payload,
    { enableModelRestriction: true, restrictedModels: ['gpt-5.6-luna'] },
    [],
    ['gpt-5.6-*']
  )
  expect(result.models.map((model) => model.slug)).toEqual(['gpt-5.6-sol'])
  expect(result.models[0].input_modalities).toEqual(['text', 'image'])
  expect(normalizeModelCatalog({ data: [] }, {}).models).toEqual([])
})

test('returned arrays cannot modify subsequent catalog defaults', () => {
  const first = catalog('gpt-5.6-sol')
  first.models[0].input_modalities.push('audio')
  expect(catalog('gpt-5.6-sol').models[0].input_modalities).toEqual(['text', 'image'])
})

test.each([
  ['gpt-6.3-astra', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['gpt-6.2-astra', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['gpt-6.2-sol', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['gpt-6.1-sol', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['gpt-6.1-terra', ['none', 'low', 'medium', 'high', 'xhigh', 'max']],
  ['gpt-6-astra', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['gpt-6-sol', ['none', 'low', 'medium', 'high', 'xhigh', 'max']],
  ['gpt-6-luna', ['none', 'low', 'medium', 'high', 'xhigh', 'max']]
])('%s advertises text output and preserves explicit provider capabilities', (id, efforts) => {
  for (const format of ['data', 'models']) {
    const model = catalog(id, {}, format).models[0]
    expect(model.output_modalities).toEqual(['text'])
    expect(model.default_reasoning_level).toBe('medium')
    expect(model.supported_reasoning_levels.map((level) => level.effort)).toEqual(efforts)
    for (const modalities of [[], ['text'], ['audio']]) {
      const fields = {
        input_modalities: modalities,
        output_modalities: modalities,
        supported_reasoning_levels: [],
        default_reasoning_level: null
      }
      expect(catalog(id, fields, format).models[0]).toMatchObject(fields)
    }
    const fields = {
      supported_reasoning_levels: [{ effort: 'high', description: 'Provider setting' }]
    }
    expect(catalog(id, fields, format).models[0]).toMatchObject({
      ...fields,
      default_reasoning_level: 'high'
    })
    model.output_modalities.push('image')
    expect(catalog(id, {}, format).models[0].output_modalities).toEqual(['text'])
  }
})

test.each([
  'gpt-6-sol-custom',
  'gpt-6-luna-2099-01-01',
  'gpt-6.1-sol-custom',
  'gpt-6.1-terra-2099-01-01',
  'gpt-6.2-sol-custom',
  'gpt-6.3-astra-2099-01-01',
  'gpt-6.2-astra-2099-01-01',
  'gpt-6.2',
  'gpt-6.1-astra'
])('does not infer new model capabilities from prefix %s', (id) => {
  for (const format of ['data', 'models']) {
    const model = catalog(id, {}, format).models[0]
    expect(model).not.toHaveProperty('output_modalities')
    expect(model.input_modalities).toEqual(format === 'data' ? ['text'] : undefined)
    expect(model.supported_reasoning_levels.map((level) => level.effort)).toEqual(['medium'])
  }
})

test('GPT-6 Cyber has verified modalities without inventing undocumented reasoning levels', () => {
  for (const format of ['data', 'models']) {
    const model = catalog('gpt-6-cyber', {}, format).models[0]
    expect(model.input_modalities).toEqual(['text', 'image'])
    expect(model.output_modalities).toEqual(['text'])
    expect(model.supported_reasoning_levels.map((level) => level.effort)).toEqual(['medium'])
    expect(model.default_reasoning_level).toBe('medium')
  }
})

test('keeps older model output defaults and explicit custom output metadata', () => {
  for (const format of ['data', 'models']) {
    expect(catalog('gpt-5.6-sol', {}, format).models[0]).not.toHaveProperty('output_modalities')
    expect(catalog('custom', { output_modalities: ['audio'] }, format).models[0]).toHaveProperty(
      'output_modalities',
      ['audio']
    )
  }
})

import { entriesToModels, modelsToEntries } from '@/components/ui/modelInputListUtils'
import { decodeVisualConfigYaml, encodeVisualConfigYaml } from '@/hooks/visualConfigCodec'
import { ProviderModelsDiff } from '@/pages/ProviderModelsDiff'
import { getApiCallErrorMessage, prepareApiCallAuth } from '@/services/api/apiCall'
import { apiClient } from '@/services/api/client'
import { modelsApi } from '@/services/api/models'
import { buildOpenAIProviderPatchRequest, providersApi } from '@/services/api/providers'
import { normalizeOpenAIProvider } from '@/services/api/transformers'
import { buildHeaderObject, hasHeader } from '@/utils/headers'
import { getErrorMessage } from '@/utils/helpers'
import { normalizeModelList } from '@/utils/models'
import { mergeProviderModelEntries, supportsTextProbe } from '@/utils/providerModels'
import type { AxiosInstance } from 'axios'
import { expect, mock, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { parse } from 'yaml'
import { sourceInitializer } from './sourceCallbacks'

const temperature = 'params: {temperature: 0.5}'
const selectors = [
    ['payloadDefaultRules', 'default', temperature],
    ['payloadDefaultRawRules', 'default-raw', temperature],
    ['payloadOverrideRules', 'override', temperature],
    ['payloadOverrideRawRules', 'override-raw', temperature],
    ['payloadFilterRules', 'filter', 'params: [temperature]'],
    ['payloadReplaceRules', 'replace', 'target: {paths: [text]}\n      replacements: [{old: new}]'],
] as const

for (const [key, section, params] of selectors) {
    test(`provider condition round trip for ${section}`, () => {
        const yaml = `payload:
  ${section}:
    - models:
        - name: '*'
          provider: north # keep
          from-protocol: responses
          future-option: yes
      ${params}
`
        const { values, apiKeysStorage } = decodeVisualConfigYaml(yaml)
        expect(values[key][0].models[0].provider).toBe('north')
        const draft = structuredClone(values)
        draft[key][0].models[0].provider = 'south'
        const updated = encodeVisualConfigYaml(yaml, draft, values, apiKeysStorage)
        expect(parse(updated).payload[section][0].models[0]).toMatchObject({
            provider: 'south',
            'from-protocol': 'responses',
            'future-option': 'yes',
        })
        expect(updated).toContain('# keep')
        draft[key][0].models[0].provider = ''
        expect(
            parse(encodeVisualConfigYaml(yaml, draft, values, apiKeysStorage)).payload[section][0].models[0]
        ).not.toHaveProperty('provider')
        expect(() => encodeVisualConfigYaml(yaml.replace('north', 'west'), draft, values, apiKeysStorage)).toThrow()
    })
}

test('discovery keeps manual rows, validates efforts and shows aliases without retiring missing models', () => {
    const manual = { name: 'manual', alias: 'saved', thinking: { levels: ['high'] }, apiFormat: 'chat' as const }
    const entries = [manual, { name: 'absent', alias: 'private-name' }]
    const models = normalizeModelList({
        data: [
            { id: 'manual', supported_efforts: ['medium'], retirement_date: '2027-01-31' },
            {
                id: 'reasoner',
                reasoning: { supported_efforts: [' LOW ', 'xhigh', 'low', null, 'not-a-level', 8, { effort: 'max' }] },
            },
            { id: 'other', supported_efforts: 'high', retirement_date: '2027-02-31' },
            { id: 'artist', supported_output_modalities: ['image'] },
        ],
    })
    const merged = mergeProviderModelEntries(entries, models)
    expect(merged.addedCount).toBe(3)
    expect(merged.entries[0]).toBe(manual)
    expect(merged.entries[0].thinking?.levels).toEqual(['high'])
    expect(merged.entries[2].thinking?.levels).toEqual(['low', 'xhigh'])
    expect(merged.entries[3].thinking).toBeUndefined()
    expect(models[2].retirementDate).toBeUndefined()
    expect(supportsTextProbe(merged.entries[4])).toBe(false)
    expect(supportsTextProbe({ name: 'gpt-image-2.6-flare', alias: 'anything' })).toBe(false)
    expect(supportsTextProbe({ name: 'text', alias: 'anything', inputModalities: ['image', 'text'] })).toBe(true)
    expect(supportsTextProbe({ name: 'custom', alias: 'anything', outputModalities: ['image'] })).toBe(false)
    const markup = renderToStaticMarkup(
        <ProviderModelsDiff entries={entries} models={models} added={new Set(['reasoner'])} />
    )
    expect(markup).toContain('absent (private-name)')
    expect(markup).toContain('manual (saved) · 2027-01-31')
    expect(markup).toContain('reasoner · low, xhigh')
    expect(entries).toHaveLength(2)
})

test('management preserves independent channel and model API formats, including a return to inheritance', () => {
    const original = normalizeOpenAIProvider({
        name: 'fixture',
        'base-url': 'https://fixture.invalid/v1',
        'api-format': 'responses',
        models: [{ name: 'legacy', 'api-format': 'chat', 'use-max-completion-tokens': true }, { name: 'inherits' }],
    })!
    expect(original.apiFormat).toBe('responses')
    const entries = modelsToEntries(original.models)
    expect(entries[0].apiFormat).toBe('chat')
    expect(entries[1].apiFormat).toBeUndefined()
    entries[0].apiFormat = undefined
    entries[1].apiFormat = 'responses'
    const updated = { ...original, apiFormat: 'chat' as const, models: entriesToModels(entries) }
    expect(buildOpenAIProviderPatchRequest(0, updated, original).value).toEqual({
        'api-format': 'chat',
        models: [
            { name: 'legacy', 'use-max-completion-tokens': true },
            { name: 'inherits', 'api-format': 'responses' },
        ],
    })
})

test('Codex OAuth changes only the selected transport and reads the persisted flags independently', async () => {
    const { buildAuthFileFieldsPatch } = await import('@/features/authFiles/hooks/useAuthFilesPrefixProxyEditor')
    const { normalizeAuthFilesResponse } = await import('@/services/api/authFiles')
    const { applyAuthFileMutation } = await import('@/components/credentials/credentialsDataLifecycle')
    const name = 'synthetic.json'
    const [file] = normalizeAuthFilesResponse({
        files: [{ name, type: 'codex', websockets: true, 'http-to-websockets': 'false' }],
    }).files
    expect(file.http_to_websockets).toBe(false)
    const draft = {
        fileName: name,
        json: { websockets: true, http_to_websockets: false },
        prefix: '',
        proxyUrl: '',
        priority: '',
        weight: '',
        supportsWebsockets: true,
        websockets: true,
        websocketsTouched: true,
        httpToWebsockets: true,
        fileInfoText: '',
        loading: false,
        saving: false,
        readOnly: false,
        error: null,
        weightError: null,
        note: '',
        noteTouched: false,
        headersText: '',
        headersTouched: false,
        headersError: null,
        supportsModelAliases: true,
        modelAliasesText: '',
        modelAliasesTouched: false,
        modelAliasesError: null,
        requestRulesText: '',
        requestRulesTouched: false,
        requestRulesError: null,
        disableCooling: undefined,
        disableCoolingTouched: false,
        requestRetry: undefined,
        requestRetryTouched: false,
        supportsUsingApi: false,
        usingApi: false,
        usingApiTouched: false,
        excludedModelsText: '',
        excludedModelsTouched: false,
    } satisfies Parameters<typeof buildAuthFileFieldsPatch>[0]
    const fields = buildAuthFileFieldsPatch(draft, key => key)
    expect(fields).toEqual({ http_to_websockets: true })
    expect(applyAuthFileMutation([file], { kind: 'fields', name, fields })[0]).toMatchObject({
        websockets: true,
        http_to_websockets: true,
    })
    expect(buildAuthFileFieldsPatch({ ...draft, httpToWebsockets: false, websockets: false }, key => key)).toEqual({
        websockets: false,
    })
    expect(buildAuthFileFieldsPatch({ ...draft, readOnly: true }, key => key)).toEqual({})
})

test('Codex reads both transport switches after creating and patching all four combinations', async () => {
    const instance = (apiClient as unknown as { instance: AxiosInstance }).instance
    const previous = instance.defaults.adapter
    let stored: Record<string, unknown> = {}
    instance.defaults.adapter = async config => {
        expect(config.url).toBe('/codex-api-key')
        if (config.method === 'post') {
            stored = JSON.parse(String(config.data))
        } else if (config.method === 'patch') {
            stored = { ...stored, ...JSON.parse(String(config.data)).value }
        }
        const data = config.method === 'get' ? { 'codex-api-key': [stored] } : { status: 'ok' }
        return { config, data, status: 200, statusText: 'OK', headers: {} }
    }
    try {
        let [current] = await providersApi.createCodexConfig({
            apiKey: 'fixture',
            baseUrl: 'https://fixture.invalid/v1',
            websockets: true,
            httpToWebsockets: true,
        })
        expect(current).toMatchObject({ websockets: true, httpToWebsockets: true })
        for (const [websockets, httpToWebsockets] of [
            [false, true],
            [false, false],
            [true, false],
            [true, true],
        ]) {
            const [updated] = await providersApi.patchCodexConfig(
                0,
                { ...current, websockets, httpToWebsockets },
                current
            )
            expect(stored).toMatchObject({ websockets, 'http-to-websockets': httpToWebsockets })
            expect(updated).toMatchObject({ websockets, httpToWebsockets })
            current = updated
        }
    } finally {
        instance.defaults.adapter = previous
    }
})

for (const [channel, model, expected] of [
    ['responses', undefined, 'responses'],
    ['chat', 'responses', 'responses'],
    ['responses', 'chat', 'chat'],
] as const) {
    test(`explicit probe uses ${expected} with channel ${channel} and model ${model}`, async () => {
        const file = 'pages/AiProvidersOpenAIEditPage.tsx'
        const form = {
            baseUrl: 'https://fixture.invalid/v1',
            headers: [],
            apiFormat: channel,
            modelEntries: [{ name: 'selected', apiFormat: model }],
            apiKeyEntries: [{ apiKey: 'fixture' }, { apiKey: 'second' }],
        }
        const resolvedTestModel = 'selected'
        const tokenLimitField = sourceInitializer<string>(file, 'tokenLimitField', { form, resolvedTestModel })
        const requests: { url: string; data: string }[] = []
        const statuses: string[] = []
        const run = sourceInitializer<(index: 'all') => Promise<void>>(file, 'runOpenAIConnectivityTest', {
            form,
            resolvedTestModel,
            tokenLimitField,
            apiClient,
            modelsApi,
            authGeneration: apiClient.getAuthGeneration(),
            buildOpenAIChatCompletionsEndpoint: sourceInitializer(file, 'buildOpenAIChatCompletionsEndpoint', {
                modelsApi,
            }),
            buildHeaderObject,
            hasHeader,
            prepareApiCallAuth,
            getApiCallErrorMessage,
            getErrorMessage,
            isTesting: false,
            activeTestAbortRef: { current: null },
            activeTestRequestIdRef: { current: 0 },
            setTestStatus: mock(),
            setTestMessage: mock(),
            setIsTesting: mock(),
            showNotification: mock(),
            setDraftKeyTestStatus: (_: number, value: { status: string }) => statuses.push(value.status),
            OPENAI_TEST_TIMEOUT_MS: 30000,
            t: (key: string) => key,
            apiCallApi: {
                request: async (request: { url: string; data: string }) => {
                    requests.push(request)
                    return {
                        statusCode: 200,
                        body: { status: requests.length === 1 ? 'completed' : 'failed', output: [] },
                    }
                },
            },
        })
        await run('all')
        expect(requests).toHaveLength(2)
        for (const req of requests) {
            const native = expected === 'responses'
            expect(req.url).toBe(`https://fixture.invalid/v1/${native ? 'responses' : 'chat/completions'}`)
            const body = JSON.parse(req.data)
            expect(body.model).toBe('selected')
            expect(body).toHaveProperty(native ? 'input' : 'messages')
            expect(body).not.toHaveProperty(native ? 'messages' : 'input')
            expect(body).toHaveProperty(native ? 'max_output_tokens' : 'max_tokens')
        }
        expect(statuses[1]).toBe('success')
        if (expected === 'responses') {
            expect(statuses[statuses.length - 1]).toBe('error')
        }
    })
}

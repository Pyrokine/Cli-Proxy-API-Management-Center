import { resolveProviderDraftInitAction } from '@/hooks/providerEditLayoutState'
import { apiClient } from '@/services/api/client'
import {
    buildClaudeConfigPatchPayload,
    buildClaudeConfigPatchRequest,
    findProviderConfigIndexByAuthIndex,
    providersApi,
} from '@/services/api/providers'
import { normalizeClaudeFingerprintProfile, normalizeProviderKeyConfig } from '@/services/api/transformers'
import { describe, expect, mock, spyOn, test } from 'bun:test'
import { mockProviderWriteTransport } from './fixtures/providerWriteTransport'
import { sourceCallback } from './sourceCallbacks'

describe('resolveProviderDraftInitAction', () => {
    test('waits for edit data before seeding a draft', () => {
        expect(
            resolveProviderDraftInitAction({
                loading: false,
                initialized: false,
                hasIndexParam: true,
                invalidIndexParam: false,
            })
        ).toBe('wait')
    })

    test('seeds edit data and only builds empty drafts for new routes', () => {
        expect(
            resolveProviderDraftInitAction({
                loading: false,
                initialized: false,
                hasIndexParam: true,
                invalidIndexParam: false,
                initialData: { apiKey: 'masked' },
            })
        ).toBe('seed')
        expect(
            resolveProviderDraftInitAction({
                loading: false,
                initialized: false,
                hasIndexParam: false,
                invalidIndexParam: false,
            })
        ).toBe('empty')
    })
})

describe('buildClaudeConfigPatchRequest', () => {
    test('includes the stable auth index when it is available', () => {
        const request = buildClaudeConfigPatchRequest(
            0,
            { apiKey: 'sk-m...tail', prefix: 'updated' },
            { apiKey: 'sk-m...tail', authIndex: 'claude:stable-index', prefix: 'original' }
        )

        expect(request.index).toBe(0)
        expect(request['auth-index']).toBe('claude:stable-index')
        expect(request.value.prefix).toBe('updated')
    })
})

test('R-640 reads, creates, updates, and clears the Claude key override without resending it unchanged', async () => {
    const row = { 'api-key': 'masked-key', 'auth-index': 'stable-key' }
    const inherited = normalizeProviderKeyConfig(row)!
    const enabled = normalizeProviderKeyConfig({ ...row, 'native-tool-search': true })!
    const disabled = normalizeProviderKeyConfig({ ...row, 'native-tool-search': false })!
    expect(inherited.nativeToolSearch).toBeUndefined()
    expect(enabled.nativeToolSearch).toBe(true)
    expect(disabled.nativeToolSearch).toBe(false)
    expect(normalizeProviderKeyConfig({ ...row, 'native-tool-search': 'false' })?.nativeToolSearch).toBeUndefined()
    expect(buildClaudeConfigPatchRequest(0, enabled, inherited).value).toEqual({ 'native-tool-search': true })
    expect(buildClaudeConfigPatchRequest(0, disabled, enabled).value).toEqual({ 'native-tool-search': false })
    expect(buildClaudeConfigPatchRequest(0, { ...disabled, nativeToolSearch: null }, disabled).value).toEqual({
        'native-tool-search': null,
    })
    expect(buildClaudeConfigPatchRequest(0, { ...inherited, prefix: 'edited' }, disabled).value).toEqual({
        prefix: 'edited',
    })
    expect(buildClaudeConfigPatchRequest(0, disabled, disabled).value).toEqual({})

    const restoreTransport = mockProviderWriteTransport()
    const post = spyOn(apiClient, 'post')
    try {
        await providersApi.createClaudeConfig(disabled)
        await providersApi.createClaudeConfig({ ...disabled, nativeToolSearch: null })
        expect(post.mock.calls[0]?.[1]).toMatchObject({ 'native-tool-search': false })
        expect(post.mock.calls[1]?.[1]).not.toHaveProperty('native-tool-search')
    } finally {
        restoreTransport()
        post.mockRestore()
    }
})

test('R-640 saves only the changed override and preserves a draft when the server changed it first', async () => {
    const original = { apiKey: 'masked-key', authIndex: 'stable-key', nativeToolSearch: true }
    const patch = mock(async (_index: number, _payload: unknown, _original: unknown) => [original])
    const notify = mock()
    const onSave = sourceCallback<(ctx: Record<string, unknown>) => Promise<void>>(
        'pages/AiProvidersClaudeEditLayout.tsx',
        'onSave',
        {
            nativeToolSearchAvailable: true,
            getCredentialWeightValidationKey: () => undefined,
            getCredentialRetryValidationKey: () => undefined,
            getModelEntriesValidationKey: () => undefined,
            getRequestScopedErrorsValidationKey: () => undefined,
            normalizeClaudeFingerprintProfile,
            findProviderConfigIndexByAuthIndex,
            buildHeaderObject: () => ({}),
            entriesToModels: () => [],
            parseTextList: () => [],
            providersApi: { patchClaudeConfig: patch },
            showNotification: notify,
            t: (key: string) => key,
            buildClaudeSignature: () => '',
            updateConfigValue: () => {},
            getErrorMessage: String,
        }
    )
    const ctx = {
        isCurrent: () => true,
        editIndex: 0,
        configs: [original],
        setSaving: () => {},
        setConfigs: () => {},
        handleBack: () => {},
        allowNextNavigation: () => {},
        updateBaselineSignature: () => {},
    }
    const form = { ...original, nativeToolSearch: false, originalNativeToolSearch: false }
    await onSave({ ...ctx, form })
    expect(patch).toHaveBeenCalledTimes(1)
    expect(patch.mock.calls[0]?.[1]).not.toHaveProperty('nativeToolSearch')
    patch.mockClear()
    await onSave({ ...ctx, form: { ...form, nativeToolSearch: null } })
    expect(patch).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith('ai_providers.provider_changed', 'error')
})

test('Claude hidden cloak settings survive visible field edits and explicit inheritance', () => {
    const loaded = normalizeProviderKeyConfig({
        'api-key': 'masked',
        cloak: { 'cache-ttl': '1h', 'future-setting': { enabled: true }, 'cache-user-id': false },
    })!
    expect(loaded.cloak).toMatchObject({
        cacheUserId: false,
        additionalFields: { 'cache-ttl': '1h', 'future-setting': { enabled: true } },
    })
    expect(buildClaudeConfigPatchPayload({ ...loaded, prefix: 'edited' }, loaded)).not.toHaveProperty('cloak')
    for (const cacheUserId of [true, false, null]) {
        const original = { ...loaded, cloak: { ...loaded.cloak, mode: 'always', cacheUserId: !cacheUserId } }
        const patch = buildClaudeConfigPatchPayload({ ...loaded, cloak: { ...loaded.cloak, cacheUserId } }, original)
        expect(patch.cloak).toMatchObject({
            'cache-ttl': '1h',
            'future-setting': { enabled: true },
            'cache-user-id': cacheUserId,
        })
    }
    expect(buildClaudeConfigPatchPayload({ ...loaded, cloak: undefined }, loaded).cloak).toBeNull()
})

describe('buildClaudeConfigPatchPayload', () => {
    test('omits an unchanged or empty API key and sends explicit clears', () => {
        const payload = buildClaudeConfigPatchPayload(
            {
                apiKey: '',
                models: [],
                headers: {},
                excludedModels: [],
            },
            {
                apiKey: 'sk-m...tail',
                priority: 5,
                weight: 2,
                prefix: 'old',
                baseUrl: 'https://gateway.example',
                proxyUrl: 'http://proxy.example',
                headers: { 'X-Test': 'old' },
                models: [{ name: 'old' }],
                excludedModels: ['old'],
            }
        )

        expect(payload['api-key']).toBeUndefined()
        expect(payload).toEqual({
            priority: 0,
            weight: null,
            prefix: '',
            'base-url': '',
            'proxy-url': '',
            headers: {},
            models: [],
            'excluded-models': [],
        })
    })

    test('includes a replacement API key and complete model/cloak values', () => {
        const payload = buildClaudeConfigPatchPayload(
            {
                apiKey: 'new-secret',
                priority: 100,
                baseUrl: ' https://example.com/anthropic ',
                models: [{ name: 'deepseek-v4-pro', alias: '' }],
                cloak: { mode: 'always', strictMode: true, sensitiveWords: ['secret'] },
            },
            { apiKey: 'sk-m...tail' }
        )

        expect(payload['api-key']).toBe('new-secret')
        expect(payload.models).toEqual([{ name: 'deepseek-v4-pro', alias: 'deepseek-v4-pro' }])
        expect(payload.cloak).toEqual({
            mode: 'always',
            'strict-mode': true,
            'sensitive-words': ['secret'],
        })
    })

    test('preserves unchanged cloak values and explicitly clears visible cloak settings', () => {
        const cloak = { mode: 'auto', strictMode: false, sensitiveWords: ['secret'] }

        const unchanged = buildClaudeConfigPatchPayload(
            { apiKey: 'sk-m...tail', cloak },
            { apiKey: 'sk-m...tail', cloak }
        )
        expect(unchanged.cloak).toBeUndefined()

        const cleared = buildClaudeConfigPatchPayload({ apiKey: 'sk-m...tail' }, { apiKey: 'sk-m...tail', cloak })
        expect(cleared.cloak).toBeNull()
    })
})

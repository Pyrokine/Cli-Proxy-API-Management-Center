import type { CredentialConnectionPoolFields } from '@/components/providers/CredentialConnectionPoolFields'
import type { OpenAIFormState, ProviderFormState } from '@/components/providers/types'
import * as providerUtils from '@/components/providers/utils'
import * as modelEntries from '@/components/ui/modelInputListUtils'
import { buildBaseSignatureFields, normalizeModelEntriesForSignature } from '@/hooks/useProviderEditForm'
import { apiClient } from '@/services/api/client'
import {
    buildCodexConfigPatchRequest,
    buildOpenAIProviderPatchRequest,
    findProviderConfigIndexByAuthIndex,
    providersApi,
} from '@/services/api/providers'
import { normalizeClaudeFingerprintProfile, normalizeProviderKeyConfig } from '@/services/api/transformers'
import { useAuthStore } from '@/stores/useAuthStore'
import { useClaudeEditDraftStore } from '@/stores/useClaudeEditDraftStore'
import { useOpenAIEditDraftStore } from '@/stores/useOpenAIEditDraftStore'
import type { CredentialOverrides, OpenAIProviderConfig, ProviderKeyConfig } from '@/types'
import { parseGoDuration } from '@/utils/apiKeyPolicy'
import { getConnectionPoolError, readConnectionPool } from '@/utils/credentialConnectionPool'
import { getCredentialRetryValidationKey, getRequestScopedErrorsValidationKey } from '@/utils/credentialOverrides'
import { getCredentialWeightValidationKey } from '@/utils/credentialWeight'
import * as headers from '@/utils/headers'
import { getErrorMessage } from '@/utils/helpers'
import { normalizeModelThinking } from '@/utils/modelMetadata'
import { describe, expect, mock, spyOn, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import * as React from 'react'
import ts from 'typescript'
import { mockProviderWriteTransport } from './fixtures/providerWriteTransport'
import { sourceCallback, sourceExpression, sourceInitializer } from './sourceCallbacks'

const transpiler = new Bun.Transpiler({ loader: 'tsx', tsconfig: { compilerOptions: { jsx: 'react' } } })
const dependencies = {
    ...providerUtils,
    ...modelEntries,
    ...headers,
    buildBaseSignatureFields,
    normalizeModelEntriesForSignature,
    normalizeModelThinking,
    providersApi,
    findProviderConfigIndexByAuthIndex,
    normalizeClaudeFingerprintProfile,
    getCredentialWeightValidationKey,
    getCredentialRetryValidationKey,
    getRequestScopedErrorsValidationKey,
    getErrorMessage,
    nativeToolSearchAvailable: false,
    useCallback: <T>(callback: T) => callback,
    t: (key: string) => key,
}

// 执行现有页面的表单配置和保存回调，不调用 React 页面中的网络或模型测试
function pageBinding<T>(page: string, name: string, extra: Record<string, unknown> = {}): T {
    const source = readFileSync(new URL(`../src/pages/${page}.tsx`, import.meta.url), 'utf8')
    const tree = ts.createSourceFile(page, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    let declaration: ts.VariableDeclaration | undefined
    const visit = (node: ts.Node) => {
        if (ts.isVariableDeclaration(node) && node.name.getText(tree) === name) {
            declaration = node
        }
        ts.forEachChild(node, visit)
    }
    visit(tree)
    if (!declaration?.initializer) {
        throw new Error(`Missing page binding: ${page}.${name}`)
    }
    const globals = tree.statements
        .filter(
            node =>
                ts.isVariableStatement(node) ||
                (ts.isFunctionDeclaration(node) && !node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword))
        )
        .map(node => node.getText(tree))
        .join('\n')
    const code = transpiler.transformSync(`${globals}\nconst selected = ${declaration.initializer.getText(tree)}`)
    const scope = { ...dependencies, ...extra }
    return new Function(...Object.keys(scope), `${code}; return selected`)(...Object.values(scope)) as T
}

const original = {
    apiKey: 'synthetic-key',
    authIndex: 'synthetic-auth',
    name: 'synthetic-provider',
    baseUrl: 'https://example.test',
    apiKeyEntries: [],
    models: [],
}
const states: CredentialOverrides[] = [
    {},
    { disableCooling: false, requestRetry: 0 },
    { disableCooling: true, requestRetry: 2 },
    { disableCooling: false, requestRetry: -1 },
]
type TestForm = typeof original &
    CredentialOverrides & {
        headers: { key: string; value: string }[]
        modelEntries: { name: string; alias: string }[]
        excludedText: string
        disableCodexCloaking?: boolean
    }
type EditOptions = {
    configToForm: (config: typeof original & CredentialOverrides) => TestForm
    formToPayload: (form: TestForm) => ProviderKeyConfig
    buildSignature: (form: TestForm) => string
    updateConfig: (
        index: number,
        config: ProviderKeyConfig,
        previous: ProviderKeyConfig
    ) => Promise<ProviderKeyConfig[]>
}

for (const provider of ['Gemini', 'Interactions', 'Codex', 'XAI', 'Vertex'] as const) {
    describe(`${provider} override form`, () => {
        const options = pageBinding<EditOptions>(`AiProviders${provider}EditPage`, 'editOptions')
        test('preserves loaded overrides and detects inherit, false and zero edits', () => {
            const baseline = options.configToForm(original)
            for (const state of states) {
                const form = options.configToForm({ ...original, ...state })
                const payload = options.formToPayload(form)
                expect(payload.disableCooling).toBe(state.disableCooling)
                expect(payload.requestRetry).toBe(state.requestRetry)
                expect(options.buildSignature(form) === options.buildSignature(baseline)).toBe(
                    Object.keys(state).length === 0
                )
            }
            expect(options.buildSignature({ ...baseline, requestRetry: NaN })).not.toBe(
                options.buildSignature(baseline)
            )
        })
        test('sends only changed overrides through the existing save API', async () => {
            const previous = { ...original, ...states[2] }
            const getter = {
                Gemini: 'getGeminiKeys',
                Interactions: 'getInteractionsKeys',
                Codex: 'getCodexConfigs',
                XAI: 'getXAIConfigs',
                Vertex: 'getVertexConfigs',
            } as const
            const get = spyOn(providersApi, getter[provider]).mockResolvedValue([previous])
            const restoreTransport = mockProviderWriteTransport()
            const patch = spyOn(apiClient, 'patch')
            try {
                const form = options.configToForm(previous)
                await options.updateConfig(0, options.formToPayload(form), previous)
                expect(patch.mock.calls[0]?.[1]).toHaveProperty('value')
                expect((patch.mock.calls[0]?.[1] as { value: unknown }).value).not.toHaveProperty('request-retry')
                expect((patch.mock.calls[0]?.[1] as { value: unknown }).value).not.toHaveProperty('disable-cooling')
                await options.updateConfig(
                    0,
                    options.formToPayload({
                        ...form,
                        disableCooling: undefined,
                        requestRetry: undefined,
                    }),
                    previous
                )
                expect(patch.mock.calls[1]?.[1]).toMatchObject({
                    value: {
                        'disable-cooling': null,
                        'request-retry': null,
                    },
                })
            } finally {
                restoreTransport()
                get.mockRestore()
                patch.mockRestore()
            }
        })
        test('does not serialize invalid model metadata in the shared form payload', () => {
            const form = options.configToForm(original)
            const invalid = modelEntries.updateModelNumericField(
                { name: 'model-a', alias: '', maxContextLength: 8192 },
                'maxContextLength',
                '-1'
            )
            expect(modelEntries.getModelEntriesValidationKey([invalid])).toBe('ai_providers.model_context_invalid')
            if (provider !== 'Vertex') {
                expect(() => options.formToPayload({ ...form, modelEntries: [invalid] })).toThrow(
                    'ai_providers.model_context_invalid'
                )
            }
        })
    })
}

test('Codex key cloaking distinguishes inherit, enabled and disabled across load, form and save', async () => {
    const options = pageBinding<EditOptions>('AiProvidersCodexEditPage', 'editOptions')
    const loaded = {
        ...normalizeProviderKeyConfig({
            'api-key': original.apiKey,
            'disable-codex-cloaking': false,
        })!,
        ...original,
    }
    const form = options.configToForm(loaded)
    expect(options.formToPayload(form).disableCodexCloaking).toBe(false)
    expect(options.buildSignature({ ...form, disableCodexCloaking: true })).not.toBe(options.buildSignature(form))
    expect(options.buildSignature({ ...form, disableCodexCloaking: undefined })).not.toBe(options.buildSignature(form))
    expect(buildCodexConfigPatchRequest(0, options.formToPayload(form), loaded).value).not.toHaveProperty(
        'disable-codex-cloaking'
    )
    expect(
        buildCodexConfigPatchRequest(0, options.formToPayload({ ...form, disableCodexCloaking: true }), loaded).value
    ).toHaveProperty('disable-codex-cloaking', true)
    expect(
        buildCodexConfigPatchRequest(0, options.formToPayload({ ...form, disableCodexCloaking: undefined }), loaded)
            .value
    ).toHaveProperty('disable-codex-cloaking', null)
    const get = spyOn(providersApi, 'getCodexConfigs').mockResolvedValue([loaded])
    const restoreTransport = mockProviderWriteTransport()
    const post = spyOn(apiClient, 'post')
    const patch = spyOn(apiClient, 'patch')
    try {
        await options.updateConfig(0, options.formToPayload({ ...form, disableCodexCloaking: undefined }), loaded)
        expect(patch).toHaveBeenCalledWith(
            '/codex-api-key',
            expect.objectContaining({
                'auth-index': original.authIndex,
                value: expect.objectContaining({ 'disable-codex-cloaking': null }),
            }),
            {
                ...{ __authGeneration: apiClient.getAuthGeneration() },
                mutationReadback: expect.any(Function),
            }
        )
        await providersApi.createCodexConfig({ ...loaded, disableCodexCloaking: false })
        await providersApi.createCodexConfig({ ...loaded, disableCodexCloaking: undefined })
        await providersApi.createXAIConfig({ ...loaded, disableCodexCloaking: true })
        expect(post.mock.calls[0]?.[1]).toHaveProperty('disable-codex-cloaking', false)
        expect(post.mock.calls[1]?.[1]).not.toHaveProperty('disable-codex-cloaking')
        expect(post.mock.calls[2]?.[1]).not.toHaveProperty('disable-codex-cloaking')
    } finally {
        restoreTransport()
        get.mockRestore()
        post.mockRestore()
        patch.mockRestore()
    }
})

// noinspection JSUnusedLocalSymbols
for (const [target, value] of [
    ['false', false],
    ['inherit', null],
] as const) {
    test(`Claude cache-user-id ${target} flows from its control through sparse save and readback`, async () => {
        const previous: ProviderKeyConfig = {
            apiKey: 'synthetic-key',
            authIndex: 'synthetic-auth',
            baseUrl: 'https://fixture.invalid',
            proxyUrl: 'http://proxy.invalid',
            prefix: 'kept',
            priority: 1,
            weight: 2,
            disableCooling: false,
            requestRetry: 0,
            headers: { 'X-Keep': 'preserved' },
            excludedModels: ['keep,comma'],
            fingerprintProfile: 'claude-code-cli',
            rebuildMidSystemMessage: true,
            models: [
                {
                    name: 'Source',
                    alias: 'Public',
                    thinking: { min: 0, max: 64 },
                    'future-model': { keep: true },
                },
            ],
            cloak: { mode: 'always', strictMode: true, sensitiveWords: ['keep,word'], cacheUserId: true },
        }
        const expected = { ...previous, cloak: { ...previous.cloak, cacheUserId: value } }
        const page = 'AiProvidersClaudeEditLayout'
        const seed = pageBinding<
            (config: ProviderKeyConfig) => {
                form: ProviderFormState
            }
        >(page, 'seedDraftInit')
        let form = seed(previous).form
        const select = sourceExpression<
            React.ReactElement<{
                onChange: (next: string) => void
            }>
        >(
            'pages/AiProvidersClaudeEditPage.tsx',
            (node, tree) =>
                ts.isJsxSelfClosingElement(node) &&
                node.tagName.getText(tree) === 'Select' &&
                node.getText(tree).includes('form.cloak.cacheUserId'),
            {
                React,
                Select: () => null,
                form,
                controlsDisabled: false,
                t: (key: string) => key,
                setForm: (update: (previous: ProviderFormState) => ProviderFormState) => {
                    form = update(form)
                },
            }
        )
        select.props.onChange(target)
        const restoreTransport = mockProviderWriteTransport()
        const patch = spyOn(apiClient, 'patch')
        const read = spyOn(providersApi, 'getClaudeConfigs')
            .mockResolvedValueOnce([previous])
            .mockResolvedValueOnce([expected])
        const cache = mock()
        const baseline = mock()
        const back = mock()
        try {
            const onSave = pageBinding<(ctx: Record<string, unknown>) => Promise<void>>(page, 'onSave', {
                showNotification: mock(),
                updateConfigValue: cache,
            })
            await onSave({
                isCurrent: () => true,
                form,
                editIndex: 0,
                configs: [previous],
                setConfigs: mock(),
                setSaving: mock(),
                allowNextNavigation: mock(),
                updateBaselineSignature: baseline,
                handleBack: back,
            })
            expect(patch).toHaveBeenCalledTimes(1)
            expect(patch.mock.calls[0]?.[1]).toMatchObject({
                'auth-index': 'synthetic-auth',
                value: {
                    cloak: {
                        mode: 'always',
                        'strict-mode': true,
                        'sensitive-words': ['keep,word'],
                        'cache-user-id': value,
                    },
                },
            })
            expect(Object.keys((patch.mock.calls[0]?.[1] as { value: object }).value)).toEqual(['cloak'])
            expect(read).toHaveBeenCalledTimes(2)
            expect(cache).toHaveBeenCalledWith('claude-api-key', [expected])
            const signature = pageBinding<(form: ProviderFormState, model: string) => string>(
                page,
                'buildClaudeSignature'
            )
            expect(baseline).toHaveBeenCalledWith(signature(form, ''))
            expect(back).toHaveBeenCalledTimes(1)
        } finally {
            restoreTransport()
            patch.mockRestore()
            read.mockRestore()
        }
    })
}

for (const provider of ['Claude', 'OpenAI'] as const) {
    describe(`${provider} override draft and save`, () => {
        const page = `AiProviders${provider}EditLayout`
        const signature = pageBinding<(form: TestForm, model: string) => string>(page, `build${provider}Signature`)
        const seed = pageBinding<(config: typeof original & CredentialOverrides) => { form: TestForm }>(
            page,
            'seedDraftInit'
        )
        test('shares explicit values and clearing across draft route layers', () => {
            const useStore = provider === 'Claude' ? useClaudeEditDraftStore : useOpenAIEditDraftStore
            const store = useStore.getState()
            const key = `${provider}:synthetic-overrides`
            const updateForm = (overrides: CredentialOverrides) =>
                store.setDraftForm(key, <T extends CredentialOverrides>(form: T): T => ({ ...form, ...overrides }))
            store.acquireDraft(key)
            store.acquireDraft(key)
            updateForm({ disableCooling: false, requestRetry: 0 })
            store.releaseDraft(key)
            expect(useStore.getState().drafts[key].form).toMatchObject({ disableCooling: false, requestRetry: 0 })
            updateForm({ disableCooling: undefined, requestRetry: undefined })
            expect(useStore.getState().drafts[key].form.disableCooling).toBeUndefined()
            expect(useStore.getState().drafts[key].form.requestRetry).toBeUndefined()
            store.releaseDraft(key)
            expect(useStore.getState().drafts[key]).toBeUndefined()
        })
        test('updates transient draft fields without marking a pending configuration as loaded', () => {
            const useStore = provider === 'Claude' ? useClaudeEditDraftStore : useOpenAIEditDraftStore
            const store = useStore.getState()
            const key = `${provider}:pending-config`
            store.acquireDraft(key)
            try {
                store.setDraftTestStatus(key, 'idle')
                store.setDraftTestMessage(key, '')
                if (provider === 'OpenAI') {
                    const openAI = useOpenAIEditDraftStore.getState()
                    openAI.setDraftKeyTestStatus(key, 0, { status: 'idle', message: '' })
                    openAI.setDraftKeyTestStatuses(key, [])
                    openAI.resetDraftKeyTestStatuses(key, 1)
                } else {
                    const claude = useClaudeEditDraftStore.getState()
                    claude.markDraftApiKeyEdited(key)
                    claude.markDraftCredentialHeadersEdited(key, ['X-Fixture'])
                }
                expect(useStore.getState().drafts[key].initialized).toBe(false)
            } finally {
                store.releaseDraft(key)
            }
        })
        test('retains overrides in the draft and includes all three cooling states in dirty checks', () => {
            const baseline = seed(original).form
            for (const state of states) {
                const form = seed({ ...original, ...state }).form
                expect(form.disableCooling).toBe(state.disableCooling)
                expect(form.requestRetry).toBe(state.requestRetry)
                expect(signature(form, '') === signature(baseline, '')).toBe(Object.keys(state).length === 0)
            }
            expect(signature({ ...baseline, requestRetry: NaN }, '')).not.toBe(signature(baseline, ''))
        })
        test('sends explicit clears and keeps the draft open when its readback fails', async () => {
            const previous = { ...original, ...states[2] }
            const restoreTransport = mockProviderWriteTransport()
            const patch = spyOn(apiClient, 'patch')
            const read =
                provider === 'Claude'
                    ? spyOn(providersApi, 'getClaudeConfigs')
                          .mockResolvedValueOnce([previous])
                          .mockRejectedValue(new Error('synthetic reload failure'))
                    : spyOn(providersApi, 'getOpenAIProviders')
                          .mockResolvedValueOnce([previous])
                          .mockRejectedValue(new Error('synthetic reload failure'))
            const notify = mock()
            const updateConfigValue = mock()
            const baseline = mock()
            const navigate = mock()
            try {
                const onSave = pageBinding<(ctx: Record<string, unknown>) => Promise<void>>(page, 'onSave', {
                    showNotification: notify,
                    updateConfigValue,
                })
                const form = { ...seed(previous).form, disableCooling: undefined, requestRetry: undefined }
                await onSave({
                    isCurrent: () => true,
                    form,
                    testModel: '',
                    editIndex: 0,
                    configs: [previous],
                    setConfigs: mock(),
                    setSaving: mock(),
                    allowNextNavigation: mock(),
                    updateBaselineSignature: baseline,
                    handleBack: navigate,
                })
                expect(patch).toHaveBeenCalledTimes(1)
                expect(read).toHaveBeenCalledTimes(2)
                expect(patch.mock.calls[0]?.[1]).toMatchObject({
                    value: {
                        'disable-cooling': null,
                        'request-retry': null,
                    },
                })
                expect(updateConfigValue).not.toHaveBeenCalled()
                expect(baseline).not.toHaveBeenCalled()
                expect(navigate).not.toHaveBeenCalled()
                expect(notify.mock.calls).toEqual([[expect.stringContaining('synthetic reload failure'), 'error']])
            } finally {
                restoreTransport()
                patch.mockRestore()
                read.mockRestore()
            }
        })
        test('rejects invalid model numbers before entering the save transaction', async () => {
            const patch = spyOn(apiClient, 'patch').mockResolvedValue({})
            const notify = mock()
            const updateConfigValue = mock()
            const setSaving = mock()
            const navigate = mock()
            const baseline = mock()
            const onSave = pageBinding<(ctx: Record<string, unknown>) => Promise<void>>(page, 'onSave', {
                showNotification: notify,
                updateConfigValue,
            })
            const model = {
                name: 'model-a',
                alias: '',
                maxContextLength: 8192,
                thinking: { min: 0, max: 128 },
            }
            const cases = [
                [
                    modelEntries.updateModelNumericField(model, 'maxContextLength', 'not-a-number'),
                    'ai_providers.model_context_invalid',
                ],
                [
                    modelEntries.updateModelNumericField(model, 'min', '-1'),
                    'ai_providers.model_thinking_budget_invalid',
                ],
                [modelEntries.updateModelNumericField(model, 'min', '256'), 'ai_providers.model_thinking_budget_range'],
            ] as const
            try {
                for (const [entry, key] of cases) {
                    await onSave({
                        isCurrent: () => true,
                        form: { ...seed(original).form, modelEntries: [entry] },
                        testModel: '',
                        editIndex: 0,
                        configs: [original],
                        setConfigs: mock(),
                        setSaving,
                        allowNextNavigation: mock(),
                        updateBaselineSignature: baseline,
                        handleBack: navigate,
                    })
                    expect(notify.mock.calls[notify.mock.calls.length - 1]).toEqual([key, 'error'])
                }
                expect(patch).not.toHaveBeenCalled()
                expect(setSaving).not.toHaveBeenCalled()
                expect(updateConfigValue).not.toHaveBeenCalled()
                expect(baseline).not.toHaveBeenCalled()
                expect(navigate).not.toHaveBeenCalled()
            } finally {
                patch.mockRestore()
            }
        })
        test('rejects unsafe retry values before any save, cache change or navigation', async () => {
            const patch = spyOn(apiClient, 'patch').mockResolvedValue({})
            const notify = mock()
            const updateConfigValue = mock()
            const onSave = pageBinding<(ctx: Record<string, unknown>) => Promise<void>>(page, 'onSave', {
                showNotification: notify,
                updateConfigValue,
            })
            try {
                for (const retry of [NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
                    await onSave({
                        isCurrent: () => true,
                        form: { ...seed(original).form, requestRetry: retry },
                        configs: [original],
                        editIndex: 0,
                        testModel: '',
                    })
                }
                expect(patch).not.toHaveBeenCalled()
                expect(updateConfigValue).not.toHaveBeenCalled()
                expect(notify).toHaveBeenCalledTimes(4)
            } finally {
                patch.mockRestore()
            }
        })
    })
}

test('OpenAI connectivity selection does not dirty a form or enter its management payload', async () => {
    const signature = pageBinding<(form: TestForm, model: string) => string>(
        'AiProvidersOpenAIEditLayout',
        'buildOpenAISignature'
    )
    const seed = pageBinding<(config: typeof original) => { form: TestForm }>(
        'AiProvidersOpenAIEditLayout',
        'seedDraftInit'
    )
    const form = { ...seed(original).form, modelEntries: [{ name: 'model-a', alias: '', testModel: 'obsolete' }] }
    expect(signature(form, 'model-a')).toBe(signature(form, 'model-b'))
    const restoreTransport = mockProviderWriteTransport()
    const post = spyOn(apiClient, 'post')
    const patch = spyOn(apiClient, 'patch')
    const read = spyOn(providersApi, 'getOpenAIProviders').mockResolvedValue([original])
    try {
        const onSave = pageBinding<(ctx: Record<string, unknown>) => Promise<void>>(
            'AiProvidersOpenAIEditLayout',
            'onSave',
            { showNotification: mock(), updateConfigValue: mock() }
        )
        await onSave({
            isCurrent: () => true,
            form,
            testModel: 'model-b',
            editIndex: 0,
            configs: [original],
            setConfigs: mock(),
            setSaving: mock(),
            allowNextNavigation: mock(),
            updateBaselineSignature: mock(),
            handleBack: mock(),
        })
        const payload = (patch.mock.calls[0]?.[1] as { value: { models: Array<Record<string, unknown>> } })?.value
        expect(payload).not.toHaveProperty('test-model')
        expect(payload.models[0]).not.toHaveProperty('test-model')
        await providersApi.createOpenAIProvider({
            ...original,
            testModel: 'model-b',
            models: [{ name: 'model-a', testModel: 'obsolete' }],
        })
        const createPayload = post.mock.calls[0]?.[1] as { models: Array<Record<string, unknown>> }
        expect(createPayload).not.toHaveProperty('test-model')
        expect(createPayload.models[0]).not.toHaveProperty('test-model')
    } finally {
        restoreTransport()
        post.mockRestore()
        patch.mockRestore()
        read.mockRestore()
    }
})

test('shared provider form disables saving an invalid model draft', () => {
    const file = 'hooks/useProviderEditForm.ts'
    const isEditorReady = sourceInitializer<boolean>(file, 'isEditorReady', {
        saving: false,
        resolvedLoading: false,
        invalidIndexParam: false,
        invalidIndex: false,
    })
    const canSave = (entry: modelEntries.ModelEntry) =>
        sourceInitializer<boolean>(file, 'canSave', {
            form: { modelEntries: [entry] },
            getCredentialRetryValidationKey,
            getModelEntriesValidationKey: modelEntries.getModelEntriesValidationKey,
            disableControls: false,
            isEditorReady,
        })
    const entry = { name: 'model-a', alias: '', maxContextLength: 8192 }
    expect(canSave(entry)).toBe(true)
    const invalid = modelEntries.updateModelNumericField(entry, 'maxContextLength', 'bad')
    expect(canSave(invalid)).toBe(false)
})

test('Vertex rules reach create and sparse PATCH while its model serializer stays unchanged', async () => {
    const options = pageBinding<EditOptions>('AiProvidersVertexEditPage', 'editOptions')
    const rules = [{ status: 429, match: ['overloaded'], matchRegex: ['(?i)quota\\s+limit'], action: 'stop' }]
    const previous: ProviderKeyConfig = {
        ...original,
        openAPI: false,
        interactions: true,
        models: [{ name: 'vertex-model', 'future-model': { keep: true } }],
    }
    const form = options.configToForm(previous as typeof original)
    const updated = { ...form, requestScopedErrors: rules, disableCooling: false, requestRetry: 0 }
    expect(options.buildSignature(updated)).not.toBe(options.buildSignature(form))
    const payload = options.formToPayload(updated)
    expect(payload.requestScopedErrors).toEqual(rules)
    const read = spyOn(providersApi, 'getVertexConfigs').mockResolvedValue([previous])
    const restoreTransport = mockProviderWriteTransport()
    const post = spyOn(apiClient, 'post')
    const patch = spyOn(apiClient, 'patch')
    try {
        await providersApi.createVertexConfig(payload)
        expect(post.mock.calls[0]?.[1]).toMatchObject({
            'request-scoped-errors': [
                { status: 429, match: ['overloaded'], 'match-regexr': ['(?i)quota\\s+limit'], action: 'stop' },
            ],
            'disable-cooling': false,
            'request-retry': 0,
            openapi: false,
            models: [{ name: 'vertex-model', 'future-model': { keep: true } }],
        })
        await options.updateConfig(0, payload, previous)
        expect((patch.mock.calls[0]?.[1] as { value: object }).value).toEqual({
            'request-scoped-errors': [
                { status: 429, match: ['overloaded'], 'match-regexr': ['(?i)quota\\s+limit'], action: 'stop' },
            ],
            'disable-cooling': false,
            'request-retry': 0,
        })
        const loaded = { ...previous, requestScopedErrors: rules }
        read.mockResolvedValue([loaded])
        for (const requestScopedErrors of [[], undefined]) {
            await options.updateConfig(0, { ...loaded, requestScopedErrors }, loaded)
            expect((patch.mock.calls[patch.mock.calls.length - 1]?.[1] as { value: object }).value).toEqual({
                'request-scoped-errors': [],
            })
        }
        await providersApi.createVertexConfig({ ...previous, requestScopedErrors: [] })
        expect(post.mock.calls[post.mock.calls.length - 1]?.[1]).toHaveProperty('request-scoped-errors', [])
    } finally {
        restoreTransport()
        read.mockRestore()
        post.mockRestore()
        patch.mockRestore()
    }
})

describe('shared override controls', () => {
    const fields = sourceCallback<
        (
            props: CredentialOverrides & { disabled: boolean; onChange: (value: CredentialOverrides) => void }
        ) => React.ReactElement<{ children: React.ReactElement[] }>
    >('components/providers/CredentialOverrideFields.tsx', 'CredentialOverrideFields', {
        React,
        Input: 'retry-input',
        Select: 'cooling-select',
        useId: () => 'cooling-control',
        useTranslation: () => ({ t: (key: string) => key }),
        getCredentialRetryValidationKey,
    })

    test('exposes three explicit choices and preserves zero and inherit in change events', () => {
        const changes = mock()
        const tree = fields({ disabled: false, onChange: changes })
        const group = tree.props.children[0] as React.ReactElement<{ children: React.ReactElement[] }>
        const select = group.props.children[1] as React.ReactElement<{
            value: string
            options: { value: string }[]
            onChange: (value: string) => void
        }>
        expect(select.props.value).toBe('inherit')
        expect(select.props.options.map(option => option.value)).toEqual(['inherit', 'false', 'true'])
        for (const value of ['false', 'true', 'inherit']) {
            select.props.onChange(value)
        }
        expect(changes.mock.calls).toEqual([
            [{ disableCooling: false }],
            [{ disableCooling: true }],
            [{ disableCooling: undefined }],
        ])
    })
    test('checks raw integers before conversion and does not turn invalid input into inheritance', () => {
        const changes = mock()
        const tree = fields({ disabled: false, requestRetry: 0, onChange: changes })
        const input = tree.props.children[1] as React.ReactElement<{
            value: number
            onChange: (event: unknown) => void
            'aria-label': string
        }>
        expect(input.props.value).toBe(0)
        expect(input.props['aria-label']).toBe('auth_files.request_retry_label')
        for (const [raw, expected] of [
            ['', undefined],
            ['-1', -1],
            ['0', 0],
            ['2', 2],
            ['9007199254740991', Number.MAX_SAFE_INTEGER],
        ] as const) {
            input.props.onChange({ target: { value: raw, validity: { badInput: false } } })
            expect(changes.mock.calls[changes.mock.calls.length - 1]?.[0]).toEqual({ requestRetry: expected })
        }
        for (const raw of ['1.5', '9007199254740990.5', '9007199254740992', '1e999']) {
            input.props.onChange({ target: { value: raw, validity: { badInput: false } } })
            expect(
                getCredentialRetryValidationKey(changes.mock.calls[changes.mock.calls.length - 1]?.[0].requestRetry)
            ).toBe('auth_files.request_retry_invalid')
        }
        input.props.onChange({ target: { value: '', validity: { badInput: true } } })
        expect(Number.isNaN(changes.mock.calls[changes.mock.calls.length - 1]?.[0].requestRetry)).toBe(true)
    })
})

const flatPoolProviders = [
    ['Gemini', 'gemini-api-key', 'getGeminiKeys', 'createGeminiKey', 'patchGeminiKey'],
    ['Interactions', 'interactions-api-key', 'getInteractionsKeys', 'createInteractionsKey', 'patchInteractionsKey'],
    ['Codex', 'codex-api-key', 'getCodexConfigs', 'createCodexConfig', 'patchCodexConfig'],
    ['Meta', 'meta-api-key', 'getMetaConfigs', 'createMetaConfig', 'patchMetaConfig'],
    ['XAI', 'xai-api-key', 'getXAIConfigs', 'createXAIConfig', 'patchXAIConfig'],
    ['Vertex', 'vertex-api-key', 'getVertexConfigs', 'createVertexConfig', 'patchVertexConfig'],
    ['Claude', 'claude-api-key', 'getClaudeConfigs', 'createClaudeConfig', 'patchClaudeConfig'],
] as const
const importedPool = { 'idle-conn-timeout': 'invalid-duration', 'max-idle-conns-per-host': 0 }
const explicitPool = { enabled: false, 'idle-conn-timeout': '0', 'max-idle-conns-per-host': 0 }

test.each(flatPoolProviders)(
    '%s keeps sparse connection-pool writes and reads the original through its v0 resource',
    async (page, resource, getter, create, patchProvider) => {
        const path = `/${resource}`
        const wire = {
            'api-key': original.apiKey,
            'auth-index': original.authIndex,
            'base-url': original.baseUrl,
            'proxy-url': 'http://proxy.invalid',
            'connection-pool': importedPool,
            ...(page === 'Codex' || page === 'XAI' ? { websockets: true } : {}),
            ...(page === 'Codex' ? { 'alpha-search': true } : {}),
            ...(page === 'Vertex'
                ? {
                      openapi: false,
                      'openapi-location': 'us-central1',
                      models: [{ name: 'fixture-model', 'future-model': { keep: true } }],
                  }
                : {}),
        }
        const read = spyOn(apiClient, 'get').mockResolvedValue({ [resource]: [wire] })
        const restoreTransport = mockProviderWriteTransport()
        const post = spyOn(apiClient, 'post')
        const patch = spyOn(apiClient, 'patch')
        try {
            const [previous] = await providersApi[getter]()
            expect(previous.connectionPool).toEqual(importedPool)
            expect(read.mock.calls[0]?.[0]).toBe(path)
            const back = mock()
            const cache = mock()
            const options =
                page === 'Claude' ? undefined : pageBinding<EditOptions>(`AiProviders${page}EditPage`, 'editOptions')
            const save = async (pool: unknown) => {
                if (options) {
                    const form = options.configToForm(previous as typeof original)
                    const edited = { ...form, connectionPool: pool }
                    expect(options.formToPayload(edited).connectionPool).toEqual(pool)
                    if (pool !== importedPool) {
                        expect(options.buildSignature(edited)).not.toBe(options.buildSignature(form))
                    }
                    return options.updateConfig(0, options.formToPayload(edited), previous)
                } else {
                    const layout = 'AiProvidersClaudeEditLayout'
                    const seed = pageBinding<(entry: ProviderKeyConfig) => { form: ProviderFormState }>(
                        layout,
                        'seedDraftInit'
                    )
                    const onSave = pageBinding<(ctx: Record<string, unknown>) => Promise<void>>(layout, 'onSave', {
                        showNotification: mock(),
                        updateConfigValue: cache,
                    })
                    const form = seed(previous).form
                    expect(form.connectionPool).toEqual(importedPool)
                    await onSave({
                        form: { ...form, connectionPool: pool },
                        configs: [previous],
                        editIndex: 0,
                        isCurrent: () => true,
                        setConfigs: mock(),
                        setSaving: mock(),
                        allowNextNavigation: mock(),
                        updateBaselineSignature: mock(),
                        handleBack: back,
                    })
                    return cache.mock.calls[cache.mock.calls.length - 1]?.[1]
                }
            }
            await save(previous.connectionPool)
            for (const pool of [explicitPool, {}]) {
                await save(pool)
            }
            read.mockResolvedValueOnce({ [resource]: [wire] }).mockResolvedValueOnce({
                [resource]: [{ ...wire, 'connection-pool': undefined }],
            })
            const readback = await save(undefined)
            expect(patch.mock.calls.map(([url, body]) => [url, (body as { value: unknown }).value])).toEqual([
                [path, {}],
                [path, { 'connection-pool': explicitPool }],
                [path, { 'connection-pool': {} }],
                [path, { 'connection-pool': null }],
            ])
            expect(patch.mock.calls[3]?.[1]).toMatchObject({ index: 0, 'auth-index': original.authIndex })
            const cleared = { ...previous }
            delete cleared.connectionPool
            expect(readback).toEqual([cleared])
            if (page === 'Vertex') {
                expect(previous).toMatchObject({
                    openAPI: false,
                    openAPILocation: 'us-central1',
                    proxyUrl: 'http://proxy.invalid',
                    models: [{ name: 'fixture-model', 'future-model': { keep: true } }],
                })
            }
            if (page === 'Claude') {
                expect(back).toHaveBeenCalledTimes(4)
                expect(cache).toHaveBeenLastCalledWith(resource, [cleared])
            }
            await providersApi[create]({ ...previous, connectionPool: {} })
            await providersApi[create]({ ...previous, connectionPool: undefined })
            expect(post.mock.calls[0]?.[1]).toHaveProperty('connection-pool', {})
            expect(post.mock.calls[1]?.[1]).not.toHaveProperty('connection-pool')
            await expect(
                providersApi[patchProvider](
                    0,
                    {
                        ...previous,
                        connectionPool: { 'idle-conn-timeout': '3d' },
                    },
                    previous
                )
            ).rejects.toThrow()
            expect(patch).toHaveBeenCalledTimes(4)
        } finally {
            restoreTransport()
            read.mockRestore()
            post.mockRestore()
            patch.mockRestore()
        }
    }
)

test('OpenAI key edits clear one override without writing channel defaults or other fields', async () => {
    const resource = '/openai-compatibility'
    const channelPool = { enabled: true, 'idle-conn-timeout': '45s', 'max-idle-conns-per-host': 7 }
    const wire = {
        name: 'synthetic-channel',
        'base-url': original.baseUrl,
        'connection-pool': channelPool,
        'support-prompt-cache-key': true,
        'api-key-entries': [
            {
                'api-key': 'fixture-a',
                'proxy-url': 'http://proxy.invalid',
                weight: 2,
                'connection-pool': explicitPool,
            },
            { 'api-key': 'fixture-b', 'connection-pool': importedPool },
        ],
    }
    const read = spyOn(apiClient, 'get').mockResolvedValue({ 'openai-compatibility': [wire] })
    const restoreTransport = mockProviderWriteTransport()
    const patch = spyOn(apiClient, 'patch')
    const post = spyOn(apiClient, 'post')
    try {
        const [previous] = await providersApi.getOpenAIProviders()
        expect(previous.connectionPool).toEqual(channelPool)
        expect(previous.apiKeyEntries.map(entry => entry.connectionPool)).toEqual([explicitPool, importedPool])
        const layout = 'AiProvidersOpenAIEditLayout'
        const seed = pageBinding<(entry: OpenAIProviderConfig) => { form: OpenAIFormState }>(layout, 'seedDraftInit')
        const signature = pageBinding<(form: OpenAIFormState, model: string) => string>(layout, 'buildOpenAISignature')
        let form = seed(previous).form
        const baseline = signature(form, '')
        const scope = {
            list: form.apiKeyEntries,
            setForm: (update: (previous: OpenAIFormState) => OpenAIFormState) => {
                form = update(form)
            },
            setDraftKeyTestStatus: mock(),
            idleKeyTestStatus: () => ({ status: 'idle', message: '' }),
        }
        const page = 'pages/AiProvidersOpenAIEditPage.tsx'
        const row = sourceExpression<React.ReactElement<React.ComponentProps<typeof CredentialConnectionPoolFields>>>(
            page,
            node => ts.isJsxSelfClosingElement(node) && node.tagName.getText() === 'CredentialConnectionPoolFields',
            {
                React,
                CredentialConnectionPoolFields: 'pool-fields',
                styles: {},
                form,
                index: 0,
                entry: form.apiKeyEntries[0],
                controlsDisabled: false,
                updateEntry: sourceInitializer(page, 'updateEntry', scope),
            }
        )
        expect(row.props.inherited).toEqual(channelPool)
        expect(row.props.value).toEqual(explicitPool)
        const weight = sourceExpression<React.ReactElement<React.InputHTMLAttributes<HTMLInputElement>>>(
            page,
            node =>
                ts.isJsxSelfClosingElement(node) &&
                node.tagName.getText() === 'input' &&
                node.attributes.properties.some(prop => ts.isJsxAttribute(prop) && prop.name.getText() === 'step'),
            {
                React,
                entry: form.apiKeyEntries[0],
                index: 0,
                updateEntry: mock(),
                controlsDisabled: false,
                t: (key: string) => key,
                keyWeightHintId: 'weight-description',
                styles: {},
                MAX_CREDENTIAL_WEIGHT: 100,
            }
        )
        expect(weight.props['aria-label']).toBe('ai_providers.weight_label')
        const description = sourceExpression<React.ReactElement<{ id: string; children: string }>>(
            page,
            node =>
                ts.isJsxElement(node) &&
                node.openingElement.attributes.properties.some(
                    prop =>
                        ts.isJsxAttribute(prop) &&
                        prop.name.getText() === 'id' &&
                        prop.initializer?.getText() === '{keyWeightHintId}'
                ),
            { React, t: (key: string) => key, keyWeightHintId: 'weight-description' }
        )
        expect(weight.props['aria-describedby']).toBe(description.props.id)
        expect(description.props.children).toBe('ai_providers.weight_hint')
        row.props.onChange(undefined)
        expect(signature(form, '')).not.toBe(baseline)
        const cache = mock()
        const onSave = pageBinding<(ctx: Record<string, unknown>) => Promise<void>>(layout, 'onSave', {
            showNotification: mock(),
            updateConfigValue: cache,
        })
        const [firstKey, secondKey] = wire['api-key-entries']
        read.mockResolvedValueOnce({ 'openai-compatibility': [wire] }).mockResolvedValueOnce({
            'openai-compatibility': [
                { ...wire, 'api-key-entries': [{ ...firstKey, 'connection-pool': undefined }, secondKey] },
            ],
        })
        await onSave({
            form,
            configs: [previous],
            editIndex: 0,
            testModel: '',
            isCurrent: () => true,
            setConfigs: mock(),
            setSaving: mock(),
            allowNextNavigation: mock(),
            updateBaselineSignature: mock(),
            handleBack: mock(),
        })
        expect(patch.mock.calls[0]?.slice(0, 2)).toEqual([
            resource,
            {
                index: 0,
                name: previous.name,
                value: {
                    'api-key-entries': [
                        { 'api-key': 'fixture-a', 'proxy-url': 'http://proxy.invalid', weight: 2 },
                        { 'api-key': 'fixture-b', 'connection-pool': importedPool },
                    ],
                },
            },
        ])
        expect(cache.mock.calls[0]?.[1]?.[0]).toMatchObject({ connectionPool: channelPool })
        expect(cache.mock.calls[0]?.[1]?.[0].apiKeyEntries[0]).not.toHaveProperty('connectionPool')
        expect(buildOpenAIProviderPatchRequest(0, { ...previous, prefix: 'new' }, previous).value).toEqual({
            prefix: 'new',
        })
        for (const pool of [{}, explicitPool]) {
            await providersApi.createOpenAIProvider({
                ...previous,
                apiKeyEntries: [
                    {
                        apiKey: 'fixture-new',
                        connectionPool: pool,
                    },
                ],
            })
        }
        expect(post.mock.calls.map(call => call[1])).toEqual(
            [{}, explicitPool].map(pool => ({
                name: previous.name,
                'base-url': previous.baseUrl,
                'support-prompt-cache-key': true,
                'api-key-entries': [{ 'api-key': 'fixture-new', 'connection-pool': pool }],
            }))
        )
        expect(() =>
            buildOpenAIProviderPatchRequest(
                0,
                {
                    ...previous,
                    apiKeyEntries: [
                        { apiKey: 'fixture-unsafe', connectionPool: { 'max-idle-conns-per-host': 2 ** 53 } },
                    ],
                },
                previous
            )
        ).toThrow()
    } finally {
        restoreTransport()
        read.mockRestore()
        patch.mockRestore()
        post.mockRestore()
    }
})

test('credential pool controls follow server capability and keep explicit values and disablement', async () => {
    type Field = React.ReactElement<{
        value: string
        disabled: boolean
        placeholder?: string
        error?: string
        onChange: (value: unknown) => void
    }>
    type Fields = React.ReactElement<{ disabled?: boolean; children?: React.ReactNode }>
    const componentFile = 'components/providers/CredentialConnectionPoolFields.tsx'
    type Limits = React.ReactElement<Record<string, unknown>, (props: Record<string, unknown>) => Fields>
    const translation = () => ({
        t: (key: string, options?: { defaultValue: string }) => options?.defaultValue ?? key,
    })
    const limits = sourceCallback<Limits['type']>(componentFile, 'ConnectionPoolLimits', {
        React,
        Input: 'pool-input',
        useTranslation: translation,
        parseGoDuration,
        inputValue: sourceInitializer(componentFile, 'inputValue', {}),
    })
    const fields = sourceCallback<
        (props: React.ComponentProps<typeof CredentialConnectionPoolFields>) => Fields | null
    >(componentFile, 'CredentialConnectionPoolFields', {
        React,
        Select: 'pool-select',
        ConnectionPoolLimits: limits,
        useId: () => 'pool-fixture',
        useTranslation: translation,
        useAuthStore: (select: (state: ReturnType<typeof useAuthStore.getState>) => unknown) =>
            select(useAuthStore.getState()),
        readConnectionPool,
        getConnectionPoolError,
        poolMode: sourceCallback(componentFile, 'poolMode', {}),
        withPoolField: sourceInitializer(componentFile, 'withPoolField', {}),
    })
    const { serverVersion, serverBuildDate, serverMinPanelVersion, serverFeatures, serverVersionSource } =
        useAuthStore.getState()
    const get = spyOn(apiClient, 'get')
    try {
        const onChange = mock()
        for (const advertised of [undefined, false, 'true', true]) {
            get.mockResolvedValue({
                version: 'synthetic-version',
                features: { credential_connection_pool: advertised },
            })
            await useAuthStore.getState().refreshServerVersion()
            const tree = fields({ value: importedPool, disabled: false, onChange })
            expect(tree === null).toBe(advertised !== true)
        }
        expect(get.mock.calls.map(call => call[0])).toEqual(Array(4).fill('/version'))
        const render = (value: unknown, disabled = false, inherited?: unknown) => {
            const tree = fields({ value, inherited, disabled, onChange })!
            const [, select, details] = React.Children.toArray(tree.props.children) as [unknown, Field, Limits?]
            const [timeout, count] = React.Children.toArray(details?.type(details.props).props.children) as Field[]
            return { select, timeout, count, tree }
        }
        expect(render(undefined).select.props.value).toBe('inherit')
        const empty = render({})
        expect(empty.select.props.value).toBe('default')
        expect([empty.timeout.props.placeholder, empty.count.props.placeholder]).toEqual(['300s', '2'])
        const loaded = render(importedPool, false, { 'idle-conn-timeout': '45s', 'max-idle-conns-per-host': 7 })
        expect([loaded.timeout.props.value, loaded.count.props.value]).toEqual(['invalid-duration', '0'])
        expect([loaded.timeout.props.placeholder, loaded.count.props.placeholder]).toEqual(['45s', '7'])
        expect(loaded.timeout.props.error).toBeTruthy()
        const disabled = render(explicitPool, true)
        expect(disabled.select.props.value).toBe('false')
        expect(
            [disabled.tree, disabled.select, disabled.timeout, disabled.count].every(node => node.props.disabled)
        ).toBe(true)
        disabled.select.props.onChange('inherit')
        expect(onChange).not.toHaveBeenCalled()
        render(undefined).select.props.onChange('default')
        empty.select.props.onChange('true')
        empty.select.props.onChange('false')
        loaded.select.props.onChange('inherit')
        expect(onChange.mock.calls).toEqual([[{}], [{ enabled: true }], [{ enabled: false }], [undefined]])
        empty.count.props.onChange({ target: { value: '0' } })
        empty.count.props.onChange({ target: { value: '9007199254740992' } })
        loaded.timeout.props.onChange({ target: { value: '-1.5s' } })
        expect(onChange.mock.calls.slice(4)).toEqual([
            [{ 'max-idle-conns-per-host': 0 }],
            [{ 'max-idle-conns-per-host': '9007199254740992' }],
            [{ ...importedPool, 'idle-conn-timeout': '-1.5s' }],
        ])
        expect(getConnectionPoolError({ 'max-idle-conns-per-host': Number.MIN_SAFE_INTEGER })).toBeUndefined()
        expect(getConnectionPoolError({ 'idle-conn-timeout': '9223372036854775808ns' })?.field).toBe('timeout')
        expect(getConnectionPoolError({ 'max-idle-conns-per-host': 2 ** 53 })?.field).toBe('maxIdle')
        expect(getConnectionPoolError(['malformed'])?.field).toBe('mode')
    } finally {
        get.mockRestore()
        useAuthStore.setState({
            serverVersion,
            serverBuildDate,
            serverMinPanelVersion,
            serverFeatures,
            serverVersionSource,
        })
    }
})

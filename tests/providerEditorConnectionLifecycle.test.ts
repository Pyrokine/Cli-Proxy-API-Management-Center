import { describe, expect, mock, test } from 'bun:test'
import { setImmediate as flush } from 'node:timers/promises'
import { createMemoryRouter } from 'react-router'
import { sourceCallback, sourceInitializer } from './sourceCallbacks'

const formFile = 'hooks/useProviderEditForm.ts'
const layoutFile = 'hooks/useProviderEditLayout.ts'
const vendorFile = 'components/credentials/VendorSection.tsx'
const t = (key: string) => key

function captureEditor(router: ReturnType<typeof createMemoryRouter>, withModels = false) {
    const cleanups: Array<() => void> = []
    const ownsEditor = sourceCallback<(withModels: boolean) => () => boolean>(formFile, 'useProviderEditorCurrent', {
        useLocation: () => router.state.location,
        useContext: () => ({ router }),
        UNSAFE_DataRouterContext: null,
        usePageTransitionLayer: () => ({ status: 'current' }),
        useMemo: (init: () => unknown) => init(),
        useSyncExternalStore: (subscribe: (notify: () => void) => () => void, read: () => symbol | null) => {
            cleanups.push(subscribe(() => {}))
            return read()
        },
        useLayoutEffect: (mount: () => () => void) => cleanups.push(mount()),
        useRef: (current: unknown) => ({ current }),
        useCallback: (callback: () => boolean) => callback,
    })(withModels)
    return { ownsEditor, unmount: () => cleanups.forEach(cleanup => cleanup()) }
}

describe('provider editor connection lifecycle', () => {
    test('keeps one editor in its models route and revokes callbacks after leaving and returning', async () => {
        const root = '/credentials/claude/0'
        const router = createMemoryRouter([{ path: '*' }], { initialEntries: [root] })
        const first = captureEditor(router, true)
        expect(first.ownsEditor()).toBe(true)
        await router.navigate(`${root}/models`)
        expect(first.ownsEditor()).toBe(true)
        await router.navigate('/credentials/claude/1')
        expect(first.ownsEditor()).toBe(false)
        await router.navigate(root)
        expect(first.ownsEditor()).toBe(false)
        const returned = captureEditor(router, true)
        expect(returned.ownsEditor()).toBe(true)
        returned.unmount()
        expect(returned.ownsEditor()).toBe(false)
        first.unmount()
        router.dispose()
    })

    test('Codex exposes stable discovery inputs while the configuration request is pending', () => {
        const config = {
            buildEmptyForm: sourceInitializer<() => { headers: unknown[]; modelEntries: unknown[] }>(
                'pages/AiProvidersCodexEditPage.tsx',
                'buildEmptyForm',
                {}
            ),
        }
        const [emptyForm] = sourceInitializer<[ReturnType<typeof config.buildEmptyForm>]>(formFile, 'emptyForm', {
            config,
            useState: (init: typeof config.buildEmptyForm) => [init()],
        })
        const storedForm = { ...emptyForm, authIndex: 'previous-connection' }
        const render = (sourceLoaded: boolean) =>
            sourceInitializer<typeof storedForm>(formFile, 'form', {
                config,
                emptyForm,
                sourceLoaded,
                storedForm,
            })
        const pending = render(false)
        expect(pending.authIndex).toBeUndefined()
        expect(render(false).headers).toBe(pending.headers)
        expect(render(false).modelEntries).toBe(pending.modelEntries)
        expect(render(true)).toBe(storedForm)
    })

    test('the selected entry and baseline are initialized before the editor is enabled', async () => {
        const entry = { authIndex: 'fixture-entry', prefix: 'fixture prefix' }
        const pending = Promise.withResolvers<(typeof entry)[]>()
        const events: Array<[string, unknown]> = []
        const record = (name: string) => (value: unknown) => events.push([name, value])
        const effect = sourceCallback<() => () => void>(
            formFile,
            'useEffect',
            {
                authGeneration: 2,
                editIndex: 1,
                isCurrent: () => true,
                t,
                configHelpers: {},
                emptyForm: {},
                config: {
                    loadConfigs: () => pending.promise,
                    configToForm: (value: typeof entry) => ({ prefix: value.prefix }),
                    buildSignature: (value: { prefix?: string }) => value.prefix ?? '',
                },
                setStoredForm: record('form'),
                setBaselineSignature: record('baseline'),
                setLoadedSource: record('owner'),
                setConfigs: mock(),
                setError: mock(),
            },
            0
        )
        const cleanup = effect()
        await flush()
        expect(events).toContainEqual(['owner', null])
        events.length = 0
        pending.resolve([{ ...entry, authIndex: 'different', prefix: 'different' }, entry])
        await flush()
        expect(events).toEqual([
            ['form', { prefix: entry.prefix }],
            ['baseline', entry.prefix],
            ['owner', { generation: 2, index: 1 }],
        ])
        const loadedSource = { generation: 2, index: 1 }
        expect(sourceInitializer(formFile, 'sourceLoaded', { loadedSource, authGeneration: 2, editIndex: 1 })).toBe(
            true
        )
        expect(sourceInitializer(formFile, 'sourceLoaded', { loadedSource, authGeneration: 2, editIndex: 0 })).toBe(
            false
        )
        expect(sourceInitializer(formFile, 'sourceLoaded', { loadedSource, authGeneration: 3, editIndex: 1 })).toBe(
            false
        )
        cleanup()
    })

    for (const file of [formFile, layoutFile]) {
        for (const outcome of ['success', 'failure'] as const) {
            test(`${file} ignores an old load ${outcome} before effect cleanup`, async () => {
                let generation = 1
                const apiClient = { getAuthGeneration: () => generation }
                const isCurrent = sourceCallback<() => boolean>(file, 'isCurrent', {
                    apiClient,
                    authGeneration: 1,
                    ownsEditor: () => true,
                })
                const pending = Promise.withResolvers<unknown[]>()
                const loadConfigs = mock(() => pending.promise)
                const setConfigs = mock()
                const setLoading = mock()
                const setSaving = mock()
                const setError = mock()
                const setConfigGeneration = mock()
                const setLoadedSource = mock()
                const showNotification = mock()
                const scope = {
                    isCurrent,
                    authGeneration: 1,
                    editIndex: null,
                    t,
                    loadConfigs,
                    setConfigs,
                    setLoading,
                    setSaving,
                    setError,
                    setConfigGeneration,
                    setLoadedSource,
                    showNotification,
                    setStoredForm: mock(),
                    setBaselineSignature: mock(),
                    configHelpers: {},
                    emptyForm: {},
                    getErrorMessage: (error: unknown) => (error instanceof Error ? error.message : ''),
                    config: { loadConfigs, buildEmptyForm: () => ({}), buildSignature: () => 'empty' },
                }
                const effect = sourceCallback<() => () => void>(file, 'useEffect', scope, file === formFile ? 0 : 1)
                const cleanup = effect()
                await flush()
                expect(loadConfigs).toHaveBeenCalledTimes(1)
                expect(setSaving).not.toHaveBeenCalled()
                for (const fn of [setConfigs, setLoading, setSaving, setError, setConfigGeneration, setLoadedSource]) {
                    fn.mockClear()
                }
                generation = 2
                if (outcome === 'success') {
                    pending.resolve([{ authIndex: 'old-source' }])
                } else {
                    pending.reject(new Error('old source failure'))
                }
                await flush()
                expect(setConfigs).not.toHaveBeenCalled()
                expect(setLoading).not.toHaveBeenCalled()
                expect(setSaving).not.toHaveBeenCalled()
                expect(setError).not.toHaveBeenCalled()
                expect(setConfigGeneration).not.toHaveBeenCalled()
                expect(setLoadedSource).not.toHaveBeenCalled()
                expect(showNotification).not.toHaveBeenCalled()
                cleanup()
            })
        }
    }

    test('generic load helpers reject stale fetches and cache mutations', async () => {
        let generation = 1
        const pending = Promise.withResolvers<unknown>()
        const fetchConfig = mock(() => pending.promise)
        const updateConfigValue = mock()
        const clearCache = mock()
        const isCurrent = () => generation === 1
        const helpers = sourceCallback<
            () => {
                fetchConfig: (key: string) => Promise<unknown>
                updateConfigValue: (key: string, value: unknown) => void
                clearCache: (key: string) => void
            }
        >(formFile, 'configHelpers', { isCurrent, t, fetchConfig, updateConfigValue, clearCache })()
        const work = helpers.fetchConfig('codex-api-key')
        generation = 2
        pending.resolve([{ authIndex: 'old-source' }])
        await expect(work).rejects.toThrow('common.connection_changed')
        expect(() => helpers.updateConfigValue('codex-api-key', [])).toThrow('common.connection_changed')
        expect(() => helpers.clearCache('codex-api-key')).toThrow('common.connection_changed')
        await expect(helpers.fetchConfig('codex-api-key')).rejects.toThrow('common.connection_changed')
        expect(fetchConfig).toHaveBeenCalledTimes(1)
        expect(updateConfigValue).not.toHaveBeenCalled()
        expect(clearCache).not.toHaveBeenCalled()
    })

    for (const index of [null, 0, 'invalid']) {
        test(`draft ${index} belongs to its connection generation`, () => {
            const key = (authGeneration: number) =>
                sourceCallback<() => string>(layoutFile, 'draftKey', {
                    authGeneration,
                    draftKeyPrefix: 'claude',
                    invalidIndexParam: index === 'invalid',
                    editIndex: typeof index === 'number' ? index : null,
                    params: { index: String(index) },
                })()
            expect(key(1)).not.toBe(key(2))
            expect(key(1)).toStartWith('claude:1:')
            expect(key(2)).toStartWith('claude:2:')
        })
    }

    for (const [name, setter] of [
        ['setConfigs', 'setStoredConfigs'],
        ['setSaving', 'setSavingOwner'],
        ['setForm', 'setDraftForm'],
        ['setTestModel', 'setDraftTestModel'],
        ['setTestStatus', 'setDraftTestStatus'],
        ['setTestMessage', 'setDraftTestMessage'],
        ['updateBaselineSignature', 'setDraftBaselineSignature'],
    ]) {
        test(`old layout ${name} cannot publish into or recreate a draft`, () => {
            let current = true
            const write = mock()
            const callback = sourceCallback<(value: unknown) => void>(layoutFile, name, {
                isCurrent: () => current,
                authGeneration: 1,
                draftKey: 'claude:1:0',
                [setter]: write,
            })
            callback('fixture')
            expect(write).toHaveBeenCalledTimes(1)
            write.mockClear()
            current = false
            callback('old result')
            expect(write).not.toHaveBeenCalled()
        })
    }

    for (const file of [formFile, layoutFile]) {
        test(`${file} prevents an old save from clearing another editor's saving state`, () => {
            type Owner = (() => boolean) | null
            let current = 1
            let owner: Owner = null
            const first = () => current === 1
            const second = () => current === 2
            const capture = (isCurrent: () => boolean) =>
                sourceCallback<(value: boolean) => void>(file, 'setSaving', {
                    isCurrent,
                    setSavingOwner: (action: (previous: Owner) => Owner) => {
                        owner = action(owner)
                    },
                })

            const oldSave = capture(first)
            oldSave(true)
            expect<Owner>(owner).toBe(first)
            current = 2
            const currentSave = capture(second)
            currentSave(true)
            oldSave(false)
            expect<Owner>(owner).toBe(second)
            currentSave(false)
            expect<Owner>(owner).toBeNull()
        })
    }

    for (const [name, setter, args] of [
        ['handleSetDraftKeyTestStatus', 'rawSetDraftKeyTestStatus', [0, 'success']],
        ['handleSetDraftKeyTestStatuses', 'rawSetDraftKeyTestStatuses', [['success']]],
        ['handleResetDraftKeyTestStatuses', 'rawResetDraftKeyTestStatuses', [1]],
    ] as const) {
        test(`old OpenAI ${name} cannot recreate its released draft`, () => {
            let current = true
            const write = mock()
            const callback = sourceCallback<(...values: unknown[]) => void>(
                'pages/AiProvidersOpenAIEditLayout.tsx',
                name,
                {
                    isCurrent: () => current,
                    draftKey: 'openai:1:0',
                    [setter]: write,
                }
            )
            callback(...args)
            expect(write).toHaveBeenCalledTimes(1)
            current = false
            callback(...args)
            expect(write).toHaveBeenCalledTimes(1)
        })
    }

    test('layout save passes the captured generation guard to its consumer', async () => {
        let current = true
        const onSave = mock(async (context: { isCurrent: () => boolean }) => {
            expect(context.isCurrent()).toBe(true)
        })
        const isEditorReady = sourceInitializer<boolean>(layoutFile, 'isEditorReady', {
            draftRequired: true,
            resolvedLoading: false,
            saving: false,
        })
        const scope = {
            canSave: sourceInitializer<boolean>(layoutFile, 'canSave', { isEditorReady, disableControls: false }),
            isCurrent: () => current,
            onSave,
            form: {},
            testModel: '',
            editIndex: 0,
            configs: [],
            setConfigs: mock(),
            setSaving: mock(),
            allowNextNavigation: mock(),
            updateBaselineSignature: mock(),
            handleBack: mock(),
        }
        const handle = sourceCallback<() => Promise<void>>(layoutFile, 'handleSave', scope)
        await handle()
        expect(onSave).toHaveBeenCalledTimes(1)
        const context = onSave.mock.calls[0]?.[0] as unknown as { isCurrent: () => boolean }
        expect(context.isCurrent()).toBe(true)
        current = false
        expect(context.isCurrent()).toBe(false)
        await handle()
        expect(onSave).toHaveBeenCalledTimes(1)
    })

    for (const provider of ['generic', 'claude', 'openai'] as const) {
        const providerRoute = provider === 'generic' ? 'codex' : provider
        for (const edit of [false, true]) {
            const operation = edit ? 'edit' : 'create'
            const route = `/credentials/${providerRoute}/${edit ? '0' : 'new'}`
            for (const leave of [false, true]) {
                for (const outcome of ['success', 'failure'] as const) {
                    test(`${provider} ${operation} ${outcome} after ${leave ? 'leaving' : 'staying'}`, async () => {
                        const router = createMemoryRouter([{ path: '*' }], { initialEntries: ['/usage', route] })
                        const { ownsEditor, unmount } = captureEditor(router, provider !== 'generic')
                        const isCurrent = sourceCallback<() => boolean>(
                            provider === 'generic' ? formFile : layoutFile,
                            'isCurrent',
                            { apiClient: { getAuthGeneration: () => 1 }, authGeneration: 1, ownsEditor }
                        )
                        const saved = [{ authIndex: 'server-readback' }]
                        const pending = Promise.withResolvers<typeof saved>()
                        const write = mock(() => pending.promise)
                        const reload = mock(async () => [])
                        const showNotification = mock()
                        const setConfigs = mock()
                        const setSaving = mock()
                        const setError = mock()
                        const updateConfigValue = mock()
                        const allowNextNavigation = mock()
                        const updateBaselineSignature = mock()
                        const handleBack = mock()
                        const form = {
                            apiKey: 'fixture-key',
                            authIndex: 'fixture-auth',
                            name: 'fixture-provider',
                            baseUrl: 'https://example.test',
                            modelEntries: [],
                            apiKeyEntries: [],
                            headers: [],
                            excludedText: '',
                            fingerprintProfile: '',
                        }
                        const configs = [{ ...form, requestScopedErrors: [] }]
                        const context = {
                            isCurrent,
                            form,
                            testModel: '',
                            editIndex: edit ? 0 : null,
                            configs,
                            setConfigs,
                            setSaving,
                            allowNextNavigation,
                            updateBaselineSignature,
                            handleBack,
                        }
                        const scope = {
                            ...context,
                            showNotification,
                            t,
                            updateConfigValue,
                            setError,
                            setBaselineSignature: updateBaselineSignature,
                            canSave: true,
                            getCredentialWeightValidationKey: () => undefined,
                            getCredentialRetryValidationKey: () => undefined,
                            getModelEntriesValidationKey: () => undefined,
                            getRequestScopedErrorsValidationKey: () => undefined,
                            normalizeClaudeFingerprintProfile: () => '',
                            nativeToolSearchAvailable: true,
                            findProviderConfigIndexByAuthIndex: () => 0,
                            buildHeaderObject: () => ({}),
                            entriesToModels: () => [],
                            parseTextList: () => [],
                            buildClaudeSignature: () => 'signature',
                            buildOpenAISignature: () => 'signature',
                            getErrorMessage: (error: unknown) => (error instanceof Error ? error.message : ''),
                            configHelpers: { updateConfigValue },
                            config: {
                                configKey: 'codex-api-key',
                                formToPayload: () => form,
                                buildSignature: () => 'signature',
                                createConfig: write,
                                updateConfig: write,
                                loadConfigs: reload,
                                i18n: { saveSuccessEdit: 'updated', saveSuccessAdd: 'created' },
                            },
                            providersApi: {
                                createClaudeConfig: write,
                                patchClaudeConfig: write,
                                getClaudeConfigs: reload,
                                createOpenAIProvider: write,
                                patchOpenAIProvider: write,
                                getOpenAIProviders: reload,
                            },
                        }
                        const file =
                            provider === 'generic'
                                ? formFile
                                : provider === 'claude'
                                  ? 'pages/AiProvidersClaudeEditLayout.tsx'
                                  : 'pages/AiProvidersOpenAIEditLayout.tsx'
                        const save = sourceCallback<(ctx?: typeof context) => Promise<void>>(
                            file,
                            provider === 'generic' ? 'handleSave' : 'onSave',
                            scope
                        )
                        try {
                            const work = save(context)
                            expect(write).toHaveBeenCalledTimes(1)
                            if (leave) {
                                await router.navigate(-1)
                                expect(isCurrent()).toBe(false)
                            }
                            if (outcome === 'success') {
                                pending.resolve(saved)
                            } else {
                                pending.reject(new Error('synthetic readback failed'))
                            }
                            await work
                            expect(reload).not.toHaveBeenCalled()
                            if (!leave && outcome === 'success') {
                                expect(setConfigs).toHaveBeenCalledWith(saved)
                                expect(updateConfigValue.mock.calls[0]?.[1]).toBe(saved)
                                expect(allowNextNavigation).toHaveBeenCalledTimes(1)
                                expect(updateBaselineSignature).toHaveBeenCalledWith('signature')
                                expect(handleBack).toHaveBeenCalledTimes(1)
                                expect(showNotification.mock.calls[0]?.[1]).toBe('success')
                            } else {
                                expect(setConfigs).not.toHaveBeenCalled()
                                expect(updateConfigValue).not.toHaveBeenCalled()
                                expect(allowNextNavigation).not.toHaveBeenCalled()
                                expect(updateBaselineSignature).not.toHaveBeenCalled()
                                expect(handleBack).not.toHaveBeenCalled()
                                if (leave) {
                                    expect(showNotification).not.toHaveBeenCalled()
                                } else {
                                    expect(showNotification.mock.calls).toEqual([
                                        [expect.stringContaining('synthetic readback failed'), 'error'],
                                    ])
                                }
                            }
                            expect(setSaving.mock.calls).toEqual(leave ? [[true]] : [[true], [false]])
                        } finally {
                            unmount()
                            router.dispose()
                        }
                    })
                }
            }
        }
    }
})

describe('credential quota and cooldown connection lifecycle', () => {
    for (const quotaProvider of ['codex', 'copilot'] as const) {
        for (const outcome of ['success', 'failure'] as const) {
            test(`${quotaProvider} quota refresh ignores an old ${outcome}`, async () => {
                let generation = 1
                const pending = Promise.withResolvers<void>()
                const onRefresh = mock(async () => {})
                const showNotification = mock()
                const refreshNow = mock((_key: string) => pending.promise)
                const refreshMany = mock((_keys: string[]) => pending.promise)
                const handle = sourceCallback<() => Promise<void>>(vendorFile, 'handleQuotaRefresh', {
                    apiClient: { getAuthGeneration: () => generation },
                    authGeneration: 1,
                    scheduler: { refreshNow, refreshMany },
                    quotaKey: 'fixture-quota',
                    quotaProvider,
                    onRefresh,
                    showNotification,
                    t,
                })
                const work = handle()
                generation = 2
                if (outcome === 'success') {
                    pending.resolve()
                } else {
                    pending.reject(new Error('old quota failure'))
                }
                await work
                await handle()
                expect(refreshNow.mock.calls).toEqual(quotaProvider === 'codex' ? [['fixture-quota']] : [])
                expect(refreshMany.mock.calls).toEqual(quotaProvider === 'copilot' ? [[['fixture-quota']]] : [])
                expect(onRefresh).not.toHaveBeenCalled()
                expect(showNotification).not.toHaveBeenCalled()
            })
        }
    }

    for (const phase of ['before confirmation', 'request', 'refresh'] as const) {
        test(`cooldown confirmation cannot cross sources during ${phase}`, async () => {
            let generation = 1
            const pending = Promise.withResolvers<void>()
            const refreshStarted = Promise.withResolvers<void>()
            const clearLocalCooldown = mock(async () => (phase === 'request' ? pending.promise : undefined))
            const onRefresh = mock(async () => {
                refreshStarted.resolve()
                return phase === 'refresh' ? pending.promise : undefined
            })
            const showNotification = mock()
            let confirm: (() => Promise<void>) | undefined
            const handle = sourceCallback<() => void>(vendorFile, 'handleClearCooldown', {
                apiClient: { getAuthGeneration: () => generation },
                authGeneration: 1,
                authIndex: 'fixture-auth',
                file: { name: 'fixture.json' },
                formatAuthFileDisplayName: (name: string) => name,
                showConfirmation: (options: { onConfirm: () => Promise<void> }) => {
                    confirm = options.onConfirm
                },
                authFilesApi: { clearLocalCooldown },
                onRefresh,
                showNotification,
                t,
            })
            handle()
            if (!confirm) {
                throw new Error('Missing confirmation callback')
            }
            if (phase === 'before confirmation') {
                generation = 2
            }
            const work = confirm()
            if (phase === 'refresh') {
                await refreshStarted.promise
            }
            generation = 2
            pending.resolve()
            await expect(work).rejects.toThrow('common.connection_changed')
            expect(clearLocalCooldown).toHaveBeenCalledTimes(phase === 'before confirmation' ? 0 : 1)
            expect(onRefresh).toHaveBeenCalledTimes(phase === 'refresh' ? 1 : 0)
            expect(showNotification).not.toHaveBeenCalled()
        })
    }
})

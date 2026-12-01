import { createOAuthAttempts } from '@/components/credentials/oauthAttempts'
import { apiClient } from '@/services/api/client'
import { oauthApi } from '@/services/api/oauth'
import { type PluginEntry, pluginsApi } from '@/services/api/plugins'
import { describe, expect, mock, spyOn, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { sourceCallback } from './sourceCallbacks'

const pluginEntry = (id: string, overrides: Partial<PluginEntry> = {}): PluginEntry => ({
    id,
    path: '',
    configured: true,
    registered: true,
    enabled: true,
    effective_enabled: true,
    supports_oauth: true,
    logo: '',
    config: {},
    config_fields: [],
    menus: [],
    metadata: null,
    ...overrides,
})

describe('plugin OAuth routing', () => {
    test('exact lists preserve portal order and names without applying built-in aliases', async () => {
        const get = spyOn(apiClient, 'get').mockResolvedValue({
            plugins_enabled: true,
            plugins_dir: 'plugins',
            oauth_plugin_selection: true,
            plugins: [
                {
                    ...pluginEntry('runtime-plugin', { oauth_provider: ' GIT ' }),
                    oauth_providers: [' Gemini-CLI ', ' ClaUde ', 'grok', 'claude', 'gemini_cli', '../invalid', null],
                    oauth_provider_entries: [
                        { identifier: 'claude', name: ' ' },
                        {
                            identifier: 'CLAUDE',
                            name: ' Claude &amp; <Portal> ',
                        },
                        {
                            identifier: 'claude',
                            name: 'Duplicate',
                            logo: ' /assets/claude.svg?size=32&theme=dark ',
                        },
                        {
                            identifier: 'gemini-cli',
                            name: 'Gemini Portal',
                            logo: false,
                        },
                        {
                            identifier: 'metadata-only',
                            name: 'Unavailable',
                        },
                        null,
                    ],
                },
                pluginEntry('details-only', {
                    oauth_provider_entries: [
                        {
                            identifier: 'anti-gravity',
                            name: 'Another Portal',
                        },
                        { identifier: 'GEMINI' },
                    ],
                }),
                pluginEntry('older-plugin', { oauth_provider: ' GEMINI ' }),
                pluginEntry('claude'),
                {
                    ...pluginEntry('empty-list', { oauth_provider: 'claude' }),
                    oauth_providers: [],
                },
                {
                    ...pluginEntry('no-oauth', {
                        supports_oauth: false,
                        oauth_provider: 'grok',
                    }),
                    oauth_providers: ['grok'],
                },
            ],
        })
        try {
            const result = await pluginsApi.list()
            expect(result.plugins.map(plugin => plugin.oauth_provider_entries)).toEqual([
                [
                    {
                        identifier: 'gemini-cli',
                        name: 'Gemini Portal',
                    },
                    {
                        identifier: 'claude',
                        name: 'Claude &amp; <Portal>',
                        logo: '/assets/claude.svg?size=32&theme=dark',
                    },
                    { identifier: 'grok' },
                ],
                [
                    {
                        identifier: 'anti-gravity',
                        name: 'Another Portal',
                    },
                    { identifier: 'gemini' },
                ],
                [{ identifier: 'gemini' }],
                [],
                [],
                [],
            ])
        } finally {
            get.mockRestore()
        }
    })

    test.each([undefined, false, 'true'])('only literal true enables multi-portal selection (%s)', async capability => {
        const get = spyOn(apiClient, 'get').mockResolvedValue({
            plugins_enabled: true,
            plugins_dir: 'plugins',
            oauth_plugin_selection: capability,
            plugins: [
                {
                    ...pluginEntry('legacy-runtime', { oauth_provider: 'GEMINI_CLI' }),
                    oauth_providers: ['claude', 'gemini-cli'],
                    oauth_provider_entries: [
                        {
                            identifier: 'claude',
                            name: 'Ignored variant',
                        },
                    ],
                },
                {
                    ...pluginEntry('claude'),
                    oauth_providers: ['claude', 'gemini-cli'],
                },
                {
                    ...pluginEntry('unknown'),
                    oauth_providers: ['claude'],
                },
            ],
        })
        try {
            const result = await pluginsApi.list()
            expect(result.plugins.map(plugin => plugin.oauth_provider_entries)).toEqual([
                [{ identifier: 'gemini-cli' }],
                [{ identifier: 'anthropic' }],
                [],
            ])
        } finally {
            get.mockRestore()
        }
    })

    test('preserves declared providers and limits legacy inference to built-in aliases', async () => {
        const get = spyOn(apiClient, 'get').mockResolvedValue({
            plugins_enabled: true,
            plugins_dir: 'plugins',
            plugins: [
                pluginEntry('binary-name', { oauth_provider: ' Custom-Provider ' }),
                pluginEntry('claude'),
                pluginEntry('claude', { oauth_provider: '' }),
                pluginEntry('different-binary', { oauth_provider: 'gemini-cli' }),
                pluginEntry('codex', { oauth_provider: '../../unexpected' }),
                pluginEntry('unknown-binary'),
                pluginEntry('without-oauth', {
                    supports_oauth: false,
                    oauth_provider: 'custom-provider',
                }),
            ],
        })
        try {
            const result = await pluginsApi.list()
            expect(result.plugins.map(plugin => plugin.oauth_provider)).toEqual([
                'custom-provider',
                'anthropic',
                undefined,
                'gemini-cli',
                undefined,
                undefined,
                undefined,
            ])
        } finally {
            get.mockRestore()
        }
    })

    test('carries provider identity, nonce and cancellation through plugin login requests', async () => {
        const get = spyOn(apiClient, 'get').mockResolvedValue({ status: 'wait' })
        const post = spyOn(apiClient, 'post').mockResolvedValue({ status: 'ok' })
        const remove = spyOn(apiClient, 'delete').mockResolvedValue({ status: 'ok', cancelled: true })
        const controller = new AbortController()
        const headers = { 'X-CPA-OAuth-Token': 'plugin-nonce' }
        try {
            await oauthApi.startAuth('custom-provider', {
                plugin: true,
                nonce: 'plugin-nonce',
                signal: controller.signal,
            })
            expect(get).toHaveBeenLastCalledWith('/custom-provider-auth-url', {
                params: { is_webui: true },
                headers,
                signal: controller.signal,
                mutationReadback: expect.any(Function),
            })
            await oauthApi.getAuthStatus('plugin-state', 'plugin-nonce', controller.signal)
            expect(get).toHaveBeenLastCalledWith('/get-auth-status', {
                params: { state: 'plugin-state' },
                headers,
                signal: controller.signal,
            })
            await oauthApi.submitCallback(
                'gemini-cli',
                'https://callback.invalid/?state=plugin-state',
                'plugin-nonce',
                controller.signal,
                true
            )
            expect(post).toHaveBeenLastCalledWith(
                '/oauth-callback',
                {
                    provider: 'gemini-cli',
                    redirect_url: 'https://callback.invalid/?state=plugin-state',
                },
                { headers, signal: controller.signal, mutationReadback: expect.any(Function) }
            )
            await oauthApi.cancelSession('plugin-state', 'plugin-nonce', controller.signal)
            expect(remove).toHaveBeenLastCalledWith('/oauth-session', {
                params: { state: 'plugin-state' },
                headers,
                signal: controller.signal,
                mutationReadback: expect.any(Function),
            })
            await oauthApi.submitCallback(
                'gemini-cli',
                'https://callback.invalid/?state=builtin-state',
                'plugin-nonce',
                controller.signal
            )
            expect(post).toHaveBeenLastCalledWith(
                '/oauth-callback',
                {
                    provider: 'gemini',
                    redirect_url: 'https://callback.invalid/?state=builtin-state',
                },
                { headers, signal: controller.signal, mutationReadback: expect.any(Function) }
            )
        } finally {
            get.mockRestore()
            post.mockRestore()
            remove.mockRestore()
        }
    })
})

const actionFile = 'components/credentials/OAuthLoginAction.tsx'
const pageFile = 'pages/PluginManagementPage.tsx'

function loginScope(provider: string, exact = false) {
    let generation = 3
    const getGeneration = () => generation
    const attempts = createOAuthAttempts({
        setTimeout: () => 0,
        clearTimeout: () => {},
        getGeneration,
    })
    return {
        provider,
        plugin: { id: 'runtime-plugin', authGeneration: generation, exact },
        apiClient: { getAuthGeneration: getGeneration },
        changeConnection: () => ++generation,
        mountedRef: { current: true },
        disableControls: false,
        scopedSession: { current: null as { generation: number; state: string; nonce: string } | null },
        attemptsRef: { current: attempts },
        nonceRef: { current: 'plugin-nonce' },
        oauthApi,
        oauthState: 'plugin-state',
        callbackUrl: ' https://callback.invalid/?state=plugin-state ',
        needsProjectId: false,
        projectId: '',
        generateNonce: () => 'plugin-nonce',
        safeExternalUrl: (url: string) => url,
        window: { open: mock() },
        setUrl: mock(),
        setUserCode: mock(),
        setOauthState: mock(),
        setStatus: mock(),
        setError: mock(),
        setPhase: mock(),
        setCallbackAccepted: mock(),
        setCallbackSubmitting: mock(),
        setCancelSubmitting: mock(),
        onSuccess: mock(),
        onCancel: mock(),
        startPolling: mock(),
        t: (key: string) => key,
    }
}

describe('plugin OAuth login consumers', () => {
    for (const provider of ['custom-provider', 'claude', 'gemini-cli', 'xai', 'devin']) {
        test(`manual callback retains ${provider} identity without built-in transformations`, async () => {
            const submit = spyOn(oauthApi, 'submitCallback').mockResolvedValue({ status: 'ok' })
            const scope = loginScope(provider, true)
            const attempt = scope.attemptsRef.current.begin(provider)
            const handle = sourceCallback<() => Promise<void>>(actionFile, 'submitCallback', scope)
            try {
                await handle()
                expect(submit).toHaveBeenCalledWith(
                    provider,
                    scope.callbackUrl.trim(),
                    'plugin-nonce',
                    attempt.signal,
                    true
                )
                expect(scope.setCallbackAccepted).toHaveBeenCalledWith(true)
                expect(scope.startPolling).toHaveBeenCalledWith('plugin-state', 'plugin-nonce', attempt)
                expect(scope.setCallbackSubmitting.mock.calls.map(call => call[0])).toEqual([true, false])
            } finally {
                submit.mockRestore()
                scope.attemptsRef.current.invalidateAll()
            }
        })
    }

    for (const outcome of ['cancelled', 'pending', 'failed']) {
        test(`session cancellation ${outcome} preserves ownership and polling`, async () => {
            const remove = spyOn(oauthApi, 'cancelSession')
            if (outcome === 'failed') {
                remove.mockRejectedValue(new Error('synthetic cancellation failure'))
            } else {
                remove.mockResolvedValue({ status: 'ok', cancelled: outcome === 'cancelled' })
            }
            const scope = loginScope('custom-provider')
            const previous = scope.attemptsRef.current.begin(scope.provider)
            const handle = sourceCallback<() => Promise<void>>(actionFile, 'handleCancel', scope)
            try {
                await handle()
                expect(previous.signal.aborted).toBe(true)
                expect(remove).toHaveBeenCalledTimes(1)
                const [state, nonce, signal] = remove.mock.calls[0]
                expect([state, nonce]).toEqual(['plugin-state', 'plugin-nonce'])
                if (outcome === 'cancelled') {
                    expect(signal?.aborted).toBe(true)
                    expect(scope.onCancel).toHaveBeenCalledTimes(1)
                    expect(scope.startPolling).not.toHaveBeenCalled()
                    expect(scope.nonceRef.current).toBe('')
                } else {
                    const current = scope.attemptsRef.current.get(scope.provider)
                    expect(current?.isCurrent()).toBe(true)
                    expect(scope.onCancel).not.toHaveBeenCalled()
                    expect(scope.startPolling).toHaveBeenCalledWith('plugin-state', 'plugin-nonce', current)
                    expect(scope.nonceRef.current).toBe('plugin-nonce')
                    if (outcome === 'failed') {
                        expect(scope.setError).toHaveBeenCalledWith('synthetic cancellation failure')
                    }
                }
            } finally {
                remove.mockRestore()
                scope.attemptsRef.current.invalidateAll()
            }
        })
    }

    test.each(['old connection', 'unmounted', 'disabled'])('plugin start sends no request when %s', async cause => {
        const start = spyOn(oauthApi, 'startAuth').mockResolvedValue({
            url: 'https://login.invalid',
            state: 'plugin-state',
        })
        const scope = loginScope('claude', true)
        try {
            if (cause === 'old connection') {
                scope.changeConnection()
                scope.changeConnection()
            } else if (cause === 'unmounted') {
                scope.mountedRef.current = false
            } else {
                scope.disableControls = true
            }
            await sourceCallback<() => Promise<void>>(actionFile, 'startAuth', scope)()
            expect(start).not.toHaveBeenCalled()
            expect(scope.setStatus).not.toHaveBeenCalled()
        } finally {
            start.mockRestore()
        }
    })

    test.each([false, true])('closing the selected portal keeps cleanup on its connection (%s)', async changed => {
        const start = spyOn(oauthApi, 'startAuth').mockResolvedValue({
            url: 'https://login.invalid',
            state: 'plugin-state',
        })
        const remove = spyOn(oauthApi, 'cancelSession').mockResolvedValue({ status: 'ok', cancelled: true })
        const scope = loginScope('claude', true)
        const cleanup = sourceCallback<() => () => void>(
            actionFile,
            'useLayoutEffect',
            {
                ...scope,
                useAuthStore: {
                    subscribe: () => () => {},
                },
            },
            'mountedRef.current = true'
        )()
        try {
            await sourceCallback<() => Promise<void>>(actionFile, 'startAuth', scope)()
            const attempt = scope.attemptsRef.current.get(scope.provider)!
            expect(start).toHaveBeenCalledWith('claude', {
                pluginId: 'runtime-plugin',
                nonce: 'plugin-nonce',
                signal: attempt.signal,
            })
            if (changed) {
                scope.changeConnection()
            }
            cleanup()
            expect(attempt.signal.aborted).toBe(true)
            expect(scope.scopedSession.current).toBeNull()
            if (changed) {
                expect(remove).not.toHaveBeenCalled()
            } else {
                expect(remove).toHaveBeenCalledTimes(1)
                expect(remove).toHaveBeenCalledWith('plugin-state', 'plugin-nonce')
            }
        } finally {
            scope.attemptsRef.current.invalidateAll()
            start.mockRestore()
            remove.mockRestore()
        }
    })

    test('cancelling while the selected plugin URL is loading aborts delivery before closing', async () => {
        let deliver!: (response: { url: string; state: string }) => void
        const start = spyOn(oauthApi, 'startAuth').mockImplementation(
            () =>
                new Promise(resolve => {
                    deliver = resolve
                })
        )
        const remove = spyOn(oauthApi, 'cancelSession').mockResolvedValue({ status: 'ok', cancelled: true })
        const scope = { ...loginScope('custom-provider', true), oauthState: '' }
        const startAuth = sourceCallback<() => Promise<void>>(actionFile, 'startAuth', scope)
        const cancel = sourceCallback<() => Promise<void>>(actionFile, 'handleCancel', scope)
        try {
            const request = startAuth()
            const signal = start.mock.calls[0][1]?.signal
            await cancel()
            expect(signal?.aborted).toBe(true)
            expect(scope.onCancel).toHaveBeenCalledTimes(1)
            expect(remove).not.toHaveBeenCalled()
            deliver({ url: 'https://login.invalid', state: 'plugin-state' })
            await request
            expect(scope.window.open).not.toHaveBeenCalled()
            expect(scope.setUrl).not.toHaveBeenCalled()
            expect(scope.startPolling).not.toHaveBeenCalled()
            const source = readFileSync(
                new URL('../src/components/credentials/OAuthLoginAction.tsx', import.meta.url),
                'utf8'
            )
            expect(source.slice(source.indexOf('// idle or starting'))).toContain('onClick={() => void handleCancel()}')
        } finally {
            start.mockRestore()
            remove.mockRestore()
            scope.attemptsRef.current.invalidateAll()
        }
    })
})

describe('plugin login selection ownership', () => {
    const plugin = pluginEntry('binary-name', { oauth_provider_entries: [{ identifier: 'custom-provider' }] })

    for (const staleCause of ['new request', 'new connection', 'unmount']) {
        for (const failure of [false, true]) {
            test(`ignores ${failure ? 'failed' : 'successful'} stale list after ${staleCause}`, async () => {
                let generation = 3
                const requestSequence = { current: 0 }
                const mountedRef = { current: true }
                const apiClient = { getAuthGeneration: () => generation }
                const isCurrentConnection = sourceCallback<() => boolean>(pageFile, 'isCurrentConnection', {
                    authGeneration: 3,
                    mountedRef,
                    apiClient,
                })
                let resolve!: (value: Awaited<ReturnType<typeof pluginsApi.list>>) => void
                let reject!: (error: Error) => void
                const pending = new Promise<Awaited<ReturnType<typeof pluginsApi.list>>>((done, fail) => {
                    resolve = done
                    reject = fail
                })
                const list = mock(() => pending)
                const setData = mock()
                const setStatus = mock()
                const setError = mock()
                const setRefreshing = mock()
                const fetchPlugins = sourceCallback<(options?: { silent?: boolean }) => Promise<void>>(
                    pageFile,
                    'fetchPlugins',
                    {
                        requestSequence,
                        authGeneration: 3,
                        isCurrentConnection,
                        apiClient,
                        pluginsApi: { list },
                        setData,
                        setStatus,
                        setError,
                        setRefreshing,
                        t: (key: string) => key,
                    }
                )
                const request = fetchPlugins({ silent: true })
                if (staleCause === 'new connection') {
                    ++generation
                } else if (staleCause === 'unmount') {
                    const clearTimeout = mock()
                    const schedule = sourceCallback<() => () => void>(
                        pageFile,
                        'useEffect',
                        {
                            operationBusy: false,
                            window: { setTimeout: () => 1, clearTimeout },
                        },
                        'readPlugins()'
                    )
                    const mount = sourceCallback<() => () => void>(
                        pageFile,
                        'useEffect',
                        {
                            mountedRef,
                        },
                        'mountedRef.current = true'
                    )
                    const unmount = mount()
                    const cancelScheduledRead = schedule()
                    unmount()
                    cancelScheduledRead()
                    expect(mountedRef.current).toBe(false)
                    expect(clearTimeout).toHaveBeenCalledWith(1)
                } else {
                    ++requestSequence.current
                }
                if (failure) {
                    reject(new Error('old request failed'))
                } else {
                    resolve({ plugins_enabled: true, plugins_dir: 'plugins', plugins: [plugin] })
                }
                await request
                expect(setData).not.toHaveBeenCalled()
                expect(setStatus).not.toHaveBeenCalled()
                expect(setError.mock.calls.map(call => call[0])).toEqual([null])
                expect(setRefreshing.mock.calls.map(call => call[0])).toEqual([true])
            })
        }
    }

    test('current list publishes the provider metadata and authentication generation', async () => {
        const data = {
            plugins_enabled: true,
            plugins_dir: 'plugins',
            oauth_plugin_selection: true,
            plugins: [plugin],
        }
        const setData = mock()
        const setStatus = mock()
        const setRefreshing = mock()
        const fetchPlugins = sourceCallback<(options?: { silent?: boolean }) => Promise<void>>(
            pageFile,
            'fetchPlugins',
            {
                requestSequence: { current: 0 },
                authGeneration: 3,
                isCurrentConnection: () => true,
                apiClient: { getAuthGeneration: () => 3 },
                pluginsApi: { list: async () => data },
                setData,
                setStatus,
                setError: mock(),
                setRefreshing,
                t: (key: string) => key,
            }
        )
        await fetchPlugins({ silent: true })
        expect(setData).toHaveBeenCalledWith({ ...data, authGeneration: 3 })
        expect(setStatus).toHaveBeenCalledWith('ready')
        expect(setRefreshing.mock.calls.map(call => call[0])).toEqual([true, false])
    })
})

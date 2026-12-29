import { CPA_API_KEY_PLACEHOLDER, serializeClaudeCodeClientConfig } from '@/utils/claudeCodeConfig'
import { computeApiUrl, normalizeApiBase, normalizeManagementBase } from '@/utils/connection'
import { DEFAULT_API_PORT } from '@/utils/constants'
import { describe, expect, mock, test } from 'bun:test'
import { sourceCallback, sourceInitializer } from './sourceCallbacks'

const panel = 'https://panel.invalid:9443'
const prefix = '/org/%E6%B5%8B%E8%AF%95/edge'
const guide = 'pages/DashboardPageClientGuide.tsx'

describe('reverse proxy connections', () => {
    test.each(['/', '/management.html', '/index.html', '', '/management.html/'])(
        'keeps the entire mount prefix for %s and excludes the document query and route',
        suffix => {
            const location = new URL(`${panel}${prefix}${suffix}?build=1#/login?from=logs`)
            const detect = sourceInitializer<() => string>('utils/connection.ts', 'detectApiBaseFromLocation', {
                window: { location },
                normalizeManagementBase,
                normalizeApiBase,
                DEFAULT_API_PORT,
            })
            expect(detect()).toBe(panel + prefix)
            expect(computeApiUrl(detect())).toBe(`${panel}${prefix}/v0/management`)
        }
    )

    test.each([
        ['https://panel.invalid/management.html#/login', 'https://panel.invalid'],
        ['http://[::1]:8317/admin//', 'http://[::1]:8317/admin'],
        ['server.invalid:8317/sub/v0/management///', 'http://server.invalid:8317/sub'],
        [' https://other.invalid/svc/management.html?build=21#/ ', 'https://other.invalid/svc'],
        ['https://proxy.invalid/teamv0/management', 'https://proxy.invalid/teamv0/management'],
        ['https://user:pass@proxy.invalid/team', ''],
        ['ftp://proxy.invalid/team', ''],
        ['https:/proxy.invalid/team', ''],
        ['enc::v3::masked', ''],
        ['/local', ''],
        ['', ''],
    ])('validates and normalizes %s', (input, expected) => expect(normalizeManagementBase(input)).toBe(expected))

    test('an invalid manual address never silently sends the management key to the detected host', async () => {
        const login = mock()
        const setError = mock()
        const submit = sourceCallback<(event: { preventDefault: () => void }) => Promise<void>>(
            'pages/LoginPage.tsx',
            'handleSubmit',
            {
                submitting: { current: false },
                rateLimitRemaining: 0,
                managementKey: 'synthetic',
                apiBase: '',
                detectedBase: panel,
                setError,
                t: (key: string) => key,
                login,
            }
        )
        await submit({ preventDefault: () => {} })
        expect(setError).toHaveBeenCalledWith('daily_tools.invalid_address')
        expect(login).not.toHaveBeenCalled()
    })

    test('manual entry takes priority over a remembered address and over panel detection', () => {
        const address = (customBase: string | null, storedBase: string) =>
            sourceInitializer<string>('pages/LoginPage.tsx', 'address', { customBase, storedBase, detectedBase: panel })
        expect(address('https://new.invalid/subpath', 'https://old.invalid')).toBe('https://new.invalid/subpath')
        expect(address('', 'https://old.invalid')).toBe('')
        expect(address(null, 'https://old.invalid')).toBe('https://old.invalid')
        expect(address(null, '')).toBe(panel)
        const select = (customEnabled: boolean | null) => {
            const scope = { customEnabled, storedBase: 'https://old.invalid', detectedBase: panel }
            const showCustomBase = sourceInitializer<boolean>('pages/LoginPage.tsx', 'showCustomBase', scope)
            return sourceInitializer('pages/LoginPage.tsx', 'apiBase', {
                ...scope,
                showCustomBase,
                address: address('https://new.invalid/subpath', scope.storedBase),
                normalizeManagementBase,
            })
        }
        expect(select(null)).toBe('https://new.invalid/subpath')
        expect(select(false)).toBe(panel)
        expect(select(true)).toBe('https://new.invalid/subpath')
    })

    test('panel polling uses the deployed document, not a manual API host, and drops the query and hash', async () => {
        const fetch = mock(async (_url: string, _options: RequestInit) => ({
            ok: true,
            headers: new Headers({ etag: 'A' }),
        }))
        const href = `${panel}${prefix}/management.html?token=synthetic#/credentials`
        const baseline: { current: string | null } = { current: null }
        const cleanup = sourceCallback<() => () => void>(
            'components/layout/MainLayout.tsx',
            'useEffect',
            {
                __APP_VERSION__: 'dev',
                apiBase: 'https://remote.invalid',
                globalThis: { location: { href } },
                versionNotifiedRef: { current: false },
                versionBaselineRef: baseline,
                fetch,
                setInterval: () => 1,
                clearInterval: () => {},
            },
            'const checkVersion = async'
        )()
        await Promise.resolve()
        await Promise.resolve()
        expect(fetch.mock.calls[0][0]).toBe(`${panel}${prefix}/management.html`)
        expect(baseline.current).toBe('A')
        cleanup()
        expect(fetch.mock.calls[0][1].signal?.aborted).toBe(true)
    })
})

const example = sourceCallback<
    (
        address: string,
        protocol: string,
        model: string
    ) => {
        base: string
        endpoint: string
        config: string
    } | null
>(guide, 'clientExample', { normalizeManagementBase, CPA_API_KEY_PLACEHOLDER, serializeClaudeCodeClientConfig })

describe('client configuration examples', () => {
    const base = 'https://client.invalid/gateway'
    test.each([
        ['openai', '/v1', '/v1/chat/completions'],
        ['openai-response', '/v1', '/v1/responses'],
        ['claude', '', '/v1/messages'],
        ['gemini', '', '/v1beta/models/demo:generateContent'],
    ])('%s uses the client-visible proxy and a key placeholder', (protocol, suffix, endpoint) => {
        const value = example(`${base}/management.html?key=synthetic-secret#/usage`, protocol, 'demo')!
        expect(value.base).toBe(base + suffix)
        expect(value.endpoint).toBe(base + endpoint)
        expect(value.config).toContain(CPA_API_KEY_PLACEHOLDER)
        expect(value.config).not.toContain('synthetic-secret')
        const config = JSON.parse(value.config)
        expect(config.model).toBe('demo')
        expect(config.base_url ?? config.env.ANTHROPIC_BASE_URL).toBe(value.base)
    })
    test.each(['http://0.0.0.0:8317', 'http://[::]:8317', 'https://user:secret@client.invalid', ''])(
        'rejects %s',
        address => {
            expect(example(address, 'openai-response', 'demo')).toBeNull()
        }
    )
    test('keeps placeholders if a client model was not selected and quotes model names as data', () => {
        expect(example(base, 'openai', '')?.config).toContain('<MODEL_ID>')
        const value = example(base, 'gemini', 'models/a?b#c')!
        expect(value.endpoint).toBe(`${base}/v1beta/models/a%3Fb%23c:generateContent`)
        expect(JSON.parse(example(base, 'openai', 'a"b')!.config).model).toBe('a"b')
    })
    test('copy failures remain visible and a late copy cannot notify a different connection', async () => {
        let generation = 4
        const showNotification = mock()
        const copy = sourceInitializer<(value: string) => Promise<void>>(guide, 'copy', {
            apiClient: { getAuthGeneration: () => generation },
            copyToClipboard: async () => false,
            showNotification,
            t: (key: string) => key,
        })
        await copy(base)
        expect(showNotification).toHaveBeenCalledWith('notification.copy_failed', 'error')
        const pending = copy(base)
        ++generation
        await pending
        expect(showNotification).toHaveBeenCalledTimes(1)
    })
})

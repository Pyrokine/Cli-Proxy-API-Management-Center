import { filterAuthFiles } from '@/components/credentials/authFileListLogic'
import { fileNeedsRecoverySignIn } from '@/features/authFiles/constants'
import { normalizeAuthFilesResponse } from '@/services/api/authFiles'
import { apiClient } from '@/services/api/client'
import { isSiwcCallbackForState } from '@/services/api/oauth'
import type { AuthFileItem } from '@/types/authFile'
import { expect, mock, test } from 'bun:test'
import { sourceCallback, sourceInitializer } from './sourceCallbacks'

const actionFile = 'components/credentials/OAuthLoginAction.tsx'
const t = (key: string) => key

test('recovery prompts require a strict backend verdict and preserve authoritative row identity', () => {
    const { files } = normalizeAuthFilesResponse({
        files: [
            {
                name: 'same.json',
                auth_index: 'first',
                requires_sign_in: true,
                renewal_state: 'expired_sign_in_required',
                oauth_provider: 'kimi-ai',
            },
            { name: 'same.json', auth_index: 'second', requires_sign_in: false, renewal_state: 'loaded' },
            { name: 'healthy.json', requires_sign_in: false, renewal_state: 'awaiting_first_renewal' },
            { name: 'string.json', requires_sign_in: 'true', next_action: true },
            { name: 'renewal.json', renewal_state: 'sign_in_required' },
            { name: 'action.json', next_action: 'sign_in', disabled: true },
            { name: 'authoritative.json', source: 'memory', requires_sign_in: true },
            { name: 'authoritative.json', source: 'file', requires_sign_in: false },
        ],
    })
    expect(files.map(file => [file.name, file.authIndex, fileNeedsRecoverySignIn(file)])).toEqual([
        ['same.json', 'first', true],
        ['same.json', 'second', false],
        ['healthy.json', undefined, false],
        ['string.json', undefined, false],
        ['renewal.json', undefined, false],
        ['action.json', undefined, true],
        ['authoritative.json', undefined, false],
    ])
    expect(files[0]?.oauthProvider).toBe('kimi-ai')
    expect(files[3]?.requiresSignIn).toBeUndefined()
    const filter = (statusFilter: string) =>
        filterAuthFiles(files, {
            searchQuery: '',
            statusFilter,
            typeFilter: 'all',
            quotaStatusMap: {},
            vendorId: 'codex',
            vendorLabel: 'Codex',
            t,
        }).map(file => file.authIndex ?? file.name)
    expect(filter('problem')).toEqual(['first', 'action.json'])
    expect(filter('disabled-problem')).toEqual(['action.json'])
})

test('card recovery wording leaves the technical error intact and uses the backend OAuth provider', () => {
    const file: AuthFileItem = {
        name: 'fixture.json',
        oauthProvider: 'kimi-ai',
        renewalState: 'expired_sign_in_required',
    }
    expect(
        sourceInitializer('components/credentials/VendorSection.tsx', 'reloginProvider', { file, rawProvider: 'kimi' })
    ).toBe('kimi-ai')
    const state = sourceInitializer<{ warning: string; message: string }>(
        'components/credentials/VendorSection.tsx',
        'runtimeState',
        {
            file,
            runtimeStatus: 'error',
            requiresSignIn: true,
            t,
            providerError: { message: 'synthetic terminal renewal rejection' },
            runtimeObservedAt: undefined,
            dateLikeToISOString: () => undefined,
        }
    )
    expect(state.warning).toBe('auth_login.expired_sign_in_required')
    expect(state.message).toBe('synthetic terminal renewal rejection')
})

test('every targeted callback is bound to this attempt state after provider conversion', async () => {
    for (const [provider, input, valid] of [
        ['codex', 'http://localhost/callback?code=fixture&state=other', false],
        ['codex', 'http://localhost/callback?code=fixture&state=current&state=current', false],
        ['codex', 'http://localhost/callback?code=fixture&state=current', true],
    ] as const) {
        const submit = mock(async () => ({}))
        const setError = mock()
        const attempt = { isCurrent: () => true, signal: new AbortController().signal, isPolling: () => true }
        const callback = sourceCallback<(session: unknown) => Promise<void>>(actionFile, 'submitCallback', {
            attemptsRef: { current: { get: () => attempt } },
            provider,
            callbackUrl: input,
            plugin: undefined,
            oauthState: 'current',
            nonceRef: { current: 'synthetic-nonce' },
            resolveCallbackUrl: (_provider: string, value: string) => value,
            isSiwcCallbackForState,
            validateDevinCallback: () => undefined,
            t,
            oauthApi: { submitCallback: submit },
            setError,
            setCallbackSubmitting: mock(),
            setCallbackAccepted: mock(),
        })
        await callback({ target: { name: 'fixture.json', authIndex: 'fixture-index' } })
        expect(submit).toHaveBeenCalledTimes(valid ? 1 : 0)
        if (!valid) {
            expect(setError).toHaveBeenCalledWith('auth_login.oauth_callback_invalid')
        }
    }
})

test('targeted OAuth accepts success only after the backend publication phase', async () => {
    for (const phase of ['saving', 'publishing_auth', 'success'] as const) {
        let request!: () => Promise<unknown>
        const poll = sourceCallback<(state: string, nonce: string, attempt: unknown, session: unknown) => void>(
            actionFile,
            'startPolling',
            {
                oauthApi: {
                    getAuthStatus: async () => ({
                        status: 'ok',
                        phase,
                        saved: true,
                        adopted: true,
                        credential: {
                            auth_id: 'fixture-auth',
                            auth_index: 'fixture-index',
                            name: 'fixture.json',
                            generation: 2,
                        },
                    }),
                },
                verifyCredentialTarget: async () => true,
                t,
                POLL_INTERVAL: 3000,
            }
        )
        poll(
            'state',
            'nonce',
            {
                isCurrent: () => true,
                poll: (value: typeof request) => {
                    request = value
                },
            },
            { target: { name: 'fixture.json', authIndex: 'fixture-index' } }
        )
        if (phase === 'success') {
            await expect(request()).resolves.toMatchObject({ status: 'ok', phase: 'success' })
        } else {
            await expect(request()).rejects.toThrow('credentials.oauth_error')
        }
    }
})

test('late start responses cancel only on their original connection', async () => {
    for (const changedConnection of [false, true]) {
        apiClient.setConfig({ apiBase: 'https://first.fixture.invalid', sessionToken: '' })
        let deliver!: (value: unknown) => void
        let current = true
        const pending = new Promise(resolve => {
            deliver = resolve
        })
        const cancel = mock(async () => ({ cancelled: true }))
        const setters = Object.fromEntries(
            [
                'setCallbackAccepted',
                'setPhase',
                'setCancelSubmitting',
                'setOauthState',
                'setUserCode',
                'setStatus',
                'setError',
                'setLoginProxy',
                'setInheritProxy',
                'setUrl',
                'setSessionDetails',
            ].map(key => [key, mock()])
        )
        const start = sourceCallback<(options?: unknown) => Promise<void>>(actionFile, 'startAuth', {
            apiClient,
            plugin: undefined,
            provider: 'codex',
            disableControls: false,
            t,
            attemptsRef: {
                current: { begin: () => ({ isCurrent: () => current, signal: new AbortController().signal }) },
            },
            generateNonce: () => 'synthetic-nonce',
            nonceRef: { current: '' },
            needsProjectId: false,
            oauthApi: { startAuth: () => pending, cancelSession: cancel },
            showNotification: mock(),
            ...setters,
        })
        try {
            const request = start()
            current = false
            if (changedConnection) {
                apiClient.setConfig({ apiBase: 'https://second.fixture.invalid', sessionToken: '' })
            }
            deliver({ state: 'old-state', url: 'https://example.invalid' })
            await request
            expect(cancel).toHaveBeenCalledTimes(changedConnection ? 0 : 1)
            if (!changedConnection) {
                expect(cancel).toHaveBeenCalledWith('old-state', 'synthetic-nonce')
            }
            expect(setters.setUrl).not.toHaveBeenCalled()
        } finally {
            apiClient.setConfig({ apiBase: '', sessionToken: '' })
        }
    }
})

test('targeted OAuth rejects an absent publication receipt and reports the existing error path', async () => {
    let request!: () => Promise<unknown>
    let consume!: (result: unknown) => boolean
    const onSuccess = mock()
    const onFailure = mock()
    const setError = mock()
    const poll = sourceCallback<(state: string, nonce: string, attempt: unknown, session: unknown) => void>(
        actionFile,
        'startPolling',
        {
            oauthApi: { getAuthStatus: async () => ({ status: 'ok', phase: 'success' }) },
            verifyCredentialTarget: async () => true,
            onSuccess,
            onFailure,
            setError,
            setPhase: mock(),
            setStatus: mock(),
            shouldFinalizeOAuthAttempt: () => false,
            t,
            POLL_INTERVAL: 3000,
        }
    )
    poll(
        'state',
        'nonce',
        {
            isCurrent: () => true,
            poll: (read: typeof request, result: typeof consume) => {
                request = read
                consume = result
            },
        },
        { target: { name: 'fixture.json', authIndex: 'fixture-index' } }
    )
    await expect(request()).rejects.toThrow('credentials.oauth_error')
    expect(onSuccess).not.toHaveBeenCalled()
    expect(consume({ status: 'error', phase: 'error', error: 'synthetic persistence failed' })).toBe(false)
    expect(setError).toHaveBeenCalledWith('synthetic persistence failed')
    expect(onFailure).toHaveBeenCalledTimes(1)
    expect(onSuccess).not.toHaveBeenCalled()
})

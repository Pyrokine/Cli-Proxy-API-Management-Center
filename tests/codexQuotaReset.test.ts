import { CredentialCard } from '@/components/credentials/CredentialCard'
import { Select } from '@/components/ui/Select'
import i18n from '@/i18n'
import { authFilesApi } from '@/services/api/authFiles'
import { apiClient } from '@/services/api/client'
import { quotaApi } from '@/services/api/quota'
import { useAuthFileRefreshStore } from '@/stores/useAuthFileRefreshStore'
import { authFileStatusRequestKey, useAuthFileStatusStore } from '@/stores/useAuthFileStatusStore'
import { useNotificationStore } from '@/stores/useNotificationStore'
import { areQuotaSubjectsCurrent, captureQuotaRequestClaim, useQuotaStore } from '@/stores/useQuotaStore'
import type { CodexResetCreditCountState, QuotaFreshness } from '@/types'
import {
    parseCodexResetCreditProbe,
    runCodexResetCreditAction,
    selectableCodexResetCredits,
} from '@/utils/quota/codexResetCredits'
import { quotaCredentialKey } from '@/utils/quota/credentialKey'
import { AxiosError, type AxiosInstance, type InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test'
import React, { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { sourceCallback, sourceInitializer } from './sourceCallbacks'

const key = quotaCredentialKey('codex', 'fixture.json', 'fixture-index')
const originalQuota = useQuotaStore.getState()
const originalRefresh = useAuthFileRefreshStore.getState()
const originalStatus = useAuthFileStatusStore.getState()
const originalConfirmation = useNotificationStore.getState().confirmation
const known = (value: number): CodexResetCreditCountState => ({ state: 'known', value, evidence: [] })
const t = i18n.getFixedT('en')
const availabilityMessage = sourceCallback<(availability: string, translate: typeof t) => string | null>(
    'components/credentials/VendorSection.tsx',
    'codexResetCreditAvailabilityMessage',
    {}
)
const probeResponse = (
    count: number | null = 2,
    data: Record<string, unknown> = {},
    availability = count === 0 ? 'none' : 'available'
) => ({
    purpose: 'codex_reset_credit',
    auth_index: 'fixture-index',
    generation: 1,
    checked_at: new Date().toISOString(),
    availability,
    data: {
        rate_limit_reset_credits: {
            ...(count === null ? {} : { available_count: count }),
            applicable_available_count: 0,
        },
        ...data,
    },
})
let currentProbe: unknown
let readProbe: () => Promise<unknown>
let submitReset: () => Promise<unknown>
let submitCleanup: () => Promise<unknown>
const installTransport = () =>
    spyOn(apiClient, 'post').mockImplementation(async <T>(url: string): Promise<T> => {
        if (url === '/quota/fetch') {
            return (await readProbe()) as T
        }
        if (url === '/routing/cooldown/reset') {
            return (await submitCleanup()) as T
        }
        if (url === '/reset-quota') {
            return (await submitReset()) as T
        }
        throw new Error(`Unexpected request: ${url}`)
    })
let post: ReturnType<typeof installTransport>
const reads = () => post.mock.calls.filter(([path]) => path === '/quota/fetch')
const consumes = () => post.mock.calls.filter(([path]) => path === '/reset-quota')

beforeEach(() => {
    currentProbe = probeResponse()
    readProbe = async () => currentProbe
    submitReset = async () => ({ status: 'ok', auth_index: 'fixture-index' })
    submitCleanup = async () => ({ status: 'ok', auth_index: 'fixture-index' })
    post = installTransport()
})
afterEach(() => {
    useNotificationStore.setState({ confirmation: originalConfirmation })
    useQuotaStore.setState(originalQuota, true)
    useAuthFileRefreshStore.setState(originalRefresh, true)
    useAuthFileStatusStore.setState(originalStatus, true)
    post.mockRestore()
})

const prepare = (
    count: CodexResetCreditCountState | undefined = known(3),
    freshness: QuotaFreshness = 'fresh',
    applicableCount: CodexResetCreditCountState = known(0)
) => {
    useAuthFileRefreshStore.setState({ request: null })
    useAuthFileStatusStore.setState({ requests: new Map() })
    useQuotaStore.setState({
        cacheGeneration: 0,
        subjectVersions: {},
        codexQuota: {
            [key]: {
                status: 'success',
                windows: [],
                rateLimitResetCreditsAvailableCount: count,
                rateLimitResetCreditsApplicableAvailableCount: applicableCount,
            },
        },
        quotaMetadata: {
            [key]: {
                fileName: 'fixture.json',
                type: 'codex',
                backendGeneration: 1,
                backendStateRevision: 1,
                status: 'success',
                freshness,
                successfulEmpty: false,
                observedAt: new Date(Date.now() - 86_400_000).toISOString(),
            },
        },
    })
    const showNotification = mock()
    const refreshNow = mock(async () => {})
    const onRefresh = mock(async () => {})
    const controller = { current: null as AbortController | null }
    const disabled = { current: false }
    const setProbe = mock()
    const setCleanup = mock()
    const scope = {
        apiClient,
        serverFeatures: {},
        quotaApi,
        authFilesApi,
        useQuotaStore,
        useAuthFileRefreshStore,
        useAuthFileStatusStore,
        authFileStatusRequestKey,
        captureQuotaRequestClaim,
        areQuotaSubjectsCurrent,
        useNotificationStore,
        // noinspection JSUnusedGlobalSymbols
        parseCodexResetCreditProbe: parseCodexResetCreditProbe,
        codexResetCreditAvailabilityMessage: availabilityMessage,
        // noinspection JSUnusedGlobalSymbols
        runCodexResetCreditAction: runCodexResetCreditAction,
        authGeneration: apiClient.getAuthGeneration(),
        authIndex: 'fixture-index',
        quotaKey: key,
        isCodexProvider: true,
        isPluginQuota: false,
        file: { name: 'fixture.json', disabled: false },
        quotaResetting: false,
        setQuotaResetGeneration: mock(),
        codexResetController: controller,
        resetControlsDisabledRef: disabled,
        pluginQuotaIdentity: 'fixture-identity',
        pluginQuotaIdentityRef: { current: 'fixture-identity' },
        setCodexResetProbe: setProbe,
        setCodexCleanupIdentity: setCleanup,
        formatAuthFileDisplayName: (name: string) => name,
        showNotification,
        showConfirmation: useNotificationStore.getState().showConfirmation,
        scheduler: { refreshNow },
        onRefresh,
        t,
    }
    const handle = sourceCallback<(cleanupOnly?: boolean) => Promise<void>>(
        'components/credentials/VendorSection.tsx',
        'handleResetQuota',
        scope
    )
    return { handle, showNotification, refreshNow, onRefresh, controller, disabled, setProbe, setCleanup, scope }
}

function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>(done => {
        resolve = done
    })
    return { promise, resolve }
}

const confirmation = () => {
    expect(useNotificationStore.getState().confirmation.isOpen).toBe(true)
    return useNotificationStore.getState().confirmation.options!
}

describe('explicit Codex quota reset', () => {
    test('sends one exact identity and rejects a mismatched result without retrying', async () => {
        await expect(quotaApi.reset(' fixture-index ')).resolves.toBeUndefined()
        expect(consumes()[0]).toEqual([
            '/reset-quota',
            { auth_index: 'fixture-index' },
            { signal: undefined, mutationReadback: expect.any(Function) },
        ])
        submitReset = async () => ({ status: 'ok', auth_index: 'other-index' })
        await expect(quotaApi.reset('fixture-index')).rejects.toThrow(i18n.t('auth_files.quota_reset_invalid_response'))
        expect(consumes()).toHaveLength(2)
    })

    test('rejects an empty identity before making a request', async () => {
        await expect(quotaApi.reset(' ')).rejects.toThrow(i18n.t('auth_files.quota_reset_manual_missing_auth_index'))
        expect(post).not.toHaveBeenCalled()
    })

    test('queries current reset credits before offering a cached-credit confirmation', async () => {
        const fixture = prepare(known(1))
        await fixture.handle()
        confirmation()
        expect(reads()).toHaveLength(1)
        expect(reads()[0]?.[1]).toEqual({
            auth_index: 'fixture-index',
            provider: 'codex',
            purpose: 'codex_reset_credit',
        })
        expect(consumes()).toHaveLength(0)
        expect(fixture.setProbe.mock.calls[0]?.[0].probe.availableCount).toMatchObject({ state: 'known', value: 2 })
        expect(useQuotaStore.getState().codexQuota[key]?.rateLimitResetCreditsAvailableCount).toEqual(known(1))
    })

    for (const count of [
        known(0),
        { state: 'missing', sources: [] },
        { state: 'invalid', sources: [] },
        { state: 'conflict', evidence: [] },
    ] satisfies CodexResetCreditCountState[]) {
        test(`checks the provider rather than permanently rejecting a cached ${count.state} count`, async () => {
            const fixture = prepare(count)
            await fixture.handle()
            confirmation()
            expect(reads()).toHaveLength(1)
            expect(consumes()).toHaveLength(0)
        })
    }

    for (const freshness of ['fresh', 'stale', 'partial', 'outdated'] as const) {
        test(`uses a new check instead of yesterday's ${freshness} snapshot`, async () => {
            const fixture = prepare(known(1), freshness)
            await fixture.handle()
            confirmation()
            expect(reads()).toHaveLength(1)
            expect(consumes()).toHaveLength(0)
            expect(useQuotaStore.getState().quotaMetadata[key]?.freshness).toBe(freshness)
        })
    }

    for (const [name, payload] of [
        ['zero', probeResponse(0)],
        ['missing', probeResponse(null, {}, 'missing')],
        ['invalid', probeResponse(null, { rate_limit_reset_credits: { available_count: -1 } }, 'invalid')],
        ['conflict', probeResponse(1, { rate_limit_reset_credits_details: { available_count: 2 } }, 'conflict')],
        [
            'expired',
            probeResponse(
                1,
                {
                    rate_limit_reset_credits_details: {
                        available_count: 1,
                        credits: [
                            {
                                id: 'expired',
                                reset_type: 'codex_rate_limits',
                                status: 'available',
                                expires_at: '2000-01-01T00:00:00Z',
                            },
                        ],
                    },
                },
                'conflict'
            ),
        ],
        [
            'consumed',
            probeResponse(
                1,
                {
                    rate_limit_reset_credits_details: {
                        available_count: 1,
                        credits: [{ id: 'used', reset_type: 'codex_rate_limits', status: 'consumed' }],
                    },
                },
                'conflict'
            ),
        ],
        ['legacy capability', { groups: [], summary: [] }],
        ['wrong identity', { ...probeResponse(), auth_index: 'other-index' }],
        ['wrong generation', { ...probeResponse(), generation: 0 }],
        ['inconsistent result', { ...probeResponse(0), availability: 'available' }],
    ] as const) {
        test(`blocks confirmation when the current check returns ${name}`, async () => {
            const fixture = prepare(known(1))
            currentProbe = payload
            await fixture.handle()
            expect(useNotificationStore.getState().confirmation.isOpen).toBe(false)
            expect(fixture.showNotification).toHaveBeenCalledTimes(1)
            expect(fixture.controller.current).toBeNull()
            expect(consumes()).toHaveLength(0)
        })
    }

    test('retains a subscription error without denying independently checked reset credits', async () => {
        const fixture = prepare(known(1), 'partial')
        useQuotaStore.setState(state => ({
            codexQuota: {
                ...state.codexQuota,
                [key]: { ...state.codexQuota[key]!, subscriptionError: 'codex subscription returned status 403' },
            },
        }))
        await fixture.handle()
        await confirmation().onConfirm()
        expect(reads()).toHaveLength(2)
        expect(consumes()).toHaveLength(1)
        expect(useQuotaStore.getState().codexQuota[key]?.subscriptionError).toContain('403')
    })

    for (const count of [1, 2, 4]) {
        test(`confirms ${count} owned credits with zero applicable credits and submits exactly once`, async () => {
            currentProbe = probeResponse(count)
            const fixture = prepare(known(count))
            await fixture.handle()
            const options = confirmation()
            expect(options.message).toContain('one available reset credit')
            expect(consumes()).toHaveLength(0)
            await options.onConfirm()
            expect(reads()).toHaveLength(2)
            expect(consumes()).toHaveLength(1)
            expect(consumes()[0]?.[1]).toEqual({ auth_index: 'fixture-index' })
            expect(fixture.refreshNow).toHaveBeenCalledWith(key)
            expect(fixture.onRefresh).toHaveBeenCalledTimes(1)
            expect(useQuotaStore.getState().codexQuota[key]?.rateLimitResetCreditsAvailableCount).toBeUndefined()
            await expect(options.onConfirm()).rejects.toThrow()
            expect(consumes()).toHaveLength(1)
        })
    }

    test('cancels confirmation without consuming or clearing the displayed count', async () => {
        const fixture = prepare(known(1))
        await fixture.handle()
        const options = confirmation()
        options.onCancel?.()
        useNotificationStore.getState().hideConfirmation()
        await expect(options.onConfirm()).rejects.toThrow()
        expect(consumes()).toHaveLength(0)
        expect(useQuotaStore.getState().codexQuota[key]?.rateLimitResetCreditsAvailableCount).toEqual(known(1))
        expect(fixture.controller.current).toBeNull()
    })

    for (const [name, response] of [
        ['spent', probeResponse(0)],
        [
            'expired',
            probeResponse(
                1,
                {
                    rate_limit_reset_credits_details: {
                        available_count: 1,
                        credits: [
                            {
                                id: 'expired',
                                reset_type: 'codex_rate_limits',
                                status: 'available',
                                expires_at: '2000-01-01T00:00:00Z',
                            },
                        ],
                    },
                },
                'conflict'
            ),
        ],
    ] as const) {
        test(`rechecks before submitting when credits become ${name} while confirmation is open`, async () => {
            const fixture = prepare(known(1))
            await fixture.handle()
            const options = confirmation()
            currentProbe = response
            await expect(options.onConfirm()).rejects.toThrow()
            expect(reads()).toHaveLength(2)
            expect(consumes()).toHaveLength(0)
            expect(useQuotaStore.getState().codexQuota[key]?.rateLimitResetCreditsAvailableCount).toEqual(known(1))
        })
    }

    test('does not use quota freshness as a substitute for the second current check', async () => {
        const fixture = prepare(known(1))
        await fixture.handle()
        useQuotaStore.setState(state => ({
            quotaMetadata: {
                ...state.quotaMetadata,
                [key]: { ...state.quotaMetadata[key]!, freshness: 'stale' },
            },
        }))
        await confirmation().onConfirm()
        expect(reads()).toHaveLength(2)
        expect(consumes()).toHaveLength(1)
    })

    test('ignores a late first check after cancellation or unmount', async () => {
        const pending = deferred<unknown>()
        readProbe = () => pending.promise
        const fixture = prepare()
        const action = fixture.handle()
        fixture.controller.current?.abort()
        pending.resolve(probeResponse())
        await action
        expect(useNotificationStore.getState().confirmation.isOpen).toBe(false)
        expect(fixture.showNotification).not.toHaveBeenCalled()
        expect(consumes()).toHaveLength(0)
        expect(fixture.controller.current).toBeNull()
    })

    test('does not replace a newer confirmation when the first check arrives late', async () => {
        const pending = deferred<unknown>()
        readProbe = () => pending.promise
        const fixture = prepare()
        const action = fixture.handle()
        const other = { message: 'newer confirmation', onConfirm: mock() }
        useNotificationStore.getState().showConfirmation(other)
        pending.resolve(probeResponse())
        await action
        expect(confirmation()).toBe(other)
        expect(fixture.setProbe).not.toHaveBeenCalled()
        expect(consumes()).toHaveLength(0)
    })

    test('invalidates counts only after the exact consuming request is confirmed', async () => {
        const accepted = deferred<unknown>()
        const entered = deferred<void>()
        submitReset = async () => {
            entered.resolve()
            return accepted.promise
        }
        const fixture = prepare(known(2))
        await fixture.handle()
        const action = confirmation().onConfirm()
        await entered.promise
        expect(useQuotaStore.getState().codexQuota[key]?.rateLimitResetCreditsAvailableCount).toEqual(known(2))
        accepted.resolve({ status: 'ok', auth_index: 'fixture-index' })
        await action
        expect(useQuotaStore.getState().codexQuota[key]?.rateLimitResetCreditsAvailableCount).toBeUndefined()
        expect(consumes()).toHaveLength(1)
    })

    test('a completed reset does not let a delayed refresh close another confirmation', async () => {
        const refreshed = deferred<void>()
        const entered = deferred<void>()
        const fixture = prepare()
        fixture.refreshNow.mockImplementation(async () => {
            entered.resolve()
            await refreshed.promise
        })
        await fixture.handle()
        const action = confirmation().onConfirm()
        await entered.promise
        const other = { message: 'another action after reset', onConfirm: mock() }
        useNotificationStore.getState().showConfirmation(other)
        refreshed.resolve()
        await expect(action).rejects.toThrow()
        expect(confirmation()).toBe(other)
        expect(consumes()).toHaveLength(1)
        expect(fixture.onRefresh).not.toHaveBeenCalled()
    })

    test('blocks duplicate clicks while a read-only check is pending', async () => {
        const pending = deferred<unknown>()
        readProbe = () => pending.promise
        const fixture = prepare()
        const first = fixture.handle()
        await fixture.handle()
        expect(reads()).toHaveLength(1)
        pending.resolve(probeResponse())
        await first
        confirmation()
        expect(consumes()).toHaveLength(0)
    })

    test('blocks concurrent confirmation callbacks during the second check', async () => {
        const fixture = prepare()
        await fixture.handle()
        const options = confirmation()
        const pending = deferred<unknown>()
        readProbe = () => pending.promise
        const first = options.onConfirm()
        await expect(options.onConfirm()).rejects.toThrow()
        pending.resolve(probeResponse())
        await first
        expect(consumes()).toHaveLength(1)
    })

    for (const change of [
        'credential',
        'backend generation',
        'connection',
        'identity',
        'disabled',
        'token refresh',
        'status change',
    ] as const) {
        test(`rejects ${change} changes while confirmation is open`, async () => {
            const fixture = prepare()
            await fixture.handle()
            const options = confirmation()
            let generation: ReturnType<typeof spyOn> | undefined
            try {
                if (change === 'credential') {
                    useQuotaStore.getState().clearQuotaSubjects([key])
                } else if (change === 'backend generation') {
                    useQuotaStore.setState({
                        subjectVersions: {
                            [key]: {
                                localGeneration: 0,
                                backendGeneration: 2,
                                backendStateRevision: 1,
                                minimumBackendGeneration: 0,
                                tombstone: false,
                            },
                        },
                    })
                } else if (change === 'connection') {
                    generation = spyOn(apiClient, 'getAuthGeneration').mockReturnValue(
                        apiClient.getAuthGeneration() + 1
                    )
                } else if (change === 'identity') {
                    fixture.scope.pluginQuotaIdentityRef.current = 'replacement'
                } else if (change === 'disabled') {
                    fixture.disabled.current = true
                } else if (change === 'token refresh') {
                    useAuthFileRefreshStore.setState({
                        request: {
                            generation: apiClient.getAuthGeneration(),
                        } as never,
                    })
                } else {
                    useAuthFileStatusStore.setState({
                        requests: new Map([
                            [
                                authFileStatusRequestKey(
                                    apiClient.getAuthGeneration(),
                                    'fixture.json',
                                    'fixture-index'
                                ),
                                {
                                    generation: apiClient.getAuthGeneration(),
                                    name: 'fixture.json',
                                    authIndex: 'fixture-index',
                                },
                            ],
                        ]),
                    })
                }
                await expect(options.onConfirm()).rejects.toThrow()
                expect(consumes()).toHaveLength(0)
            } finally {
                generation?.mockRestore()
            }
        })
    }

    test('rejects a different native generation returned by the second query', async () => {
        const fixture = prepare()
        await fixture.handle()
        const options = confirmation()
        currentProbe = { ...probeResponse(), generation: 2 }
        await expect(options.onConfirm()).rejects.toThrow()
        expect(consumes()).toHaveLength(0)
    })

    test('keeps another confirmation when a delayed check completes', async () => {
        const fixture = prepare()
        await fixture.handle()
        const previous = confirmation()
        const pending = deferred<unknown>()
        readProbe = () => pending.promise
        const action = previous.onConfirm()
        const other = { message: 'other operation', onConfirm: mock() }
        useNotificationStore.getState().showConfirmation(other)
        pending.resolve(probeResponse())
        await expect(action).rejects.toThrow()
        expect(confirmation()).toBe(other)
        expect(consumes()).toHaveLength(0)
    })

    test('a failed first check releases the action without authorizing consumption', async () => {
        const fixture = prepare()
        readProbe = async () => {
            throw new Error('fixture timeout')
        }
        await fixture.handle()
        expect(fixture.controller.current).toBeNull()
        expect(consumes()).toHaveLength(0)
        expect(fixture.showNotification.mock.calls[0]?.[0]).toContain('No reset was submitted')
        readProbe = async () => probeResponse()
        await fixture.handle()
        confirmation()
    })

    test('does not consume again when the post-reset quota refresh fails', async () => {
        const fixture = prepare()
        fixture.refreshNow.mockRejectedValue(new Error('fixture usage read failure'))
        await fixture.handle()
        await expect(confirmation().onConfirm()).resolves.toBeUndefined()
        expect(consumes()).toHaveLength(1)
        expect(fixture.showNotification.mock.calls.map(call => call[1])).toEqual(['success', 'warning'])
        expect(fixture.onRefresh).not.toHaveBeenCalled()
    })

    test('disables an uncertain submission without clearing the count or replaying it', async () => {
        const error = new Error('fixture request timeout')
        submitReset = async () => {
            throw error
        }
        const fixture = prepare()
        await fixture.handle()
        const options = confirmation()
        await expect(options.onConfirm()).rejects.toBe(error)
        expect(confirmation().confirmDisabled).toBe(true)
        expect(fixture.showNotification.mock.calls[0]?.[1]).toBe('error')
        expect(fixture.refreshNow).not.toHaveBeenCalled()
        expect(useQuotaStore.getState().codexQuota[key]?.rateLimitResetCreditsAvailableCount).toEqual(known(3))
        await expect(options.onConfirm()).rejects.toThrow()
        expect(consumes()).toHaveLength(1)
    })

    test('renders a read-only check action without a token-renewal button', () => {
        const state = sourceInitializer<{
            isResetting: boolean
            onReset: () => void
            disabled: boolean
            title: string
        }>('components/credentials/VendorSection.tsx', 'quotaResetState', {
            quotaResetting: false,
            cleanupPending: false,
            handleResetQuota: mock(),
            authIndex: 'fixture-index',
            file: { disabled: false },
            tokenRefreshBusy: false,
            statusChanging: false,
            t,
        })
        const html = renderToStaticMarkup(
            createElement(CredentialCard, {
                category: 'auth-file',
                title: 'fixture.json',
                controlLabel: 'Codex fixture-index',
                quotaResetState: state,
            })
        )
        expect(html).toContain(i18n.t('auth_files.quota_reset_codex_title'))
        expect(html).toContain(t('auth_files.quota_reset_codex_hint'))
        expect(html).not.toContain(t('credentials.manual_token_refresh'))
    })
})

test(
    'confirmed consumption and failed local cleanup offers a single ' +
        'cleanup-only request without another probe or redemption',
    async () => {
        const failure = Object.assign(new Error('synthetic persist failure'), {
            status: 500,
            data: { consumed: true, phase: 'local_cleanup', auth_index: 'fixture-index' },
        })
        submitReset = async () => {
            throw failure
        }
        const fixture = prepare()
        await fixture.handle()
        await expect(confirmation().onConfirm()).rejects.toBe(failure)
        expect(fixture.setCleanup).toHaveBeenCalledWith('fixture-identity')
        expect(useQuotaStore.getState().codexQuota[key]?.rateLimitResetCreditsAvailableCount).toBeUndefined()
        useNotificationStore.getState().hideConfirmation()
        currentProbe = probeResponse(0)
        await fixture.handle(true)
        expect(reads()).toHaveLength(2)
        const recovery = confirmation()
        expect(recovery.message).toContain('without redeeming another credit')
        await recovery.onConfirm()
        expect(post.mock.calls.filter(([path]) => path === '/routing/cooldown/reset')).toHaveLength(1)
        expect(consumes()).toHaveLength(1)
        expect(fixture.setCleanup).toHaveBeenLastCalledWith(null)
        expect(fixture.onRefresh).toHaveBeenCalledTimes(1)
    }
)

for (const data of [
    { consumed: false, phase: 'local_cleanup', auth_index: 'fixture-index' },
    { consumed: true, phase: 'accepted', auth_index: 'fixture-index' },
    { consumed: true, phase: 'local_cleanup', auth_index: 'other-index' },
]) {
    test(`unconfirmed or foreign consumption does not authorize cleanup recovery ${JSON.stringify(data)}`, async () => {
        const failure = Object.assign(new Error('synthetic incomplete outcome'), { status: 409, data })
        submitReset = async () => {
            throw failure
        }
        const fixture = prepare()
        await fixture.handle()
        await expect(confirmation().onConfirm()).rejects.toBe(failure)
        expect(fixture.setCleanup).not.toHaveBeenCalled()
        expect(useQuotaStore.getState().codexQuota[key]?.rateLimitResetCreditsAvailableCount).toEqual(known(3))
    })
}

test('cleanup recovery rejects a changed original identity and does not invoke either reset endpoint', async () => {
    const fixture = prepare()
    await fixture.handle(true)
    const recovery = confirmation()
    fixture.scope.pluginQuotaIdentityRef.current = 'replacement'
    await expect(recovery.onConfirm()).rejects.toThrow()
    expect(post).not.toHaveBeenCalled()
})

test(
    'real partial-consumption HTTP errors reach the original card ' +
        'recovery button and cleanup without another redemption',
    async () => {
        post.mockRestore()
        const instance = (apiClient as unknown as { instance: AxiosInstance }).instance
        const previousAdapter = instance.defaults.adapter
        apiClient.setConfig({
            apiBase: 'https://synthetic-recovery.invalid',
            sessionToken: 'synthetic-management-key',
        })
        const calls: string[] = []
        const reply = (config: InternalAxiosRequestConfig, data: unknown, outcome?: 'partial' | 'succeeded') => ({
            config,
            data,
            status: 200,
            statusText: 'OK',
            headers: outcome
                ? {
                      'X-CPA-Mutation-Result': JSON.stringify({
                          mutation_id: String(config.headers['X-CPA-Mutation-ID']),
                          request_id: 'synthetic-recovery-request',
                          outcome,
                          confirmed_effect: true,
                          audit_available: true,
                          effects: [
                              {
                                  kind: outcome === 'partial' ? 'quota.consumed' : 'credential.published',
                                  target: outcome === 'partial' ? 'quota' : 'credential',
                              },
                          ],
                      }),
                  }
                : {},
        })
        instance.defaults.adapter = async config => {
            const path = config.url ?? ''
            calls.push(path)
            if (path === '/quota/status') {
                return reply(config, { credentials: {} })
            }
            if (path === '/auth-files') {
                return reply(config, { files: [{ name: 'fixture.json', auth_index: 'fixture-index', cooldowns: [] }] })
            }
            expect(JSON.parse(String(config.data)).auth_index).toBe('fixture-index')
            if (path === '/quota/fetch') {
                return reply(config, probeResponse())
            }
            if (path === '/reset-quota') {
                throw new AxiosError('synthetic persistence failure', 'ERR_BAD_RESPONSE', config, undefined, {
                    ...reply(
                        config,
                        {
                            error: 'synthetic persistence failure',
                            consumed: true,
                            phase: 'local_cleanup',
                            auth_index: 'fixture-index',
                        },
                        'partial'
                    ),
                    status: 500,
                    statusText: 'Internal Server Error',
                })
            }
            if (path === '/routing/cooldown/reset') {
                return reply(config, { status: 'ok', auth_index: 'fixture-index' }, 'succeeded')
            }
            throw new Error(`Unexpected synthetic request: ${path}`)
        }
        const fixture = prepare()
        try {
            await fixture.handle()
            const resetConfirmation = confirmation()
            let failure: unknown
            try {
                await resetConfirmation.onConfirm()
            } catch (error) {
                failure = error
            }
            expect(failure).toMatchObject({
                status: 500,
                data: {
                    consumed: true,
                    phase: 'local_cleanup',
                    auth_index: 'fixture-index',
                },
                mutation: { result: { outcome: 'partial', confirmed_effect: true } },
            })
            expect(fixture.setCleanup).toHaveBeenCalledWith('fixture-identity')
            expect(fixture.showNotification.mock.calls[fixture.showNotification.mock.calls.length - 1]?.[0]).toContain(
                t('auth_files.quota_reset_codex_cleanup_failed', { name: 'fixture.json', message: '' })
            )
            expect(useNotificationStore.getState().confirmation.options?.confirmDisabled).toBe(true)
            useNotificationStore.getState().hideConfirmation()
            const cleanupPending = sourceInitializer<boolean>(
                'components/credentials/VendorSection.tsx',
                'cleanupPending',
                {
                    codexCleanupIdentity: fixture.setCleanup.mock.calls[fixture.setCleanup.mock.calls.length - 1]?.[0],
                    pluginQuotaIdentity: fixture.scope.pluginQuotaIdentity,
                }
            )
            const state = sourceInitializer<{ label: string; isResetting: boolean; onReset: () => void }>(
                'components/credentials/VendorSection.tsx',
                'quotaResetState',
                {
                    ...fixture.scope,
                    cleanupPending,
                    handleResetQuota: fixture.handle,
                    tokenRefreshBusy: false,
                    statusChanging: false,
                }
            )
            const html = renderToStaticMarkup(
                createElement(CredentialCard, {
                    category: 'auth-file',
                    title: 'fixture.json',
                    controlLabel: 'Codex fixture-index',
                    quotaResetState: state,
                })
            )
            expect(html).toContain(t('auth_files.quota_reset_codex_cleanup_only'))
            state.onReset()
            await confirmation().onConfirm()
            expect(calls.filter(path => path === '/quota/fetch')).toHaveLength(2)
            expect(calls.filter(path => path === '/reset-quota')).toHaveLength(1)
            expect(calls.filter(path => path === '/routing/cooldown/reset')).toHaveLength(1)
            expect(calls[calls.length - 1]).toBe('/auth-files')
            expect(fixture.setCleanup).toHaveBeenLastCalledWith(null)
            expect(fixture.onRefresh).toHaveBeenCalledTimes(1)
        } finally {
            fixture.controller.current?.abort()
            instance.defaults.adapter = previousAdapter
            apiClient.setConfig({ apiBase: '', sessionToken: '' })
            post = installTransport()
        }
    }
)

test('the panel uses the quota read itself to confirm current Codex eligibility', async () => {
    post.mockRestore()
    const instance = (apiClient as unknown as { instance: AxiosInstance }).instance
    const previousAdapter = instance.defaults.adapter
    apiClient.setConfig({ apiBase: 'https://synthetic-eligibility.invalid', sessionToken: 'synthetic-management-key' })
    const calls: string[] = []
    const message = 'synthetic eligibility provider unavailable'
    let checks = 0
    let receipt: unknown
    instance.defaults.adapter = async config => {
        const path = config.url ?? ''
        calls.push(path)
        const reply = { config, status: 200, statusText: 'OK', headers: {}, data: {} }
        if (path.startsWith('/mutations/')) {
            return { ...reply, data: receipt }
        }
        if (path === '/quota/status') {
            return { ...reply, data: { credentials: {} } }
        }
        expect(path).toBe('/quota/fetch')
        expect(JSON.parse(String(config.data))).toEqual({
            auth_index: 'fixture-index',
            provider: 'codex',
            purpose: 'codex_reset_credit',
        })
        receipt = {
            mutation_id: String(config.headers['X-CPA-Mutation-ID']),
            request_id: 'synthetic-eligibility-request',
            outcome: 'uncertain',
            confirmed_effect: false,
            effects: [],
            audit_available: true,
        }
        const headers = { 'X-CPA-Mutation-Result': JSON.stringify(receipt) }
        if (++checks === 1) {
            return { ...reply, headers, data: probeResponse(1) }
        }
        throw new AxiosError(message, 'ERR_BAD_RESPONSE', config, undefined, {
            ...reply,
            headers,
            data: { error: message },
            status: 502,
            statusText: 'Bad Gateway',
        })
    }
    const fixture = prepare(known(1))
    try {
        await fixture.handle()
        expect(fixture.showNotification).not.toHaveBeenCalled()
        expect(calls).toEqual(['/quota/fetch'])
        await expect(confirmation().onConfirm()).rejects.toMatchObject({ message, status: 502 })
        expect(useNotificationStore.getState().confirmation.options?.confirmDisabled).toBe(true)
        expect(fixture.showNotification).toHaveBeenCalledWith(
            t('auth_files.quota_reset_codex_check_failed', { name: 'fixture.json', message }),
            'error'
        )
        expect(useQuotaStore.getState().codexQuota[key]?.rateLimitResetCreditsAvailableCount).toEqual(known(1))
        expect(calls).toEqual(['/quota/fetch', '/quota/fetch'])
    } finally {
        fixture.controller.current?.abort()
        instance.defaults.adapter = previousAdapter
        apiClient.setConfig({ apiBase: '', sessionToken: '' })
        post = installTransport()
    }
})

test('the actual recovery button names the cleanup-only operation and dispatches that mode', () => {
    const handle = mock()
    const state = sourceInitializer<{ isResetting: boolean; onReset: () => void; label: string }>(
        'components/credentials/VendorSection.tsx',
        'quotaResetState',
        {
            quotaResetting: false,
            cleanupPending: true,
            handleResetQuota: handle,
            authIndex: 'fixture-index',
            file: { name: 'fixture.json', disabled: false },
            tokenRefreshBusy: false,
            statusChanging: false,
            formatAuthFileDisplayName: (value: string) => value,
            t,
        }
    )
    const html = renderToStaticMarkup(
        createElement(CredentialCard, {
            category: 'auth-file',
            title: 'fixture.json',
            controlLabel: 'Codex fixture-index',
            quotaResetState: state,
        })
    )
    expect(html).toContain(t('auth_files.quota_reset_codex_cleanup_only'))
    state.onReset()
    expect(handle).toHaveBeenCalledWith(true)
})

const selectedCredits = (changes: Array<Record<string, unknown>> = []) =>
    probeResponse(2, {
        rate_limit_reset_credits_details: {
            available_count: 2,
            credits: [
                {
                    id: 'later-credit',
                    reset_type: 'codex_rate_limits',
                    status: 'available',
                    expires_at: '2099-02-01T00:00:00Z',
                    ...changes[0],
                },
                {
                    id: 'early-credit',
                    reset_type: 'codex_rate_limits',
                    status: 'available',
                    expires_at: '2099-01-01T00:00:00Z',
                    ...changes[1],
                },
            ],
        },
    })
function prepareSelection() {
    const fixture = prepare()
    const scope = {
        ...fixture.scope,
        React,
        Select,
        styles: { resetCreditSelection: 'reset-credit-selection' },
        i18n,
        serverFeatures: { codex_quota_reset_credit_selection: true },
        selectableCodexResetCredits,
        formatCodexResetCreditExpiry: (credit: { expiresAt: string }) => credit.expiresAt,
        generateId: () => 'synthetic-redeem-request',
    }
    return {
        ...fixture,
        handle: sourceCallback<(recovering?: boolean) => Promise<void>>(
            'components/credentials/VendorSection.tsx',
            'handleResetQuota',
            scope
        ),
    }
}
const creditSelect = () =>
    (confirmation().message as ReactElement<{ children: ReactElement[] }>).props.children[1] as ReactElement<{
        value: string
        options: Array<{ value: string; label: string }>
        onChange: (value: string) => void
        disabled: boolean
    }>

test('credit selection capability preserves count-only confirmation without optional details', async () => {
    currentProbe = probeResponse(1, { subscription_error: 'synthetic subscription 403' })
    const fixture = prepareSelection()
    await fixture.handle()
    expect(reads()).toHaveLength(1)
    expect(consumes()).toHaveLength(0)
    expect(typeof confirmation().message).toBe('string')
    confirmation().onCancel?.()
    expect(consumes()).toHaveLength(0)

    await fixture.handle()
    await confirmation().onConfirm()
    expect(reads()).toHaveLength(3)
    expect(consumes()).toHaveLength(1)
    expect(consumes()[0]?.[1]).toEqual({ auth_index: 'fixture-index' })
})

test('count-only confirmation keeps its chosen mode when selectable details arrive before submission', async () => {
    currentProbe = probeResponse(2)
    const fixture = prepareSelection()
    await fixture.handle()
    expect(typeof confirmation().message).toBe('string')
    currentProbe = selectedCredits()
    await confirmation().onConfirm()
    expect(consumes()[0]?.[1]).toEqual({ auth_index: 'fixture-index' })
})

test('selected-credit confirmation defaults to earliest expiry and sends the user selection once', async () => {
    currentProbe = selectedCredits()
    const fixture = prepareSelection()
    await fixture.handle()
    expect(reads()).toHaveLength(1)
    expect(consumes()).toHaveLength(0)
    expect(creditSelect().props.value).toBe('early-credit')
    expect(creditSelect().props.options.map(value => value.value)).toEqual(['early-credit', 'later-credit'])
    expect(renderToStaticMarkup(createElement(React.Fragment, null, confirmation().message))).toContain(
        'Choose a reset credit'
    )
    creditSelect().props.onChange('later-credit')
    expect(creditSelect().props.value).toBe('later-credit')
    const action = confirmation().onConfirm
    await action()
    expect(reads()).toHaveLength(2)
    expect(consumes()).toHaveLength(1)
    expect(consumes()[0]?.[1]).toEqual({
        auth_index: 'fixture-index',
        credit_id: 'later-credit',
        redeem_request_id: 'synthetic-redeem-request',
    })
    await expect(Promise.resolve().then(() => action())).rejects.toThrow()
    expect(consumes()).toHaveLength(1)
})

for (const replacement of ['missing', 'expired', 'consumed', 'generation'] as const) {
    test(`selected credit ${replacement} requires fresh confirmation without switching credits`, async () => {
        currentProbe = selectedCredits()
        const fixture = prepareSelection()
        await fixture.handle()
        const action = confirmation().onConfirm
        currentProbe =
            replacement === 'missing'
                ? selectedCredits([{}, { id: 'replacement-credit' }])
                : replacement === 'expired'
                  ? selectedCredits([{}, { expires_at: '2000-01-01T00:00:00Z' }])
                  : replacement === 'consumed'
                    ? selectedCredits([{}, { status: 'consumed' }])
                    : { ...selectedCredits(), generation: 2 }
        await expect(Promise.resolve().then(() => action())).rejects.toThrow()
        expect(consumes()).toHaveLength(0)
        expect(creditSelect().props.value).toBe('early-credit')
        expect(confirmation().confirmDisabled).toBe(true)
    })
}

test('selected-credit cancel and consumed cleanup recovery never redeem another credit', async () => {
    currentProbe = selectedCredits()
    const first = prepareSelection()
    await first.handle()
    confirmation().onCancel?.()
    expect(consumes()).toHaveLength(0)
    const fixture = prepareSelection()
    await fixture.handle()
    submitReset = async () => {
        throw Object.assign(new Error('synthetic cleanup failed'), {
            data: { auth_index: 'fixture-index', consumed: true, phase: 'local_cleanup' },
        })
    }
    await expect(Promise.resolve().then(() => confirmation().onConfirm())).rejects.toThrow()
    expect(fixture.setCleanup).toHaveBeenCalledWith('fixture-identity')
    const before = consumes().length
    await fixture.handle(true)
    await confirmation().onConfirm()
    expect(consumes()).toHaveLength(before)
    expect(post.mock.calls.filter(([path]) => path === '/routing/cooldown/reset')).toHaveLength(1)
})

test('selected-credit identifiers reach the API unchanged and whitespace-only values fail visibly', async () => {
    await quotaApi.reset('fixture-index', { creditId: ' original-credit ', redeemRequestId: ' original-request ' })
    expect(consumes()[0]?.[1]).toEqual({
        auth_index: 'fixture-index',
        credit_id: ' original-credit ',
        redeem_request_id: ' original-request ',
    })
    await expect(quotaApi.reset('fixture-index', { creditId: '   ', redeemRequestId: 'request' })).rejects.toThrow()
    expect(consumes()).toHaveLength(1)
})

test('selected-credit uncertain submission is not replayed and does not claim local cleanup', async () => {
    currentProbe = selectedCredits()
    const fixture = prepareSelection()
    await fixture.handle()
    submitReset = async () => {
        throw Object.assign(new Error('synthetic unknown result'), { mutation: { result: { outcome: 'uncertain' } } })
    }
    const action = confirmation().onConfirm
    await expect(Promise.resolve().then(() => action())).rejects.toThrow()
    await expect(Promise.resolve().then(() => action())).rejects.toThrow()
    expect(consumes()).toHaveLength(1)
    expect(fixture.setCleanup).not.toHaveBeenCalled()
})

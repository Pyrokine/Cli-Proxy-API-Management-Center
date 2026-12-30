import { filterAuthFiles, matchesQuotaFilter } from '@/components/credentials/authFileListLogic'
import { CredentialCard } from '@/components/credentials/CredentialCard'
import {
    mapAntigravity,
    mapGoogleUltra,
    quotaMetadataFromEntry,
} from '@/components/credentials/hooks/useBackendQuotaRegistration'
import { antigravityVerificationForDisplay, quotaErrorForDisplay, useCredentialQuota } from '@/hooks/useCredentialQuota'
import i18n from '@/i18n'
import { translations } from '@/i18n/locales'
import type { QuotaEntry } from '@/services/api/quota'
import {
    captureQuotaRequestClaim,
    commitQuotaSnapshot,
    isQuotaRequestCurrent,
    markQuotaRequestFailed,
    quotaRequestClaimSignature,
    reconcileQuotaSubjects,
    useQuotaStore,
} from '@/stores/useQuotaStore'
import { useTimezoneStore } from '@/stores/useTimezoneStore'
import type { QuotaCacheMetadata } from '@/types'
import { formatDateTime } from '@/utils/format'
import { normalizePlanType } from '@/utils/quota/parsers'
import { projectQuotaProgress } from '@/utils/quota/projection'
import { buildResetDisplay } from '@/utils/quota/relativeTime'
import { pickUrgentRecoveryRowId } from '@/utils/quota/resetSchedule'
import { describe, expect, mock, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { sourceCallback, sourceInitializer } from './sourceCallbacks'
import { expectSourceToContain } from './sourceContractAssertions'

const NOW = Date.parse('2026-08-02T12:00:00Z')
const credentialCardSource = readFileSync(
    new URL('../src/components/credentials/CredentialCard.tsx', import.meta.url),
    'utf8'
)
const credentialCardStyles = readFileSync(
    new URL('../src/components/credentials/CredentialCard.module.scss', import.meta.url),
    'utf8'
)
const credentialQuotaHookSource = readFileSync(new URL('../src/hooks/useCredentialQuota.ts', import.meta.url), 'utf8')
const backendQuotaHookSource = readFileSync(
    new URL('../src/components/credentials/hooks/useBackendQuotaRegistration.ts', import.meta.url),
    'utf8'
)
const vendorSectionSource = readFileSync(
    new URL('../src/components/credentials/VendorSection.tsx', import.meta.url),
    'utf8'
)

describe('credential quota query results', () => {
    const render = (props: Partial<Parameters<typeof CredentialCard>[0]> = {}) =>
        renderToStaticMarkup(
            createElement(CredentialCard, {
                category: 'auth-file',
                title: 'fixture.json',
                controlLabel: 'fixture',
                quotaItems: [{ id: 'session', model: 'Retained quota', percent: 64 }],
                refreshState: {
                    status: 'success',
                    lastRefreshTime: new Date(NOW),
                    nextRefreshTime: null,
                    isRefreshing: false,
                    autoRefreshEnabled: false,
                    onRefresh: () => {},
                },
                ...props,
            })
        )

    test('cold quota reads distinguish loading, failure, disabled polling and recovery', async () => {
        const initial = useQuotaStore.getState()
        const file = { name: 'uncached.json', type: 'codex' }
        const getStatus = mock(async () => ({
            enabled: false,
            interval_seconds: 0,
            credentials: {},
        })).mockRejectedValueOnce(new Error('fixture read failed'))
        const setQuotaEnabled = mock()
        const poll = sourceCallback<() => Promise<boolean>>(
            'components/credentials/hooks/useBackendQuotaRegistration.ts',
            'poll',
            {
                captureQuotaRequestClaim,
                isQuotaRequestCurrent,
                quotaRequestClaimSignature,
                markQuotaRequestFailed,
                reconcileQuotaSubjects,
                i18n,
                apiClient: { getAuthGeneration: () => 1 },
                quotaApi: { getStatus },
                pollPromiseRef: { current: null },
                mounted: { current: true },
                quotaEnabledRef: { current: false },
                metaRef: { current: {} },
                setQuotaEnabled,
                setMeta: mock(),
                setPollIntervalMs: mock(),
                quotaMetaSnapshot: () => ({}),
                console: { warn: mock() },
            }
        )
        const renderCold = (autoRefreshEnabled?: boolean) =>
            render({
                quotaItems: undefined,
                refreshState: {
                    status: 'idle',
                    lastRefreshTime: null,
                    nextRefreshTime: null,
                    isRefreshing: false,
                    autoRefreshEnabled,
                    statusReadFailed: useQuotaStore.getState().quotaReadFailed,
                    onRefresh: () => {},
                },
            })
        const matches = (filter: 'failed' | 'missing' | 'due') => {
            const { quotaMetadata, quotaReadFailed } = useQuotaStore.getState()
            return filterAuthFiles(
                [
                    file,
                    { name: 'meta.json', type: 'meta' },
                    { name: 'plugin.json', type: 'custom', supportsQuota: true },
                    { name: 'other.json', type: 'other' },
                ],
                {
                    quota: { value: filter, metadata: quotaMetadata, now: NOW, quotaReadFailed },
                    typeFilter: 'auth-file',
                    statusFilter: 'all',
                    searchQuery: '',
                    quotaStatusMap: {},
                    vendorId: 'fixture',
                    vendorLabel: 'Fixture',
                    t: value => value,
                }
            )
        }
        try {
            initial.clearQuotaCache()
            expect(renderCold()).not.toContain(i18n.t('credentials.auto_refresh_off'))
            expect(matches('missing')).toEqual([file])
            const claim = captureQuotaRequestClaim(1)
            expect(await poll()).toBe(false)
            expect(setQuotaEnabled).not.toHaveBeenCalled()
            expect(useQuotaStore.getState().quotaMetadata).toEqual({})
            expect(matches('failed')).toEqual([file])
            expect(matches('due')).toEqual([file])
            expect(matches('missing')).toEqual([])
            expect(renderCold(false)).toContain(i18n.t('credentials.quota_status_load_failed'))
            expect(renderCold(false)).not.toContain(i18n.t('credentials.auto_refresh_off'))
            expect(renderCold(false)).not.toContain(i18n.t('credentials.quota_click_refresh_detail'))
            expect(reconcileQuotaSubjects(claim, 2, new Set())).toBe(false)
            expect(matches('failed')).toEqual([file])
            expect(await poll()).toBe(true)
            expect(setQuotaEnabled).toHaveBeenCalledWith(false)
            expect(matches('failed')).toEqual([])
            expect(matches('missing')).toEqual([file])
            expect(renderCold(false)).toContain(i18n.t('credentials.auto_refresh_off'))
            expect(renderCold(false)).toContain(i18n.t('credentials.quota_click_refresh_detail'))
            expect(matchesQuotaFilter({ ...file, type: 'google-ultra' }, 'missing', {}, NOW)).toBe(false)
            expect(matchesQuotaFilter({ ...file, type: 'google-ultra' }, 'missing', {}, NOW, false, true)).toBe(true)
            markQuotaRequestFailed(claim, 1, 'fixture read failed', new Date(NOW).toISOString())
            initial.clearQuotaCache()
            expect(useQuotaStore.getState().quotaReadFailed).toBe(false)
        } finally {
            useQuotaStore.setState(initial, true)
        }
    })

    test('partial endpoint failures preserve all error stages and show a partial refresh result', () => {
        const html = render({
            quotaFreshness: 'partial',
            quotaError: 'base quota: status 403; reset credit details: status 502; ' + 'subscription: status 403',
            quotaSubscriptionError: 'subscription: status 403',
        })
        expect(html).toContain(i18n.t('credentials.refresh_status_partial'))
        expect(html).not.toContain(i18n.t('credentials.refresh_status_success'))
        for (const stage of ['base quota:', 'reset credit details:', 'subscription:', '403', '502', 'Retained quota']) {
            expect(html).toContain(stage)
        }
        expect(html).not.toContain(i18n.t('credentials.quota_status_banned'))
        expect(html).not.toContain(i18n.t('credentials.quota_status_exceeded'))
        expect(html).toContain(formatDateTime(new Date(NOW), i18n.language))
    })

    test('stale and outdated results report failure while retaining the successful quota and time', () => {
        for (const quotaFreshness of ['stale', 'outdated'] as const) {
            const html = render({ quotaFreshness, quotaError: 'subscription: status 403' })
            expect(html).toContain(i18n.t('credentials.refresh_status_error'))
            expect(html).not.toContain(i18n.t('credentials.refresh_status_success'))
            expect(html).toContain('Retained quota')
            expect(html).toContain(formatDateTime(new Date(NOW), i18n.language))
        }
    })

    test('localizes known Antigravity windows on the credential card in all four languages', async () => {
        const fileName = 'window-label-fixture.json'
        const key = `antigravity::${fileName}`
        const reset = '2099-08-02T12:00:00Z'
        const quota = mapAntigravity({
            quota: {
                groups: [
                    {
                        displayName: 'Synthetic · Pool',
                        buckets: [
                            {
                                bucketId: 'short',
                                window: ' five_hour ',
                                displayName: 'Backend short window',
                                remainingFraction: 0.65,
                                resetTime: reset,
                            },
                            {
                                window: ' DAY ',
                                displayName: 'Weekly Limit Remaining',
                                remainingFraction: 0.4,
                            },
                            {
                                display_name: 'WEEKLY  Limit:Remaining',
                                remaining_fraction: 0.5,
                            },
                            {
                                window: 'month',
                                displayName: 'Backend monthly window',
                                remainingFraction: 0.3,
                            },
                            {
                                window: 'rolling',
                                displayName: 'Rolling Remaining',
                                remainingFraction: 0,
                            },
                        ],
                    },
                    {
                        displayName: 'Monthly Limit Remaining',
                        buckets: [
                            {
                                displayName: 'Monthly Limit Remaining',
                                remainingFraction: 0.2,
                            },
                        ],
                    },
                    {
                        displayName: 'Gemini  MODELS',
                        buckets: [
                            {
                                window: 'weekly',
                                remainingFraction: 0.5,
                            },
                        ],
                    },
                    {
                        displayName: 'Claude and GPT Models',
                        buckets: [
                            {
                                window: 'rolling',
                                displayName: 'Rolling Remaining',
                                remainingFraction: 0,
                            },
                        ],
                    },
                ],
            },
        })
        const variants = [
            [
                'en',
                'Gemini Models',
                'Claude and GPT Models',
                '5-hour limit',
                'Daily limit',
                'Weekly limit',
                'Monthly limit',
            ],
            ['zh-CN', 'Gemini 模型', 'Claude 和 GPT 模型', '5 小时限额', '日限额', '周限额', '月限额'],
            ['zh-TW', 'Gemini 模型', 'Claude 和 GPT 模型', '5 小時限額', '日限額', '週限額', '月限額'],
            [
                'ru',
                'Модели Gemini',
                'Модели Claude и GPT',
                'Лимит на 5 часов',
                'Дневной лимит',
                'Недельный лимит',
                'Месячный лимит',
            ],
        ] as const
        const entry: QuotaEntry = {
            type: 'antigravity',
            file_name: fileName,
            generation: 1,
            state_revision: 1,
            status: 'success',
            freshness: 'fresh',
            last_refresh: null,
            next_refresh: null,
            failure_count: 0,
        }
        const WindowCard = () =>
            createElement(CredentialCard, {
                category: 'auth-file',
                title: fileName,
                controlLabel: fileName,
                quotaItems: useCredentialQuota('antigravity', fileName).items,
            })
        const previous = useQuotaStore.getState()
        const initial = useQuotaStore.getInitialState()
        const saved = initial.antigravityQuota
        const language = i18n.language
        try {
            expect(
                commitQuotaSnapshot(captureQuotaRequestClaim(1), 1, {
                    key,
                    metadata: quotaMetadataFromEntry(fileName, entry),
                    payload: { provider: 'antigravity', value: quota },
                })
            ).toBe('committed')
            initial.antigravityQuota = useQuotaStore.getState().antigravityQuota
            for (const [locale, geminiGroup, claudeGroup, ...labels] of variants) {
                await i18n.changeLanguage(locale)
                const html = renderToStaticMarkup(createElement(WindowCard))
                for (const label of labels) {
                    expect(html).toContain(`>Synthetic · Pool · ${label}<`)
                }
                expect(html).toContain(`>${labels[3]}<`)
                expect(html).toContain(`>${geminiGroup} · ${labels[2]}<`)
                expect(html).toContain(`>${claudeGroup} · Rolling Remaining<`)
                expect(html).toContain('>Synthetic · Pool · Rolling Remaining<')
                expect(html).not.toContain('Backend short window')
                expect(html).not.toContain('Weekly Limit Remaining')
                expect(html).not.toContain('WEEKLY  Limit:Remaining')
            }
            expect(useQuotaStore.getState().antigravityQuota[key]).toBe(quota)
            expect(quota.groups.find(group => group.id.endsWith(':short:five_hour'))).toMatchObject({
                label: 'Synthetic · Pool · Backend short window',
                periodHours: 5,
                remainingFraction: 0.65,
                resetAtMs: Date.parse(reset),
            })
            expect(quota.groups.find(group => group.id.endsWith(':month'))?.periodHours).toBeNull()
            expect(quota.groups.find(group => group.label.endsWith('WEEKLY  Limit:Remaining'))?.periodHours).toBeNull()
        } finally {
            initial.antigravityQuota = saved
            useQuotaStore.setState(previous, true)
            await i18n.changeLanguage(language)
        }
    })

    test('shows a passive verification link and retains quota only for the matching credential', () => {
        const url = 'https://accounts.google.com/signin/continue'
        const label = i18n.t('antigravity_quota.account_verification_required', {
            defaultValue: 'Antigravity requires account verification.',
        })
        const entry: QuotaEntry = {
            type: 'antigravity',
            file_name: 'fixture.json',
            auth_index: 'current',
            generation: 1,
            state_revision: 2,
            status: 'banned',
            freshness: 'stale',
            last_refresh: null,
            next_refresh: null,
            failure_count: 1,
            last_error: 'antigravity quota returned status 403',
            antigravity_verification: { code: 'VALIDATION_REQUIRED', url, message: 'synthetic-private-message' },
        }
        const refreshState = {
            status: 'banned',
            lastRefreshTime: new Date(NOW),
            nextRefreshTime: null,
            isRefreshing: false,
            autoRefreshEnabled: false,
            onRefresh: () => {},
        }
        const metadata = quotaMetadataFromEntry(entry.file_name, entry)
        const html = render({
            antigravityVerification: antigravityVerificationForDisplay(metadata, 'current'),
            quotaError: 'synthetic-private-message',
            quotaFreshness: 'stale',
            refreshState,
        })
        expect(html).toContain(label)
        expect(html).toContain(`href="${url}" target="_blank" rel="noopener noreferrer"`)
        expect(html).toContain('Retained quota')
        expect(html).not.toContain(i18n.t('credentials.quota_status_banned'))
        expect(html).not.toContain('synthetic-private-message')
        expect(antigravityVerificationForDisplay(metadata, 'same-filename-other-index')).toBeUndefined()
        expect(antigravityVerificationForDisplay(metadata, undefined)).toBeUndefined()

        for (const candidate of [
            undefined,
            `${url}?continue=https://example.invalid`,
            `${url}#private`,
            'https://accounts.google.com.example.invalid/signin/continue',
            'javascript:alert(1)',
        ]) {
            const unlinked = quotaMetadataFromEntry(entry.file_name, {
                ...entry,
                status: 'success',
                freshness: 'partial',
                antigravity_verification: { code: 'VALIDATION_REQUIRED', url: candidate },
            })
            const partial = render({
                antigravityVerification: antigravityVerificationForDisplay(unlinked, 'current'),
                quotaFreshness: 'partial',
            })
            expect(partial).toContain(label)
            expect(partial).toContain('Retained quota')
            expect(partial).not.toContain(`href="${url}`)
            expect(partial).not.toContain('example.invalid')
            expect(partial).not.toContain('javascript:')
        }

        const ordinary = quotaMetadataFromEntry(entry.file_name, {
            ...entry,
            antigravity_verification: { code: 'UNKNOWN', url },
        })
        const denied = render({
            antigravityVerification: antigravityVerificationForDisplay(ordinary, 'current'),
            quotaError: ordinary.lastError,
            quotaFreshness: ordinary.freshness,
            refreshState,
        })
        expect(denied).toContain(i18n.t('credentials.quota_status_banned'))
        expect(denied).toContain('403')
        expect(denied).not.toContain(label)
        for (const overrides of [{ type: 'gemini-cli' }, { auth_index: undefined }, { freshness: 'fresh' }] as const) {
            expect(
                quotaMetadataFromEntry(entry.file_name, { ...entry, ...overrides }).antigravityVerification
            ).toBeUndefined()
        }
    })

    test('a credential awaiting its first refresh does not report a refresh failure', () => {
        const html = render({
            quotaItems: undefined,
            quotaFreshness: 'outdated',
            refreshState: {
                status: 'idle',
                lastRefreshTime: null,
                nextRefreshTime: null,
                isRefreshing: false,
                autoRefreshEnabled: false,
                onRefresh: () => {},
            },
        })
        expect(html).not.toContain(i18n.t('credentials.refresh_status_error'))
        expect(html).not.toContain(i18n.t('credentials.refresh_status_success'))
    })

    test('an in-flight partial refresh reports loading and retains the last successful quota', () => {
        const html = render({
            quotaFreshness: 'partial',
            quotaLoading: true,
            quotaError: 'subscription: status 403',
        })
        expect(html).toContain(i18n.t('credentials.refresh_status_loading'))
        expect(html).not.toContain(i18n.t('credentials.refresh_status_success'))
        expect(html).toContain('Retained quota')
    })

    test('separates the cooldown action from its observation time in a vertically spaced footer', () => {
        const now = Date.now()
        const html = render({
            cooldownSnapshot: {
                observedAt: new Date(now).toISOString(),
                receivedAtMs: now,
                records: [
                    {
                        scope: 'model',
                        modelKey: 'fixture-model',
                        reason: 'rate_limit',
                        retryAt: new Date(now + 600_000).toISOString(),
                        remainingSeconds: 600,
                    },
                ],
            },
            onClearCooldown: () => {},
        })
        expect(html).toMatch(/<div[^>]*><time\b[^>]*>[^<]*<\/time><button\b[^>]*>[\s\S]*?<\/button><\/div><\/details>/)
        const footer = credentialCardStyles.match(/\.cooldownFooter\s*\{(?<body>[^}]+)}/)?.[1]
        expect(footer).toContain('display: flex')
        expect(footer).toContain('flex-direction: column')
        expect(footer).toContain('align-items: flex-start')
        expect(footer).toContain('gap: $spacing-sm')
        expect(footer).toContain('margin-top: $spacing-sm')
    })

    test('refresh and reset action buttons remain icon-only in idle refreshing disabled and resetting states', () => {
        for (const state of ['idle', 'refreshing', 'disabled', 'resetting'] as const) {
            const html = render({
                disableControls: state === 'disabled',
                refreshState: {
                    status: state === 'refreshing' ? 'loading' : 'success',
                    lastRefreshTime: new Date(NOW),
                    nextRefreshTime: null,
                    isRefreshing: state === 'refreshing',
                    autoRefreshEnabled: false,
                    onRefresh: () => {},
                },
                quotaResetState: {
                    isResetting: state === 'resetting',
                    onReset: () => {},
                    title: i18n.t('auth_files.quota_reset_codex_title'),
                },
            })
            const buttons = Array.from(html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g), match => match[0])
            expect(buttons).toHaveLength(2)
            for (const button of buttons) {
                expect(button).toContain('aria-label=')
                expect(button.replace(/<[^>]*>/g, '').trim()).toBe('')
                expect((button.match(/<svg\b/g) ?? []).length).toBeLessThanOrEqual(1)
                if (state !== 'idle') {
                    expect(button).toContain('disabled=""')
                }
            }
            if (state === 'resetting') {
                expect(buttons[1]).toContain('loading-spinner')
                expect(buttons[1]).not.toContain('<svg')
            }
        }
        expect(credentialCardStyles).not.toContain('.refreshButtonLabel')
        expect(credentialCardStyles).toMatch(/>\s*\.iconButton\s*\{\s*width:\s*32px/)
        expect(credentialCardStyles).toContain('flex-wrap: wrap')
    })
})

describe('credential quota reset rendering contract', () => {
    test('keeps Claude and Codex renewal times when usage percentages are invalid', () => {
        const fileName = 'usage-fixture.json'
        const resetAtMs = Date.parse('2099-08-02T12:30:00Z')
        const windows = (
            [
                ['negative', -10],
                ['non-finite', Number.NaN],
                ['unused', 0],
                ['over-limit', 120],
            ] as const
        ).map(([id, usedPercent]) => ({ id, label: id, usedPercent, resetLabel: `${id}-renewal`, resetAtMs }))
        const initial = useQuotaStore.getInitialState()
        for (const [provider, storeField] of [
            ['claude', 'claudeQuota'],
            ['codex', 'codexQuota'],
        ] as const) {
            const saved = initial[storeField]
            const extraUsage =
                provider === 'claude'
                    ? { is_enabled: true, utilization: -10, monthly_limit: null, used_credits: null }
                    : undefined
            try {
                initial[storeField] = {
                    ...saved,
                    [`${provider}::${fileName}`]: { status: 'success', windows, extraUsage },
                }
                const Card = () => {
                    const { items } = useCredentialQuota(provider, fileName)
                    expect(items?.slice(0, windows.length).map(item => item.percent)).toEqual([null, null, 100, 0])
                    expect(items?.[0]?.resetAtMs).toBe(resetAtMs)
                    if (provider === 'claude') {
                        expect(items?.find(item => item.id === 'extra-usage')?.percent).toBeNull()
                    }
                    return createElement(CredentialCard, {
                        category: 'auth-file',
                        title: fileName,
                        controlLabel: provider,
                        quotaItems: items,
                    })
                }
                const html = renderToStaticMarkup(createElement(Card))
                expect(html).not.toContain(i18n.t('credentials.quota_remaining_value', { percent: 110 }))
                expect(html).toContain(i18n.t('credentials.quota_reset_value', { value: 'negative-renewal' }))
            } finally {
                initial[storeField] = saved
            }
        }
    })

    test('keeps the absolute date and relative label for each reset row', () => {
        const first = buildResetDisplay('08-02 12:30', NOW + 30 * 60_000, NOW, 'en')
        const second = buildResetDisplay('08-02 12:45', NOW + 45 * 60_000, NOW, 'en')

        expect(first).toMatchObject({ absolute: '08-02 12:30' })
        expect(second).toMatchObject({ absolute: '08-02 12:45' })
        expect(first?.relative).toContain('30 minutes')
        expect(second?.relative).toContain('45 minutes')
    })

    test('marks one deterministic row while preserving card order', () => {
        const items = [
            { id: 'weekly', resetAtMs: NOW + 45 * 60_000 },
            { id: 'session', resetAtMs: NOW + 30 * 60_000 },
        ]
        expect(
            pickUrgentRecoveryRowId(
                items.map(({ id, resetAtMs }) => ({ rowId: id, atMs: resetAtMs })),
                NOW
            )
        ).toBe('session')
        expect(items.map(({ id }) => id)).toEqual(['weekly', 'session'])
    })

    test('shows progress before reset and hides it at or after reset without losing the instant', () => {
        const remainingPercent = 35
        const resetAtMs = NOW + 30 * 60_000
        expect(projectQuotaProgress(remainingPercent, resetAtMs, resetAtMs - 1)).toEqual({
            percent: 35,
            resetAtMs,
        })
        expect(projectQuotaProgress(remainingPercent, resetAtMs, resetAtMs)).toEqual({
            percent: null,
            resetAtMs,
        })
        expect(projectQuotaProgress(remainingPercent, resetAtMs, resetAtMs + 1)).toEqual({
            percent: null,
            resetAtMs,
        })
    })

    test('keeps last-known-good rows visible beside freshness and loading notices', () => {
        expect(credentialQuotaHookSource).toContain('lastError: quotaErrorForDisplay(metadata)')
        expect(credentialQuotaHookSource).toContain("loading: metadata?.status === 'loading'")
        expect(credentialQuotaHookSource).toContain('freshness: metadata?.freshness')
        expect(credentialQuotaHookSource).toContain('observedAt: metadata?.observedAt')
        expect(credentialCardSource).toContain('{showFreshnessNotice && (')
        expect(credentialCardSource).toContain('{quotaLoading && (')
        expectSourceToContain(credentialCardSource, '{hasQuotaItems ? (')
    })

    test('hides a historical quota error after a partial refresh fully recovers', () => {
        const partial: QuotaCacheMetadata = {
            fileName: 'codex.json',
            type: 'codex',
            backendGeneration: 1,
            backendStateRevision: 5,
            status: 'success',
            freshness: 'partial',
            lastError: 'subscription endpoint failed',
            successfulEmpty: false,
        }
        expect(quotaErrorForDisplay(partial)).toBe('subscription endpoint failed')
        expect(quotaErrorForDisplay({ ...partial, freshness: 'fresh', backendStateRevision: 6 })).toBeUndefined()
        expect(
            quotaErrorForDisplay({
                ...partial,
                freshness: 'stale',
                status: 'error',
                backendStateRevision: 7,
                lastError: 'next refresh failed',
            })
        ).toBe('next refresh failed')
        expect(quotaErrorForDisplay({ ...partial, freshness: 'outdated' })).toBe('subscription endpoint failed')
    })

    test('distinguishes a Codex quota subscription date from a credential record', () => {
        expect(backendQuotaHookSource).toContain("d.subscription_active_until_source === 'codex_subscriptions'")
        expect(backendQuotaHookSource).not.toContain('d.chatgpt_subscription_active_until ??')
        expectSourceToContain(
            vendorSectionSource,
            'const liveSubscriptionLabel = formatDateLike(quotaSubscriptionActiveUntil, i18n.language)'
        )
        expect(vendorSectionSource).toContain(
            'formatDateLike(resolveCodexSubscriptionActiveUntil(file), i18n.language)'
        )
        expect(vendorSectionSource).toContain("t('credentials.subscription_recorded_until')")
        expect(vendorSectionSource).not.toContain(
            'quotaSubscriptionActiveUntil ?? resolveCodexSubscriptionActiveUntil(file)'
        )
    })

    test('renders authoritative successful-empty separately from failures and pending state', () => {
        expect(backendQuotaHookSource).toContain(
            "entry.status === 'success' && entry.successful_empty === true && !hasData"
        )
        expect(backendQuotaHookSource).toContain('clearData: successfulEmpty')
        expect(credentialQuotaHookSource).toContain('successfulEmpty: metadata?.successfulEmpty')
        expectSourceToContain(credentialCardSource, 'quotaSuccessfulEmpty ? (')
        expect(credentialCardSource).toContain("'credentials.quota_successful_empty'")
    })

    test('uses runtime observations and keeps raw provider JSON behind expandable details', () => {
        expect(vendorSectionSource).toContain('parseProviderError(file.runtimeError ?? file.statusMessage)')
        expect(vendorSectionSource).toContain('dateLikeToISOString(file.updatedAt)')
        expect(vendorSectionSource).not.toContain('checkedAt: dateLikeToISOString(file.lastRefresh)')
        expect(vendorSectionSource).toContain('isModelScopedProviderError(providerError)')
        expect(vendorSectionSource).toContain('quotaObservedAtMs < runtimeObservedAtMs')
        expect(vendorSectionSource).toContain(
            'quotaObservationWarning={isPluginQuota ? undefined : quotaObservationWarning}'
        )
        // noinspection JSUnresolvedReference
        expectSourceToContain(
            credentialCardSource,
            // language=TEXT format=false
            '<details className={styles.runtimeRawDetails}>'
        )
        expect(credentialCardSource).toContain("t('credentials.provider_error_retry_due'")
    })

    test('scopes poll reuse to one claim and reacts to credentials, cache, and language changes', () => {
        expect(backendQuotaHookSource).toContain('inFlight?.claimSignature === claimSignature')
        expect(backendQuotaHookSource).toContain('[cacheGeneration, quotaLanguage, pollLatest]')
        const data = readFileSync(
            new URL('../src/components/credentials/hooks/useCredentialsData.ts', import.meta.url),
            'utf8'
        )
        expect(data).toContain('document.hidden ? undefined : readQuotaStatus()')
        expect(backendQuotaHookSource).toContain("result === 'stale_request' || result === 'stale_subject'")
        expect(backendQuotaHookSource).toContain('queueMicrotask(() => void poll())')
    })

    test('waits for a created refresh task independently from its initiating UI claim', () => {
        expect(backendQuotaHookSource).toContain('const terminalTask = await waitForQuotaRefreshTask(initialTask, {')
        expect(backendQuotaHookSource).toContain('if (isUIClaimCurrent()) {')
        expect(backendQuotaHookSource).toContain('await pollLatest()')
    })

    test('uses stable metadata IDs and wraps complete reset expiry values', () => {
        expect(credentialCardSource).toContain('fields?: CredentialField[]')
        expect(credentialCardSource).toContain('key={field.id}')
        expect(credentialCardSource).toContain('data-field-id={field.id}')
        expect(credentialCardSource).toContain('field.wrap ? styles.fieldValueWrap')
        expect(vendorSectionSource).toContain('id: `reset-credit-expiry-${creditIdentity}-${index}`')
        expect(vendorSectionSource).toContain('formatCodexResetCreditExpiry(credit, i18n.language, t)')
        expect(vendorSectionSource).toContain('wrap: true')
        expect(vendorSectionSource).not.toContain('formatShanghaiDateTime')
        expect(credentialCardStyles).toContain('.fieldValueWrap')
        expect(credentialCardStyles).toContain('white-space: normal')
        expect(credentialCardStyles).toContain('overflow-wrap: anywhere')
    })

    test('projects optional Codex account credits without manufacturing a balance', () => {
        expect(backendQuotaHookSource).toContain('normalizeCodexAccountCredits(d.credits)')
        expect(backendQuotaHookSource).toContain('creditBalance: accountCredits.balance')
        expect(backendQuotaHookSource).toContain('creditsUnlimited: accountCredits.unlimited')
        expect(credentialQuotaHookSource).toContain('creditBalance: codex.creditBalance')
        expect(credentialQuotaHookSource).toContain('creditsUnlimited: codex.creditsUnlimited')
        expect(vendorSectionSource).toContain('quotaCreditsUnlimited === true ||')
        expect(vendorSectionSource).toContain("id: 'codex-credit-balance'")
        expect(vendorSectionSource).toContain("quotaCreditsUnlimited ? t('codex_quota.credit_unlimited')")
        for (const locale of ['en', 'ru', 'zh-CN', 'zh-TW'] as const) {
            const messages = translations[locale]
            expect(messages.codex_quota.credit_balance_label).toBeTruthy()
            expect(messages.codex_quota.credit_unlimited).toBeTruthy()
        }
    })

    test('preserves X Premium+ names and classifies the current card badge as premium', () => {
        const formatPlanLabel = sourceCallback<(plan: string, t: typeof i18n.t, provider: string) => string>(
            'components/credentials/VendorSection.tsx',
            'formatPlanLabel',
            { normalizePlanType }
        )
        const premiumPlans = sourceInitializer<Set<string>>(
            'components/credentials/VendorSection.tsx',
            'PREMIUM_CODEX_PLAN_TYPES',
            {}
        )
        for (const plan of ['X Premium+', 'XPremiumPlus', '  X-Premium-Plus  ']) {
            const key = normalizePlanType(plan)
            expect(key).toBe('xpremiumplus')
            const label = formatPlanLabel(plan, i18n.getFixedT('en'), 'xai')
            expect(label).toBe('X Premium+')
            const premium = sourceInitializer<boolean>('components/credentials/VendorSection.tsx', 'isPremiumPlan', {
                key,
                quotaPremium: undefined,
                PREMIUM_CODEX_PLAN_TYPES: premiumPlans,
                planLabelProvider: 'xai',
            })
            expect(premium).toBe(true)
            const markup = renderToStaticMarkup(
                createElement(CredentialCard, {
                    category: 'auth-file',
                    title: 'xAI fixture',
                    controlLabel: 'xAI fixture-index',
                    badge: { label, premium },
                    disableControls: true,
                })
            )
            expect(markup).toContain('X Premium+')
        }
        // noinspection SpellCheckingInspection
        expect(normalizePlanType('X Premium')).toBe(
            // cspell:disable-next-line
            'xpremium'
        )
        // noinspection SpellCheckingInspection
        expect(normalizePlanType('X Premium Future')).toBe(
            // cspell:disable-next-line
            'xpremiumfuture'
        )
    })

    test('shows only the confirmed Codex Business Premium entitlement as premium', () => {
        expect(normalizePlanType('  SELF_SERVE_BUSINESS_PROLITE  ')).toBe('business_premium')
        expect(normalizePlanType('self_serve_business_usage_based')).not.toBe('business_premium')
        expect(normalizePlanType('self_serve_business_prolite_future')).not.toBe('business_premium')
        expect(vendorSectionSource).toContain('const translated = t(`codex_quota.plan_${normalized}`')
        expect(vendorSectionSource).toContain('formatPlanLabel(displayedQuotaPlanType, t, planLabelProvider)')
        for (const locale of ['en', 'ru', 'zh-CN', 'zh-TW'] as const) {
            const messages = translations[locale]
            expect(messages.codex_quota.plan_prolite).toBe('Pro 100')
            expect(messages.codex_quota.plan_pro).toBe('Pro 200')
            expect(messages.codex_quota.plan_business_premium).toContain('Business Premium')
        }
    })

    test('shows known xAI prepaid balance in the credential metadata', () => {
        expectSourceToContain(credentialQuotaHookSource, 'prepaidBalance: billing && billing.prepaidBalance !== null')
        expect(vendorSectionSource).toContain("quotaKey.startsWith('xai::') && quotaPrepaidBalance")
        expect(vendorSectionSource).toContain("id: 'xai-prepaid-balance'")
        expect(vendorSectionSource).toContain("label: t('xai_quota.prepaid')")
        expect(vendorSectionSource).toContain('value: quotaPrepaidBalance')
        for (const locale of ['en', 'ru', 'zh-CN', 'zh-TW'] as const) {
            const messages = translations[locale]
            expect(messages.xai_quota.prepaid).toBeTruthy()
        }
    })

    test('scopes reset progress to its card and blocks resets during sign-in renewal', () => {
        const file = { name: 'shared.json', disabled: false }
        const tokenRefreshRequest = { generation: 7, target: { name: file.name, auth_index: 'codex-a' } }
        for (const [authIndex, resetting] of [
            ['codex-a', true],
            ['codex-b', false],
        ] as const) {
            const scope = {
                file,
                authIndex,
                tokenRefreshRequest,
                authGeneration: 7,
                quotaResetGeneration: resetting ? 7 : null,
            }
            const tokenRefreshBusy = sourceInitializer<boolean>(
                'components/credentials/VendorSection.tsx',
                'tokenRefreshBusy',
                scope
            )
            const quotaResetting = sourceInitializer<boolean>(
                'components/credentials/VendorSection.tsx',
                'quotaResetting',
                scope
            )
            expect(tokenRefreshBusy).toBe(true)
            expect(quotaResetting).toBe(resetting)
            const state = sourceInitializer<{
                isResetting: boolean
                onReset: () => void
                disabled: boolean
                title: string
            }>('components/credentials/VendorSection.tsx', 'quotaResetState', {
                ...scope,
                tokenRefreshBusy,
                quotaResetting,
                accountDisabled: false,
                cleanupPending: false,
                handleResetQuota: () => {},
                t: i18n.getFixedT('en'),
                resetAvailability: 'available',
                effectiveQuotaFreshness: 'fresh',
                codexResetCreditAvailabilityMessage: () => null,
            })
            expect(state.disabled).toBe(true)
            expect(state.isResetting).toBe(resetting)
            const html = renderToStaticMarkup(
                createElement(CredentialCard, {
                    category: 'auth-file',
                    title: file.name,
                    controlLabel: authIndex,
                    quotaResetState: state,
                })
            )
            expect(html).toContain('disabled=""')
            expect(html.includes('loading-spinner')).toBe(resetting)
        }
    })

    test('wraps long quota metadata instead of forcing the credential card wider', () => {
        const quotaMeta = credentialCardStyles.match(/\.quotaMeta\s*\{(?<body>[^}]*)}/)?.[1] ?? ''
        expect(quotaMeta).toContain('white-space: normal')
        expect(quotaMeta).toContain('flex: 0 1 auto')
        expect(quotaMeta).toContain('min-width: 0')
        expect(quotaMeta).toContain('overflow-wrap: anywhere')
    })

    test('formats reset expiry instants with the same effective timezone as logs', () => {
        const originalTimezone = useTimezoneStore.getState().timezone
        const instant = new Date('2026-09-08T17:34:56Z')
        const locale = 'en-CA'
        const baseOptions: Intl.DateTimeFormatOptions = {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
        }
        try {
            useTimezoneStore.setState({ timezone: 'UTC' })
            expect(formatDateTime(instant, locale)).toBe(
                instant.toLocaleString(locale, { ...baseOptions, timeZone: 'UTC' })
            )

            useTimezoneStore.setState({ timezone: 'America/Los_Angeles' })
            expect(formatDateTime(instant, locale)).toBe(
                instant.toLocaleString(locale, { ...baseOptions, timeZone: 'America/Los_Angeles' })
            )

            useTimezoneStore.setState({ timezone: '' })
            expect(formatDateTime(instant, locale)).toBe(instant.toLocaleString(locale, baseOptions))
        } finally {
            useTimezoneStore.setState({ timezone: originalTimezone })
        }
    })
})

test('Google AI Ultra validates a single monthly allowance without turning unavailable data into zero', () => {
    const reset = '2099-01-07T11:12:13.123456789+03:00'
    const resetAtMs = Date.parse('2099-01-07T08:12:13.123Z')
    expect(mapGoogleUltra({ remainingPercentage: 99.9, resetTime: reset, modelUsages: [{}] })).toEqual({
        status: 'success',
        remainingPercentage: 99.9,
        resetAtMs,
    })
    expect(mapGoogleUltra({ remaining_percentage: 0 })).toMatchObject({ remainingPercentage: 0, resetAtMs: null })
    expect(mapGoogleUltra({ reset_time: reset })).toMatchObject({ remainingPercentage: 0, resetAtMs })
    const expired = mapGoogleUltra({ remaining_percentage: 42, reset_time: '2024-02-29T00:00:00Z' })
    expect(projectQuotaProgress(expired.remainingPercentage, expired.resetAtMs, NOW).percent).toBeNull()
    for (const data of [
        null,
        {},
        { remainingPercentage: null },
        { remainingPercentage: '0', resetTime: reset },
        { remainingPercentage: NaN },
        { remainingPercentage: -1 },
        { remainingPercentage: 101 },
        { resetTime: '2026-02-30T09:01:00Z' },
        { resetTime: '2026' },
        { resetTime: 'invalid', remainingPercentage: 9 },
        { resetTime: '0001-01-01T00:00:00Z' },
        { resetTime: reset, reset_time: reset },
        { remainingPercentage: 3, remaining_percentage: 9 },
    ]) {
        expect(() => mapGoogleUltra(data)).toThrow()
    }
})

test('Google AI Ultra cache drives the credential card and clears with the bound subject', async () => {
    const fileName = 'google-ultra-monthly.json'
    const key = `google-ultra::${fileName}`
    const previous = useQuotaStore.getState()
    const initial = useQuotaStore.getInitialState()
    const saved = initial.googleUltraQuota
    const locale = i18n.language
    const authGeneration = 17
    const claim = captureQuotaRequestClaim(authGeneration)
    const payload = mapGoogleUltra({ remaining_percentage: 42.125 })
    const entry: QuotaEntry = {
        type: 'google-ultra',
        file_name: fileName,
        generation: 1,
        state_revision: 1,
        status: 'success',
        freshness: 'fresh',
        last_refresh: null,
        next_refresh: null,
        failure_count: 0,
    }
    const snapshot = {
        key,
        metadata: quotaMetadataFromEntry(fileName, entry),
        payload: { provider: 'google-ultra' as const, value: payload },
    }
    const Card = () =>
        createElement(CredentialCard, {
            category: 'auth-file',
            title: fileName,
            controlLabel: fileName,
            quotaItems: useCredentialQuota('google-ultra', fileName).items,
        })
    try {
        expect(commitQuotaSnapshot(claim, authGeneration, snapshot)).toBe('committed')
        initial.googleUltraQuota = useQuotaStore.getState().googleUltraQuota
        for (const language of ['en', 'zh-CN', 'zh-TW', 'ru']) {
            await i18n.changeLanguage(language)
            const html = renderToStaticMarkup(createElement(Card))
            expect(html).toContain(i18n.t('credentials.quota_window_monthly'))
            expect(html).toContain(i18n.t('credentials.quota_remaining_value', { percent: 42.13 }))
        }
        useQuotaStore.getState().clearQuotaSubjects([key])
        expect(useQuotaStore.getState().googleUltraQuota[key]).toBeUndefined()
        expect(commitQuotaSnapshot(claim, authGeneration, snapshot)).toBe('stale_subject')
    } finally {
        initial.googleUltraQuota = saved
        useQuotaStore.setState(previous, true)
        await i18n.changeLanguage(locale)
    }
})

import { matchesQuotaFilter } from '@/components/credentials/authFileListLogic'
import { CredentialCard } from '@/components/credentials/CredentialCard'
import { quotaRefreshSkipKey, waitForQuotaRefreshTask } from '@/components/credentials/hooks/quotaRefreshTask'
import { quotaMetadataFromEntry } from '@/components/credentials/hooks/useBackendQuotaRegistration'
import i18n from '@/i18n'
import type { QuotaRefreshTask } from '@/services/api/quota'
import type { QuotaCacheMetadata, QuotaObservation } from '@/types/quota'
import { quotaWindowTrend } from '@/utils/quota/history'
import { parseXaiQuotaPayload } from '@/utils/quota/xaiBilling'
import { HOUR_MS, MINUTE_MS } from '@/utils/time/durations'
import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const now = Date.parse('2098-03-15T12:00:00Z')
const date = (ms: number) => new Date(ms).toISOString()
const windowId = 'five-hour'
const point = (at: number, remaining: number, reset = now + HOUR_MS): QuotaObservation => ({
    at: date(at),
    windows: { [windowId]: { remaining, reset_at_ms: reset } },
})
const metadata = (history: QuotaObservation[]): QuotaCacheMetadata =>
    quotaMetadataFromEntry('account.json', {
        type: 'claude',
        file_name: 'account.json',
        generation: 1,
        state_revision: 2,
        last_success_at: date(now),
        last_refresh: date(now),
        next_refresh: date(now + 10 * MINUTE_MS),
        status: 'success',
        freshness: 'fresh',
        failure_count: 0,
        history,
    })

test('quota pace stays in one observed cycle and never treats a gap or refill as consumption', () => {
    const first = point(now - HOUR_MS, 35)
    const latest = point(now, 5)
    const trend = (points: QuotaObservation[]) => quotaWindowTrend(metadata(points), windowId, now)
    expect(trend([first, latest])).toMatchObject({ low: true, pace: 30 })
    expect(trend([latest])).not.toBeNull()
    for (const previous of [
        point(now - HOUR_MS, 30, now + 2 * HOUR_MS),
        point(now - HOUR_MS, 0),
        { at: first.at, windows: {} },
        point(now - 100, 50),
    ]) {
        expect(trend([previous, latest])?.pace).toBeUndefined()
    }
    expect(trend([first, { ...latest, break: true }])?.pace).toBeUndefined()
    expect(trend([point(now - HOUR_MS, 2), point(now, 90)])?.recovered).toBe(true)
    expect(trend([point(now - HOUR_MS, 100), point(now, 100, now + 2 * HOUR_MS)])?.idle).toBe(true)
    expect(trend([point(now - HOUR_MS, 100, 0), point(now, 75, 0)])?.pace).toBeUndefined()
})

test('quota filters distinguish a failed first attempt, retained stale data, low balances and enabled sign-ins', () => {
    const file = { name: 'account.json', type: 'claude' }
    const meta = metadata([point(now, 5)])
    const entries = { 'claude::account.json': meta }
    const matches = (filter: Parameters<typeof matchesQuotaFilter>[1], at = now) =>
        matchesQuotaFilter(file, filter, entries, at)
    expect(matches('low')).toBe(true)
    expect(matches('stale')).toBe(false)
    expect(matches('due', now + 10 * MINUTE_MS)).toBe(true)
    meta.freshness = 'stale'
    meta.status = 'error'
    expect(matches('stale')).toBe(true)
    expect(matches('failed')).toBe(true)
    expect(matches('low')).toBe(false)
    meta.lastSuccessAt = null
    expect(matches('missing')).toBe(false)
    expect(matches('due')).toBe(true)
    meta.lastRefreshAt = null
    meta.status = 'idle'
    expect(matches('missing')).toBe(true)
    expect(matchesQuotaFilter({ ...file, requiresSignIn: true }, 'relogin', entries, now)).toBe(true)
    expect(matchesQuotaFilter({ ...file, requiresSignIn: true, disabled: true }, 'relogin', entries, now)).toBe(false)
})

test('a denied or rate-limited quota query retains previous readings and separates all three times', () => {
    for (const issue of ['access_denied', 'rate_limited'] as const) {
        const meta = metadata([point(now - HOUR_MS, 65), point(now, 35)])
        meta.queryIssue = issue
        meta.status = 'error'
        meta.freshness = 'stale'
        meta.retryAt = date(now + HOUR_MS)
        const html = renderToStaticMarkup(
            createElement(CredentialCard, {
                category: 'auth-file',
                title: 'fixture.json',
                controlLabel: 'test',
                quotaMetadata: meta,
                quotaFreshness: 'stale',
                quotaError: 'failed',
                quotaItems: [{ id: windowId, model: 'Retained quota', percent: 35 }],
                refreshState: {
                    status: 'error',
                    lastRefreshTime: new Date(now + 5 * MINUTE_MS),
                    nextRefreshTime: null,
                    isRefreshing: false,
                    autoRefreshEnabled: false,
                    onRefresh: () => {},
                },
            })
        )
        for (const key of [issue, 'last_success', 'last_attempt', 'retry_at', 'history']) {
            expect(html).toContain(i18n.t(`quota_tools.${key}`))
        }
        expect(html).not.toContain(i18n.t('credentials.quota_status_banned'))
        expect(html).toContain('65%')
        expect(html).toContain('Retained quota')
    }
})

test('unified xAI cannot inherit a previously merged monthly balance while traditional billing remains intact', () => {
    const normalized = {
        weekly: { period_type: 'weekly', period_end: '2098-04-01T00:00:00Z' },
        monthly: { period_type: 'monthly', usage_percent: 110 },
        monthly_limit: 599,
        used: 689,
        remaining: 0,
    }
    const parse = (unified: boolean) =>
        parseXaiQuotaPayload({ schema_version: 1, normalized, billing: { config: { isUnifiedBillingUser: unified } } })
            ?.billing
    expect(parse(true)).toMatchObject({
        periodType: 'weekly',
        usagePercent: null,
        monthlyLimit: null,
        used: null,
        remaining: null,
        usedPercent: null,
    })
    expect(parse(false)).toMatchObject({
        periodType: 'weekly',
        usagePercent: null,
        monthlyLimit: 599,
        used: 689,
        remaining: 0,
        usedPercent: 110,
    })
})

test('hidden quota task observation pauses polling without cancelling the backend task', async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
    const visibility = { hidden: true }
    let elapsed = 0
    const task = { id: 'synthetic', status: 'running', targets: [] } as unknown as QuotaRefreshTask
    try {
        Object.defineProperty(globalThis, 'document', { value: visibility, configurable: true })
        const terminal = await waitForQuotaRefreshTask(task, {
            now: () => elapsed,
            timeoutMs: 500,
            wait: async ms => {
                elapsed += ms
                visibility.hidden = false
            },
            fetchTask: async id => {
                expect(visibility.hidden).toBe(false)
                expect(id).toBe(task.id)
                return { ...task, status: 'succeeded' }
            },
        })
        expect(terminal.status).toBe('succeeded')
    } finally {
        if (original) {
            Object.defineProperty(globalThis, 'document', original)
        } else {
            Reflect.deleteProperty(globalThis, 'document')
        }
    }
})

test('quota refresh displays the same localized skip reason in notifications and task details', () => {
    expect(quotaRefreshSkipKey('credential not found')).toBe('quota_tools.skip_missing')
    for (const issue of [
        'disabled',
        'banned',
        'quota_exceeded',
        'credential_restricted',
        'rate_limited',
        'access_denied',
        'unauthorized',
    ]) {
        expect(quotaRefreshSkipKey(issue)).toBe(`quota_tools.skip_${issue}`)
        expect(i18n.exists(quotaRefreshSkipKey(issue))).toBe(true)
    }
    expect(quotaRefreshSkipKey('unrecognized')).toBe('quota_tools.skip_restricted')
})

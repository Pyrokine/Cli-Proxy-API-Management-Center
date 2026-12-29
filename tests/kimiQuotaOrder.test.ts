import { buildKimiQuotaRows } from '@/utils/quota/builders'
import { MINUTE_MS } from '@/utils/time/durations'
import { describe, expect, test } from 'bun:test'

describe('Kimi quota rows', () => {
    test('keeps the provider limit before the weekly summary', () => {
        const rows = buildKimiQuotaRows(
            {
                usage: { used: 1, limit: 100, resetIn: 7 * 24 * 3600 },
                limits: [
                    {
                        detail: { used: 2, limit: 100, resetIn: 5 * 3600 },
                        window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' },
                    },
                ],
            },
            1_000_000
        )

        expect(rows.map(({ id }) => id)).toEqual(['limit-0', 'summary'])
        expect(rows[0]?.labelParams).toEqual({ duration: '5h' })
        expect(rows[0]?.periodHours).toBe(5)
        expect(rows[1]?.periodHours).toBe(7 * 24)
    })

    test('ignores unusable window data and falls back to readable legacy usage', () => {
        const limits = [
            { detail: { limit: 100, used: 'unknown' } },
            { detail: { limit: 100, used: -1 } },
            { detail: { limit: 0, used: 0 } },
            { detail: { limit: 100, remaining: 101 } },
        ]
        expect(buildKimiQuotaRows({ limits })).toEqual([])
        expect(buildKimiQuotaRows({ limits, usages: [{ id: 'legacy', limit: 100, used: 50 }] })).toMatchObject([
            { id: 'legacy', limit: 100, used: 50 },
        ])
    })

    test('keeps explicit zero and over-limit usage and derives usage from a known remainder', () => {
        const rows = buildKimiQuotaRows({
            limits: [
                { limit: 100, used: 0, remaining: 75 },
                { limit: 100, used: 120 },
                { limit: 100, used: 'unknown', remaining: 0 },
                { limit: 100, used: -1, remaining: 75 },
                { limit: 100, remaining: -20 },
            ],
            usages: [{ id: 'legacy', limit: 100, used: 50 }],
        })
        expect(rows.map(({ id, used }) => [id, used])).toEqual([
            ['limit-0', 0],
            ['limit-1', 120],
            ['limit-2', 100],
            ['limit-3', 25],
            ['limit-4', 120],
        ])
    })

    test('prefers valid absolute and relative renewal values over unparseable text', () => {
        const now = Date.parse('2099-10-21T23:55:00Z')
        const resetAt = '2099-10-22T00:00:00Z'
        const limits = [
            { reset_at: 'pending', resetAt, resetIn: 60 },
            { reset_at: 'pending', reset_in: 'later', resetIn: 60 },
            { reset_at: 'pending', reset_in: 'later', reset_hint: 'fallback' },
            { reset_in: 'later', reset_hint: 'fallback' },
        ].map(reset => ({ limit: 100, used: 0, ...reset }))

        const rows = buildKimiQuotaRows({ limits }, now)
        expect(rows.map(({ resetAtMs, resetHint }) => [resetAtMs, resetHint])).toEqual([
            [Date.parse(resetAt), '5m'],
            [now + MINUTE_MS, '1m'],
            [null, 'pending'],
            [null, 'later'],
        ])
        expect(buildKimiQuotaRows({ limits }, null).map(({ resetAtMs, resetHint }) => [resetAtMs, resetHint])).toEqual([
            [Date.parse(resetAt), undefined],
            [null, 'pending'],
            [null, 'pending'],
            [null, 'fallback'],
        ])
    })

    test('shows the monthly total from cached usage when a weekly bucket is absent', () => {
        const rows = buildKimiQuotaRows({
            limits: [
                {
                    detail: { used: 5, limit: 100 },
                    window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' },
                },
            ],
            usages: {
                limit_month_total: {
                    used_ratio: 0.2529,
                    reset_time: '2099-10-22T00:00:00Z',
                },
            },
        })
        expect(rows.map(({ id }) => id)).toEqual(['limit-0', 'monthly'])
        expect(rows[1]).toMatchObject({
            labelKey: 'kimi_quota.monthly_limit',
            used: 25,
            limit: 100,
            resetAtMs: Date.parse('2099-10-22T00:00:00Z'),
            periodHours: 720,
        })
    })

    test('keeps cached rows unchanged when the monthly ratio is absent or invalid', () => {
        const root = { usage: { used: 97, limit: 100 } }
        expect(buildKimiQuotaRows({ ...root, usages: {} }).map(({ id }) => id)).toEqual(['summary'])
        expect(
            buildKimiQuotaRows({ ...root, usages: { limit_month_total: { used_ratio: null } } }).map(({ id }) => id)
        ).toEqual(['summary'])
        expect(
            buildKimiQuotaRows({ ...root, usages: { limit_month_total: { used_ratio: -0.3 } } }).map(({ id }) => id)
        ).toEqual(['summary'])
    })

    test('supports week windows and readable multi-day reset durations', () => {
        const rows = buildKimiQuotaRows(
            {
                limits: [
                    {
                        detail: { used: 2, limit: 100, resetIn: 132 * 3600 },
                        window: { duration: 2, timeUnit: 'TIME_UNIT_WEEK' },
                    },
                ],
            },
            1_000_000
        )

        expect(rows[0]?.labelParams).toEqual({ duration: '2w' })
        expect(rows[0]?.periodHours).toBe(2 * 7 * 24)
        expect(rows[0]?.resetHint).toBe('5d 12h')
    })
})

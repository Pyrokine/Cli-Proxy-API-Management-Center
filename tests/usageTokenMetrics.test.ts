import type { SummaryTimePoint, SummaryTokens, UsageSummary } from '@/services/api/usage'

import { buildChartDataFromSummary, buildTokenBreakdownChartData, resolveUsageTokenMetrics } from '@/utils/usage'
import { summaryToApiKeyStats, summaryToModelStats } from '@/utils/usage/summaryHelpers'
import { describe, expect, test } from 'bun:test'

describe('canonical usage token metrics', () => {
    test('both tables distinguish legacy token numbers, zero and missing totals', () => {
        const rows = {
            legacy: { tokens: 51_868_789_321 },
            zero: { tokens: { total: 0 } },
            missing: { tokens: {} },
        } as unknown as UsageSummary['by_model']
        for (const stats of [summaryToModelStats(rows), summaryToApiKeyStats(rows)]) {
            expect(stats.map(row => row.tokens)).toEqual([51_868_789_321, 0, null])
        }
    })

    test('uses canonical cache buckets without double-counting totals or cache hits', () => {
        expect(
            resolveUsageTokenMetrics({
                input_tokens: 100,
                output_tokens: 20,
                reasoning_tokens: 15,
                cached_tokens: 999,
                cache_read_tokens: 30,
                cache_write_tokens: 10,
            })
        ).toEqual({
            inputTokens: 100,
            outputTokens: 20,
            reasoningTokens: 15,
            cachedTokens: 40,
            cacheReadTokens: 30,
            cacheWriteTokens: 10,
            cacheHitTokens: 30,
            totalTokens: 120,
        })
    })

    test('preserves an explicit total while treating reasoning as an output subset', () => {
        expect(
            resolveUsageTokenMetrics({
                input_tokens: 80,
                output_tokens: 40,
                reasoning_tokens: 25,
                total_tokens: 120,
            })
        ).toMatchObject({
            reasoningTokens: 25,
            totalTokens: 120,
        })
    })

    test('keeps legacy cache fields compatible without adding them to the total', () => {
        expect(
            resolveUsageTokenMetrics({
                input_tokens: '50',
                output_tokens: '10',
                cached_tokens: '12',
                cache_tokens: '15',
            })
        ).toEqual({
            inputTokens: 50,
            outputTokens: 10,
            reasoningTokens: null,
            cachedTokens: 15,
            cacheReadTokens: null,
            cacheWriteTokens: null,
            cacheHitTokens: 15,
            totalTokens: 60,
        })
    })

    test('uses the reference amount even when the compatibility cost flag is false', () => {
        const tokens = {
            input: 10,
            output: 2,
            cached: 0,
            reasoning: 0,
            total: 12,
        }
        const summary: UsageSummary = {
            period: { from: '2026-09-01T00:00:00Z', to: '2026-09-01T01:00:00Z' },
            totals: { requests: 1, success: 1, failure: 0, tokens, cost: 0.0047 },
            by_model: {},
            by_credential: {},
            by_api_key: {},
            time_series: [
                {
                    time: '2026-09-01T00:00:00Z',
                    requests: 1,
                    success: 1,
                    failure: 0,
                    tokens,
                    cost: 0.0047,
                    has_cost: false,
                },
            ],
            time_series_by_model: {},
            time_series_by_credential: {},
            time_series_by_api_key: {},
        }

        expect(buildChartDataFromSummary(summary, 'cost').datasets[0]?.data).toEqual([0.0047])
    })

    test('uses the query bucket at midnight and keeps local minute offsets', () => {
        const summary = {
            time_series: [{ time: '2026-09-01T00:00:00Z', requests: 2 }],
        } as UsageSummary
        const hourly = buildChartDataFromSummary(summary, 'requests', 'total', undefined, {
            granularity: 'hourly',
            timeZone: 'UTC',
            totalLabel: '全部模型',
        })
        expect(hourly.labels).toEqual(['09-01 00:00'])
        expect(hourly.datasets[0]).toMatchObject({ id: 'total', label: '全部模型', data: [2] })
        expect(
            buildChartDataFromSummary(summary, 'requests', 'total', undefined, { timeZone: 'Asia/Kolkata' }).labels
        ).toEqual(['09-01 05:30'])
        const daily = {
            period: { from: '2026-09-01', to: '2026-09-02', granularity: 'daily' as const },
            time_series: [{ time: '2026-09-01T05:30:00+05:30', requests: 2 }],
        } as UsageSummary
        expect(
            buildTokenBreakdownChartData(
                daily,
                { input: 'In', output: 'Out', cached: 'Cache', reasoning: 'Reason' },
                'UTC'
            ).labels
        ).toEqual(['2026-09-01'])
    })
})

describe('request and cache read trends from preaggregated summaries', () => {
    const point = (
        day: number,
        success: number,
        failure: number,
        tokens: Partial<SummaryTokens>
    ): SummaryTimePoint => ({
        time: `2026-12-${10 + day}T00:00:00Z`,
        requests: success + failure,
        success,
        failure,
        cost: 0,
        has_cost: false,
        tokens: { input: 300, output: 20, cached: 160, cache_write: 80, reasoning: 0, total: 320, ...tokens },
    })
    const paired = point(0, 1, 3, { cache_read: 80, cache_hit: { input_tokens: 50, cache_read_tokens: 20 } })
    const legacy = point(1, 8, 0, { cache_read: 30 })
    const reportedZero = point(2, 0, 2, { cache_read: 0, cache_hit: { input_tokens: 3, cache_read_tokens: 0 } })
    const legacyZero = point(3, 1, 0, { cache_read: 0 })
    const combinedOnly = point(4, 1, 0, {})
    const empty = point(5, 0, 0, { total: 0 })
    const groups = { first: [paired, reportedZero], second: [legacy, legacyZero, combinedOnly] }
    const summary: UsageSummary = {
        period: { from: paired.time, to: empty.time },
        totals: paired,
        by_model: {},
        by_credential: {},
        by_api_key: {},
        time_series: [paired, legacy, reportedZero, legacyZero, combinedOnly, empty],
        time_series_by_model: groups,
        time_series_by_credential: groups,
        time_series_by_api_key: groups,
    }

    test('pairs quantities with same-bucket rates and distinguishes missing samples from zero', () => {
        const missingStatus: Partial<SummaryTimePoint> = { ...combinedOnly }
        delete missingStatus.failure
        const incomplete = {
            ...summary,
            time_series: [paired, legacy, reportedZero, legacyZero, missingStatus, empty],
        } as UsageSummary
        for (const granularity of ['hourly', 'daily'] as const) {
            const options = { timeZone: 'Asia/Kolkata', granularity }
            const requests = buildChartDataFromSummary(incomplete, 'requests', 'total', undefined, options)
            const tokens = buildChartDataFromSummary(summary, 'tokens', 'total', undefined, options)
            const cost = buildChartDataFromSummary(summary, 'cost', 'total', undefined, options)
            expect(requests.labels).toEqual(tokens.labels)
            expect(requests.labels).toEqual(cost.labels)
            expect(requests.labels[0]).toBe(granularity === 'hourly' ? '12-10 05:30' : '2026-12-10')
            expect(requests.datasets[0]).toMatchObject({
                data: [4, 8, 2, 1, 1, null],
                comparison: { data: [1, 8, 0, 1, null, null], rates: [0.25, 1, 0, 1, null, null] },
            })
            expect(tokens.datasets[0]).toMatchObject({
                data: [320, 320, 320, 320, 320, null],
                comparison: { data: [80, 30, 0, null, null, null], rates: [0.4, null, 0, null, null, null] },
            })
            expect(cost.datasets[0].data).toEqual([0, 0, 0, 0, 0, null])
        }
    })

    test('unpriced groups leave gaps while zero-priced groups keep zero even with the same alias', () => {
        const count = (requests: number) => ({ requests, tokens: 0 })
        const stats = (unpriced: number) => ({
            ...paired,
            cost_coverage: { complete: count(4 - unpriced), partial: count(0), unpriced: count(unpriced) },
        })
        const grouped = {
            ...summary,
            by_model: { first: stats(4), second: stats(0) },
            by_api_key: { first: stats(4), second: stats(0) },
        }
        const selectedGroups = ['first', 'second'].map(summaryKey => ({ id: summaryKey, summaryKey, label: 'Shared' }))
        for (const dimension of ['model', 'api_key'] as const) {
            const [missing, free] = buildChartDataFromSummary(
                grouped,
                'cost',
                dimension,
                {},
                { selectedGroups }
            ).datasets
            expect(missing.unpriced).toBe(true)
            expect(missing.data.every(value => value === null)).toBe(true)
            expect(free.unpriced).toBeFalsy()
            expect(free.data).toEqual([null, 0, null, 0, 0, null])
            const requests = buildChartDataFromSummary(grouped, 'requests', dimension, {}, { selectedGroups })
            expect(requests.datasets[0].data).toContain(4)
        }
    })

    test('uses the same bucket grid for groups and keeps a group’s color when it is selected alone', () => {
        const aliases = { first: 'Alpha', second: 'Beta' }
        for (const dimension of ['model', 'credential', 'api_key'] as const) {
            const requests = buildChartDataFromSummary(summary, 'requests', dimension, aliases)
            const tokens = buildChartDataFromSummary(summary, 'tokens', dimension, aliases)
            const oneGroup = { ...summary, [`time_series_by_${dimension}`]: { first: groups.first } }
            const selected = buildChartDataFromSummary(oneGroup, 'requests', dimension, { first: 'Renamed' })
            const requested = requests.datasets.find(dataset => dataset.id === 'first')!
            const tokenCount = tokens.datasets.find(dataset => dataset.id === 'first')!
            expect(requests.labels).toEqual(tokens.labels)
            expect(selected.labels).toEqual(requests.labels)
            expect(selected.datasets[0].borderColor).toBe(requested.borderColor)
            expect(requested.borderColor).not.toBe('#8b8680')
            expect(tokenCount.borderColor).toBe(requested.borderColor)
            expect(requested).toMatchObject({
                data: [4, null, 2, null, null, null],
                comparison: { data: [1, null, 0, null, null, null], rates: [0.25, null, 0, null, null, null] },
            })
            expect(tokenCount).toMatchObject({
                data: [320, null, 320, null, null, null],
                comparison: { data: [80, null, 0, null, null, null], rates: [0.4, null, 0, null, null, null] },
            })
        }
    })
})

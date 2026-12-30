import i18n from '@/i18n'
import { apiClient } from '@/services/api/client'
import { usageApi, type UsagePerformance } from '@/services/api/usage'
import { buildPerformanceSeries } from '@/utils/usage/performance'
import { describe, expect, spyOn, test } from 'bun:test'
import assert from 'node:assert/strict'

const performance: UsagePerformance = {
    available: true,
    period: { from: '2026-12-01T00:00:00Z', to: '2026-12-01T03:00:00Z', granularity: 'hourly' },
    buckets: [
        {
            start: '2026-12-01T00:00:00Z',
            end: '2026-12-01T01:00:00Z',
            throughput: { mean: 41.2, p50: 39.8, p95: 58.1, p99: 62.4, count: 21 },
            ttft: { mean: 812.4, p50: 740, p95: 1500, p99: 2100, count: 20 },
            duration: { mean: 4321, p50: 4000, p95: 7000, p99: 9000, count: 19 },
        },
        {
            start: '2026-12-01T01:00:00Z',
            end: '2026-12-01T02:00:00Z',
            throughput: { mean: null, p50: null, p95: null, p99: null, count: 0 },
            ttft: { mean: null, p50: null, p95: null, p99: null, count: 0 },
            duration: { mean: null, p50: null, p95: null, p99: null, count: 0 },
        },
        {
            start: '2026-12-01T02:00:00Z',
            end: '2026-12-01T03:00:00Z',
            throughput: { mean: 30.5, p50: 31.0, p95: 40.0, p99: 44.0, count: 3 },
            ttft: { mean: 600, p50: 610, p95: 700, p99: 800, count: 2 },
            duration: { mean: 3000, p50: 3100, p95: 3500, p99: 4000, count: 1 },
        },
    ],
}

describe('performance series', () => {
    test('keeps empty buckets as null and totals each metric sample count', () => {
        const series = buildPerformanceSeries(performance, 'throughput', 'mean', 'UTC')
        expect(series.labels).toEqual(['12-01 00:00', '12-01 01:00', '12-01 02:00'])
        expect(series.values).toEqual([41.2, null, 30.5])
        expect(series.counts).toEqual([21, 0, 3])
        expect(series.sampleCount).toBe(24)
    })

    test('switches the statistic without reordering buckets', () => {
        expect(buildPerformanceSeries(performance, 'throughput', 'p99', 'UTC').values).toEqual([62.4, null, 44.0])
        expect(buildPerformanceSeries(performance, 'ttft', 'p50', 'UTC').values).toEqual([740, null, 610])
        expect(buildPerformanceSeries(performance, 'ttft', 'p50', 'UTC').sampleCount).toBe(22)
        const duration = buildPerformanceSeries(performance, 'duration', 'mean', 'UTC')
        expect(duration.values).toEqual([4321, null, 3000])
        expect(duration.sampleCount).toBe(20)
    })

    test('aligns requested groups independently without borrowing the aggregate values', () => {
        const first = { ...performance.buckets[0], throughput: { mean: 6, p50: 4, p95: 9, p99: 10, count: 2 } }
        const last = {
            ...performance.buckets[2],
            ttft: { ...performance.buckets[2].ttft, p95: 800 },
            throughput: { mean: null, p50: null, p95: null, p99: null, count: 0 },
        }
        const grouped: UsagePerformance = {
            ...performance,
            group_by: 'model',
            groups: { first: [last, first], outsideSelection: [performance.buckets[1]] },
        }
        const series = buildPerformanceSeries(grouped, 'throughput', 'p99', 'UTC', ['first', 'missing', 'constructor'])
        expect(series.labels).toEqual(['12-01 00:00', '12-01 01:00', '12-01 02:00'])
        expect(series.values).toEqual([62.4, null, 44])
        expect(series.groups).toEqual([
            { values: [10, null, null], counts: [2, 0, 0], sampleCount: 2 },
            { values: [null, null, null], counts: [0, 0, 0], sampleCount: 0 },
            { values: [null, null, null], counts: [0, 0, 0], sampleCount: 0 },
        ])
        expect(buildPerformanceSeries(grouped, 'ttft', 'p95', 'UTC', ['first']).groups?.[0].values).toEqual([
            1500,
            null,
            800,
        ])
    })

    test('missing payload yields an empty series', () => {
        expect(buildPerformanceSeries(null, 'throughput', 'mean', 'UTC')).toEqual({
            labels: [],
            values: [],
            counts: [],
            sampleCount: 0,
        })
    })
})

describe('performance API', () => {
    test('serializes the shared range, selections, identity and repeated filters', async () => {
        const grouped: UsagePerformance = {
            ...performance,
            group_by: 'api_key',
            groups: { 'key-a': [], '(none)': [] },
            speed_filters: ['ultrafast', 'fast'],
        }
        const get = spyOn(apiClient, 'get').mockResolvedValue(grouped)
        try {
            const result = await usageApi.getPerformance({
                from: '2026-12-01T00:00:00Z',
                to: '2026-12-02T00:00:00Z',
                granularity: 'daily',
                model: 'model-a',
                credential: 'credential-a',
                api_key: ['key-a', '(none)'],
                api_key_identity: 'canonical',
                group_by: 'api_key',
                speed: ['fast', 'ultrafast'],
            })
            expect(result).toBe(grouped)
            expect(get).toHaveBeenCalledTimes(1)
            const [path, config] = get.mock.calls[get.mock.calls.length - 1]
            const query = new URL(String(path), 'https://fixture.invalid').searchParams
            expect(String(path).startsWith('/usage/performance?')).toBe(true)
            expect(query.get('from')).toBe('2026-12-01T00:00:00Z')
            expect(query.get('to')).toBe('2026-12-02T00:00:00Z')
            expect(query.get('granularity')).toBe('daily')
            expect(query.get('model')).toBe('model-a')
            expect(query.get('credential')).toBe('credential-a')
            expect(query.getAll('api_key')).toEqual(['key-a', '(none)'])
            expect(query.get('api_key_identity')).toBe('canonical')
            expect(query.get('group_by')).toBe('api_key')
            expect(query.getAll('speed')).toEqual(['fast', 'ultrafast'])
            expect(config?.timeout).toBe(60 * 1000)
        } finally {
            get.mockRestore()
        }
    })

    test('both aggregate endpoints require echoes for every active request filter', async () => {
        const get = spyOn(apiClient, 'get')
        const params = { speed: ['standard', 'unknown'], requested_speed: ['fast'], status: 'success' } as const
        const echo = {
            speed_filters: ['unknown', 'standard'],
            requested_speed_filter: 'fast',
            status_filter: 'success',
        }
        try {
            for (const read of [usageApi.getPerformance, usageApi.getSummary]) {
                get.mockResolvedValue(echo)
                await read(params)
                const query = new URL(String(get.mock.calls[get.mock.calls.length - 1][0]), 'https://fixture.invalid')
                    .searchParams
                expect(query.getAll('speed')).toEqual(['standard', 'unknown'])
                expect(query.getAll('requested_speed')).toEqual(['fast'])
                expect(query.getAll('status')).toEqual(['success'])
                for (const invalid of [
                    {},
                    { ...echo, speed_filters: ['fast', 'unknown'] },
                    { ...echo, requested_speed_filter: 'standard' },
                    { ...echo, status_filter: undefined },
                    { ...echo, status_filter: 'failure' },
                ]) {
                    get.mockResolvedValue(invalid)
                    await assert.rejects(read(params))
                }
                get.mockResolvedValue({ speed_filter: 'fast', requested_speed_filters: ['flex', 'standard'] })
                await read({ speed: ['fast'], requested_speed: ['standard', 'flex'] })
            }
        } finally {
            get.mockRestore()
        }
    })

    test('distinguishes incomplete historical summaries from unrelated conflicts', async () => {
        const get = spyOn(apiClient, 'get')
        const conflict = Object.assign(new Error('unrelated'), { status: 409, data: { error: 'other' } })
        try {
            get.mockRejectedValue({ status: 409, data: { error: 'summary_precision_unavailable' } })
            await assert.rejects(usageApi.getSummary({ status: 'failure' }), {
                message: i18n.t('usage_stats.summary_precision_unavailable'),
            })
            get.mockRejectedValue(conflict)
            await assert.rejects(usageApi.getSummary(), error => error === conflict)
        } finally {
            get.mockRestore()
        }
    })

    test('omits empty filters and rejects a non-object payload', async () => {
        const get = spyOn(apiClient, 'get').mockResolvedValue(performance)
        try {
            await usageApi.getPerformance()
            expect(get.mock.calls[get.mock.calls.length - 1][0]).toBe('/usage/performance')
            get.mockResolvedValue(null)
            await assert.rejects(usageApi.getPerformance(), { message: 'Invalid usage performance response' })
            get.mockResolvedValue({ ...performance, group_by: 'model', groups: { first: {} } })
            await assert.rejects(usageApi.getPerformance({ group_by: 'model' }), {
                message: 'Invalid usage performance groups',
            })
        } finally {
            get.mockRestore()
        }
    })
})

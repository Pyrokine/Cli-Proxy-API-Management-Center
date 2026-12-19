import type { PerformanceBucket, PerformanceMetric, UsagePerformance } from '@/services/api/usage'
import { formatSummaryBucketLabel } from '@/utils/usage'

export const PERFORMANCE_STATS = ['mean', 'p50', 'p95', 'p99'] as const
export type PerformanceStat = (typeof PERFORMANCE_STATS)[number]

interface MetricSeries {
    values: Array<number | null>
    counts: number[]
    sampleCount: number
}

export interface PerformanceSeries extends MetricSeries {
    labels: string[]
    groups?: MetricSeries[]
}

/** Align sparse groups by bucket start, not array position or localized time. */
export function buildPerformanceSeries(
    performance: UsagePerformance | null | undefined,
    metric: PerformanceMetric,
    stat: PerformanceStat,
    timeZone?: string,
    groupKeys?: readonly string[]
): PerformanceSeries {
    const buckets = performance?.buckets ?? []
    const granularity = performance?.period?.granularity ?? 'hourly'
    const collect = (points: readonly (PerformanceBucket | undefined)[]): MetricSeries => {
        const counts = points.map(point => point?.[metric]?.count ?? 0)
        return {
            values: points.map((point, index) => {
                const value = point?.[metric]?.[stat]
                return counts[index] > 0 && typeof value === 'number' && Number.isFinite(value) ? value : null
            }),
            counts,
            sampleCount: counts.reduce((sum, count) => sum + count, 0),
        }
    }
    const series: PerformanceSeries = {
        labels: buckets.map(bucket => formatSummaryBucketLabel(bucket.start, granularity, timeZone)),
        ...collect(buckets),
    }
    if (groupKeys) {
        const groups = new Map(Object.entries(performance?.groups ?? {}))
        series.groups = groupKeys.map(key => {
            const points = new Map((groups.get(key) ?? []).map(point => [point.start, point]))
            return collect(buckets.map(bucket => points.get(bucket.start)))
        })
    }
    return series
}

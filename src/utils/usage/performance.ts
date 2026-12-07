import type { PerformanceMetric, PerformanceStatValues, UsagePerformance } from '@/services/api/usage'
import { formatSummaryBucketLabel } from '@/utils/usage'

export const PERFORMANCE_STATS = ['mean', 'p50', 'p95', 'p99'] as const
export type PerformanceStat = (typeof PERFORMANCE_STATS)[number]

export interface PerformanceSeries {
    labels: string[]
    values: Array<number | null>
    counts: number[]
    sampleCount: number
}

/** Empty buckets stay in the series as null so the line breaks instead of connecting across gaps. */
export function buildPerformanceSeries(
    performance: UsagePerformance | null | undefined,
    metric: PerformanceMetric,
    stat: PerformanceStat,
    timeZone?: string
): PerformanceSeries {
    const buckets = performance?.buckets ?? []
    const granularity = performance?.period?.granularity ?? 'hourly'
    const counts = buckets.map(bucket => bucket[metric]?.count ?? 0)
    const values = buckets.map(bucket => {
        const stats: PerformanceStatValues | undefined = bucket[metric]
        if (!stats || stats.count <= 0) {
            return null
        }
        return stats[stat] ?? null
    })
    return {
        labels: buckets.map(bucket => formatSummaryBucketLabel(bucket.start, granularity, timeZone)),
        values,
        counts,
        sampleCount: counts.reduce((sum, count) => sum + count, 0),
    }
}

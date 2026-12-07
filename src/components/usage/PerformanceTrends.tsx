import { CardSkeleton } from '@/components/common/CardSkeleton'
import type { UsagePerformance } from '@/services/api/usage'
import { useThemeStore } from '@/stores/useThemeStore'
import { useTimezoneStore } from '@/stores/useTimezoneStore'
import { formatCompactNumber, METRIC_COLORS } from '@/utils/usage'
import { buildChartOptions } from '@/utils/usage/chartConfig'
import { buildPerformanceSeries, PERFORMANCE_STATS, type PerformanceStat } from '@/utils/usage/performance'
import type { ChartOptions } from 'chart.js'
import { type CSSProperties, useMemo, useState } from 'react'
import { Line } from 'react-chartjs-2'
import { useTranslation } from 'react-i18next'
import styles from './PerformanceTrends.module.scss'

type PerformanceMetricKey = 'throughput' | 'ttft' | 'duration'

const PERFORMANCE_METRICS: PerformanceMetricKey[] = ['throughput', 'ttft', 'duration']

const METRIC_ACCENTS: Record<PerformanceMetricKey, { border: string; soft: string; titleKey: string; unit: string }> = {
    throughput: { ...METRIC_COLORS.requests, titleKey: 'usage_stats.performance_throughput', unit: 'tok/s' },
    ttft: { ...METRIC_COLORS.tokens, titleKey: 'usage_stats.performance_ttft', unit: 'ms' },
    duration: { ...METRIC_COLORS.cost, titleKey: 'usage_stats.performance_duration', unit: 'ms' },
}

const STAT_LABEL_KEYS: Record<PerformanceStat, string> = {
    mean: 'usage_stats.performance_stat_mean',
    p50: 'usage_stats.performance_stat_p50',
    p95: 'usage_stats.performance_stat_p95',
    p99: 'usage_stats.performance_stat_p99',
}

interface PerformanceTrendsProps {
    performance: UsagePerformance | null
    livePerformance?: UsagePerformance | null
    loading: boolean
    error?: string
    liveLoading?: boolean
    liveError?: string
    granularity?: 'hourly' | 'daily'
    isMobile?: boolean
}

function formatStatValue(value: number | null | undefined, language: string): string {
    if (value == null || !Number.isFinite(value)) {
        return '—'
    }
    return value.toLocaleString(language, { maximumFractionDigits: 1 })
}

export function PerformanceTrends({
    performance,
    livePerformance,
    loading,
    error,
    liveLoading = false,
    liveError,
    granularity,
    isMobile = false,
}: PerformanceTrendsProps) {
    // Canvas options read CSS theme colors during render.
    useThemeStore(state => state.resolvedTheme)
    const { t, i18n } = useTranslation()
    const timezone = useTimezoneStore(state => state.timezone)
    const [stat, setStat] = useState<PerformanceStat>('mean')

    const throughput = useMemo(
        () => buildPerformanceSeries(performance, 'throughput', stat, timezone || undefined),
        [performance, stat, timezone]
    )
    const ttft = useMemo(
        () => buildPerformanceSeries(performance, 'ttft', stat, timezone || undefined),
        [performance, stat, timezone]
    )
    const duration = useMemo(
        () => buildPerformanceSeries(performance, 'duration', stat, timezone || undefined),
        [performance, stat, timezone]
    )
    const series: Record<PerformanceMetricKey, ReturnType<typeof buildPerformanceSeries>> = {
        throughput,
        ttft,
        duration,
    }
    const hasSamples = useMemo(
        () =>
            (performance?.buckets ?? []).some(
                bucket => bucket.throughput.count + bucket.ttft.count + bucket.duration.count > 0
            ),
        [performance]
    )
    const period = (granularity ?? performance?.period?.granularity ?? 'hourly') === 'daily' ? 'day' : 'hour'

    const buildOptions = (metric: PerformanceMetricKey): ChartOptions<'line'> => {
        const accent = METRIC_ACCENTS[metric]
        const data = series[metric]
        const base = buildChartOptions({
            period,
            labels: data.labels,
            isMobile,
            totalLabel: '',
            locale: i18n.language,
        })
        const baseTooltip = base.plugins?.tooltip
        return {
            ...base,
            plugins: {
                ...base.plugins,
                legend: { display: false },
                tooltip: {
                    ...(baseTooltip && typeof baseTooltip === 'object' ? baseTooltip : {}),
                    callbacks: {
                        label: context => {
                            const value = context.parsed.y
                            if (typeof value !== 'number') {
                                return t('usage_stats.performance_empty')
                            }
                            const display = value.toLocaleString(i18n.language, { maximumFractionDigits: 1 })
                            return `${t(accent.titleKey)}: ${display} ${accent.unit}`
                        },
                        footer: items => {
                            const index = items[0]?.dataIndex ?? -1
                            return t('usage_stats.performance_samples', { count: data.counts[index] ?? 0 })
                        },
                    },
                },
            },
            scales: {
                ...base.scales,
                y: {
                    ...base.scales?.y,
                    beginAtZero: true,
                    ticks: {
                        ...(base.scales?.y && 'ticks' in base.scales.y ? base.scales.y.ticks : {}),
                        callback: value => formatCompactNumber(Number(value)),
                    },
                },
            },
        }
    }

    const statusMessages = (
        <>
            {error && (
                <div className={styles.message} role="alert">
                    {error}
                    {performance && <> · {t('usage_stats.previous_results_shown')}</>}
                </div>
            )}
            {liveError && (
                <div className={styles.message} role="alert">
                    {t('usage_stats.unified_latest_label')}: {liveError}
                    {livePerformance && <> · {t('usage_stats.previous_results_shown')}</>}
                </div>
            )}
            {((loading && performance) || liveLoading) && (
                <div className={styles.message} role="status">
                    {t('common.loading')}
                </div>
            )}
        </>
    )

    if (loading && !performance) {
        return (
            <div className={styles.container} aria-busy={loading || liveLoading}>
                {statusMessages}
                <div className={styles.header}>
                    <span className={styles.title}>{t('usage_stats.performance_title')}</span>
                </div>
                <div className={styles.grid}>
                    {PERFORMANCE_METRICS.map(metric => (
                        <div className={styles.card} key={metric}>
                            <div className={styles.cardHeader}>
                                <span
                                    className={styles.metricTitle}
                                    style={{ '--metric-accent': METRIC_ACCENTS[metric].border } as CSSProperties}
                                >
                                    {t(METRIC_ACCENTS[metric].titleKey)}
                                </span>
                            </div>
                            <CardSkeleton
                                variant="chart"
                                rowCount={1}
                                showTitle={false}
                                className={styles.loadingChart}
                            />
                        </div>
                    ))}
                </div>
            </div>
        )
    }

    if (error && !performance) {
        return (
            <div className={styles.container} aria-busy={liveLoading}>
                {statusMessages}
            </div>
        )
    }

    if (performance && !performance.available) {
        return (
            <div className={styles.container} aria-busy={loading || liveLoading}>
                {statusMessages}
                <div className={styles.message}>{t('usage_stats.performance_unavailable')}</div>
            </div>
        )
    }

    if (!performance || !hasSamples) {
        return (
            <div className={styles.container} aria-busy={loading || liveLoading}>
                {statusMessages}
                <div className={styles.message}>{t('usage_stats.performance_empty')}</div>
            </div>
        )
    }

    return (
        <div className={styles.container} aria-busy={loading || liveLoading}>
            {statusMessages}
            <div className={styles.header}>
                <span className={styles.title}>{t('usage_stats.performance_title')}</span>
                <div className={styles.statTabs} role="tablist" aria-label={t('usage_stats.performance_title')}>
                    {PERFORMANCE_STATS.map(item => (
                        <button
                            key={item}
                            type="button"
                            role="tab"
                            aria-selected={stat === item}
                            className={`${styles.statTab} ${stat === item ? styles.statTabActive : ''}`}
                            onClick={() => setStat(item)}
                        >
                            {t(STAT_LABEL_KEYS[item])}
                        </button>
                    ))}
                </div>
            </div>
            <div className={styles.grid}>
                {PERFORMANCE_METRICS.map(metric => {
                    const accent = METRIC_ACCENTS[metric]
                    const data = series[metric]
                    const rangeStats = performance?.summary?.[metric]
                    const liveStats = livePerformance?.summary?.[metric]
                    const rangeValue = rangeStats && rangeStats.count > 0 ? rangeStats[stat] : null
                    const liveValue = liveStats && liveStats.count > 0 ? liveStats[stat] : null
                    return (
                        <div className={styles.card} key={metric}>
                            <div className={styles.cardHeader}>
                                <span
                                    className={styles.metricTitle}
                                    style={{ '--metric-accent': accent.border } as CSSProperties}
                                >
                                    {t(accent.titleKey)}
                                </span>
                                <span className={styles.samples}>
                                    {t('usage_stats.performance_samples', { count: data.sampleCount })}
                                </span>
                            </div>
                            <div className={styles.summaryBar}>
                                <span className={styles.summaryTotal}>
                                    {formatStatValue(rangeValue, i18n.language)}
                                    <span className={styles.summaryUnit}>{accent.unit}</span>
                                    <span className={styles.summaryLabel}>{t(STAT_LABEL_KEYS[stat])}</span>
                                </span>
                                <span className={styles.summaryLive} aria-busy={liveLoading} aria-live="polite">
                                    {!liveLoading && !liveError && <span className={styles.liveDot} />}
                                    {formatStatValue(liveValue, i18n.language)}
                                    <span className={styles.summaryUnit}>{accent.unit}</span>
                                    <span className={styles.summaryLabel}>
                                        {t(
                                            liveLoading
                                                ? 'common.loading'
                                                : liveError
                                                  ? 'notification.load_failed'
                                                  : 'usage_stats.unified_latest_label'
                                        )}
                                    </span>
                                </span>
                            </div>
                            <div className={styles.chartArea}>
                                <Line
                                    data={{
                                        labels: data.labels,
                                        datasets: [
                                            {
                                                label: t(accent.titleKey),
                                                data: data.values,
                                                borderColor: accent.border,
                                                backgroundColor: accent.soft,
                                                pointBackgroundColor: accent.border,
                                                pointBorderColor: accent.border,
                                                pointRadius: 0,
                                                fill: true,
                                                tension: 0.3,
                                                spanGaps: false,
                                            },
                                        ],
                                    }}
                                    options={buildOptions(metric)}
                                />
                            </div>
                        </div>
                    )
                })}
            </div>
        </div>
    )
}

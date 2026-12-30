import { CardSkeleton } from '@/components/common/CardSkeleton'
import type { PerformanceMetric, UsagePerformance } from '@/services/api/usage'
import { useThemeStore } from '@/stores/useThemeStore'
import { useTimezoneStore } from '@/stores/useTimezoneStore'
import { type ChartDimension, formatCompactNumber, type TrendGroup, trendGroupColors } from '@/utils/usage'
import { buildChartOptions, isolatedPointRadii } from '@/utils/usage/chartConfig'
import {
    buildPerformanceSeries,
    PERFORMANCE_STATS,
    type PerformanceSeries,
    type PerformanceStat,
} from '@/utils/usage/performance'
import type { ChartOptions } from 'chart.js'
import { type CSSProperties, useMemo, useState } from 'react'
import { Line } from 'react-chartjs-2'
import { useTranslation } from 'react-i18next'
import styles from './PerformanceTrends.module.scss'

const PERFORMANCE_METRICS: PerformanceMetric[] = ['throughput', 'ttft', 'duration']

const METRIC_ACCENTS: Record<PerformanceMetric, { border: string; soft: string; titleKey: string; unit: string }> = {
    throughput: {
        border: '#00836b',
        soft: 'rgba(0, 131, 107, 0.14)',
        titleKey: 'usage_stats.performance_throughput',
        unit: 'tok/s',
    },
    ttft: { border: '#c36828', soft: 'rgba(195, 104, 40, 0.14)', titleKey: 'usage_stats.performance_ttft', unit: 'ms' },
    duration: {
        border: '#2772cd',
        soft: 'rgba(39, 114, 205, 0.14)',
        titleKey: 'usage_stats.performance_duration',
        unit: 'ms',
    },
}

const STAT_LABEL_KEYS: Record<PerformanceStat, string> = {
    mean: 'usage_stats.performance_stat_mean',
    p50: 'usage_stats.performance_stat_p50',
    p95: 'usage_stats.performance_stat_p95',
    p99: 'usage_stats.performance_stat_p99',
}

interface PerformanceTrendsProps {
    failuresOnly?: boolean
    performance: UsagePerformance | null
    livePerformance?: UsagePerformance | null
    loading: boolean
    error?: string
    liveLoading?: boolean
    liveError?: string
    onRetry?: () => void
    granularity?: 'hourly' | 'daily'
    chartDimension?: ChartDimension
    selectedGroups?: readonly TrendGroup[]
    isMobile?: boolean
}

function formatStatValue(value: number | null | undefined, language: string): string {
    if (value == null || !Number.isFinite(value)) {
        return '—'
    }
    return value.toLocaleString(language, { maximumFractionDigits: 1 })
}

export function PerformanceTrends({
    failuresOnly,
    performance,
    livePerformance,
    loading,
    error,
    liveLoading = false,
    liveError,
    onRetry,
    granularity,
    chartDimension = 'total',
    selectedGroups,
    isMobile = false,
}: PerformanceTrendsProps) {
    // Canvas options read CSS theme colors during render.
    useThemeStore(state => state.resolvedTheme)
    const { t, i18n } = useTranslation()
    const timezone = useTimezoneStore(state => state.timezone)
    const [stat, setStat] = useState<PerformanceStat>('mean')

    const groups = chartDimension !== 'total' ? selectedGroups : undefined
    const groupingUnavailable = Boolean(groups && performance?.available && performance.group_by !== chartDimension)
    const title = t('usage_stats.performance_title')
    const filteredSummary = t('usage_stats.performance_filtered_summary')
    const heading = groups && !groupingUnavailable ? title : `${title} · ${filteredSummary}`
    const series = useMemo(() => {
        const groupKeys = groupingUnavailable ? undefined : groups?.map(group => group.id)
        return PERFORMANCE_METRICS.map(metric =>
            buildPerformanceSeries(performance, metric, stat, timezone || undefined, groupKeys)
        )
    }, [performance, groups, groupingUnavailable, stat, timezone])
    const hasSamples = series.some(data => data.sampleCount > 0)
    const period = (performance?.period?.granularity ?? granularity ?? 'hourly') === 'daily' ? 'day' : 'hour'

    const buildOptions = (metric: PerformanceMetric, data: PerformanceSeries): ChartOptions<'line'> => {
        const accent = METRIC_ACCENTS[metric]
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
                        label: ({ parsed, dataset, datasetIndex, dataIndex }) => {
                            const value = parsed.y
                            if (typeof value !== 'number') {
                                return t('usage_stats.performance_empty')
                            }
                            const display = formatStatValue(value, i18n.language)
                            const label = `${dataset.label}: ${display} ${accent.unit}`
                            const counts = data.groups?.[datasetIndex]?.counts
                            return counts
                                ? `${label} · ${t('usage_stats.performance_samples', { count: counts[dataIndex] })}`
                                : label
                        },
                        footer: items => {
                            if (groups) {
                                return ''
                            }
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
            {liveError && liveError !== error && (
                <div className={styles.message} role="alert">
                    {t('usage_stats.unified_latest_label')}: {liveError}
                    {livePerformance && <> · {t('usage_stats.previous_results_shown')}</>}
                </div>
            )}
            {onRetry && (error || liveError) && (
                <div>
                    <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={onRetry}
                        disabled={loading || liveLoading}
                    >
                        {t('common.retry')}
                    </button>
                </div>
            )}
            {((loading && performance) || liveLoading) && (
                <div className={styles.message} role="status">
                    {t('common.loading')}
                </div>
            )}
        </>
    )

    if (failuresOnly) {
        return (
            <div className={styles.message} role="status">
                {t('usage_stats.performance_no_success')}
            </div>
        )
    }

    if (loading && !performance) {
        return (
            <div className={styles.container} aria-busy={loading || liveLoading}>
                {statusMessages}
                <div className={styles.header}>
                    <span className={styles.title}>{heading}</span>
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

    if (!groups && (!performance || !hasSamples)) {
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
            {groupingUnavailable && (
                <div className={styles.message} role="status">
                    {t('usage_stats.performance_grouping_unavailable')}
                </div>
            )}
            <div className={styles.header}>
                <span className={styles.title}>{heading}</span>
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
                {PERFORMANCE_METRICS.map((metric, index) => {
                    const accent = METRIC_ACCENTS[metric]
                    const metricTitle = t(accent.titleKey)
                    const data = series[index]
                    const rangeStats = performance?.summary?.[metric]
                    const liveStats = livePerformance?.summary?.[metric]
                    const rangeValue = rangeStats && rangeStats.count > 0 ? rangeStats[stat] : null
                    const liveValue = liveStats && liveStats.count > 0 ? liveStats[stat] : null
                    const datasets = (groups ?? [{ id: 'total', label: metricTitle }]).map(
                        ({ id, label }, groupIndex) => {
                            const color = groups ? trendGroupColors(id)[2] : accent.border
                            const values = groups ? (data.groups?.[groupIndex]?.values ?? []) : data.values
                            return {
                                id: `${chartDimension}:${id}`,
                                label,
                                data: values,
                                borderColor: color,
                                backgroundColor: groups ? color : accent.soft,
                                pointBackgroundColor: color,
                                pointBorderColor: color,
                                pointRadius: isolatedPointRadii(values),
                                pointBorderWidth: 0,
                                fill: !groups,
                                tension: 0.3,
                                spanGaps: false,
                            }
                        }
                    )
                    return (
                        <div className={styles.card} key={metric}>
                            <div className={styles.cardHeader}>
                                <span
                                    className={styles.metricTitle}
                                    style={{ '--metric-accent': accent.border } as CSSProperties}
                                >
                                    {metricTitle}
                                </span>
                                {rangeStats && (
                                    <span className={styles.samples}>
                                        {t('usage_stats.performance_samples', { count: rangeStats.count })}
                                    </span>
                                )}
                            </div>
                            <div className={styles.summaryBar}>
                                <span
                                    className={styles.summaryTotal}
                                    title={groups && !groupingUnavailable ? filteredSummary : undefined}
                                >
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
                            {!groupingUnavailable && (
                                <div className={styles.chartArea}>
                                    <Line
                                        data={{ labels: data.labels, datasets }}
                                        options={buildOptions(metric, data)}
                                        datasetIdKey="id"
                                        aria-label={metricTitle}
                                    />
                                </div>
                            )}
                            {groups && !groupingUnavailable && (
                                <ul className={styles.legend} aria-label={metricTitle}>
                                    {datasets.map(dataset => (
                                        <li key={dataset.id}>
                                            <span
                                                className={styles.legendStroke}
                                                aria-hidden="true"
                                                style={{ borderColor: dataset.borderColor }}
                                            />
                                            <span>
                                                {dataset.label}
                                                {dataset.data.every(value => value === null) && (
                                                    <> · {t('usage_stats.request_events_not_recorded')}</>
                                                )}
                                            </span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    )
                })}
            </div>
        </div>
    )
}

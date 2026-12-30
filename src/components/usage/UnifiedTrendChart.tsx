import { BusyOverlay } from '@/components/common/BusyOverlay'
import { CardSkeleton } from '@/components/common/CardSkeleton'
import pageStyles from '@/pages/UsagePage.module.scss'
import type { UsageSummary } from '@/services/api/usage'
import { useThemeStore } from '@/stores/useThemeStore'
import { useTimezoneStore } from '@/stores/useTimezoneStore'
import { formatUnixTimestamp } from '@/utils/format'
import {
    buildChartDataFromSummary,
    buildTokenBreakdownChartData,
    type ChartDimension,
    formatCompactNumber,
    formatUsd,
    getSummaryDataStart,
    getSummaryTrendValue,
    METRIC_COLORS,
    type TokenCategory,
    type TrendGroup,
} from '@/utils/usage'
import { buildChartOptions, getHourChartMinWidth, isolatedPointRadii } from '@/utils/usage/chartConfig'
import { formatSummaryCost, summaryToApiKeyStats } from '@/utils/usage/summaryHelpers'
import type { ChartOptions } from 'chart.js'
import { type CSSProperties, useCallback, useId, useMemo, useRef, useState } from 'react'
import { Line } from 'react-chartjs-2'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import styles from './UnifiedTrendChart.module.scss'

type Metric = 'requests' | 'tokens' | 'cost' | 'token_breakdown'

interface UnifiedTrendChartProps {
    summary: UsageSummary | null
    granularity?: 'hourly' | 'daily'
    liveSummary?: UsageSummary | null
    aliases?: Record<string, string>
    onVisitPrices?: (source: HTMLElement) => void
    loading: boolean
    chartDimension: ChartDimension
    selectedGroups?: readonly TrendGroup[]
    isMobile?: boolean
    /** When set, renders a single metric without tab switcher. */
    metric?: Metric
}

// 同一指标的曲线、标题圆点与背景共用配色
const METRIC_ACCENTS: Record<Metric, { border: string; soft: string; labelKey: string }> = {
    requests: { ...METRIC_COLORS.requests, labelKey: 'usage_stats.requests_trend' },
    tokens: { ...METRIC_COLORS.tokens, labelKey: 'usage_stats.tokens_trend' },
    cost: { ...METRIC_COLORS.cost, labelKey: 'usage_stats.cost_trend' },
    token_breakdown: { ...METRIC_COLORS.tokens, labelKey: 'usage_stats.token_breakdown' },
}

export function UnifiedTrendChart({
    summary,
    granularity = summary?.period?.granularity ?? 'hourly',
    liveSummary,
    aliases,
    onVisitPrices,
    loading,
    chartDimension,
    selectedGroups,
    isMobile = false,
    metric: fixedMetric,
}: UnifiedTrendChartProps) {
    // Canvas options read CSS theme colors during render.
    useThemeStore(state => state.resolvedTheme)
    const timezone = useTimezoneStore(state => state.timezone)
    const { t, i18n } = useTranslation()
    const [internalMetric, setInternalMetric] = useState<Metric>('requests')
    const [hiddenSeries, setHiddenSeries] = useState<Set<string>>(new Set())
    const [coverageOpen, setCoverageOpen] = useState(false)
    const coverageId = useId()
    const coverageButton = useRef<HTMLButtonElement>(null)
    const metric = fixedMetric ?? internalMetric
    const accent = METRIC_ACCENTS[metric]
    const metricLabel = t(accent.labelKey)
    const paired = metric === 'requests' || metric === 'tokens'
    const totalLabel = t(metric === 'requests' ? 'usage_stats.total_requests' : 'usage_stats.total_tokens')
    const subsetLabel = t(metric === 'requests' ? 'usage_stats.success_requests' : 'usage_stats.cache_read_tokens')

    const handleMetricChange = useCallback((next: Metric) => {
        setInternalMetric(next)
        setHiddenSeries(new Set())
    }, [])

    const toggleDataset = useCallback((id: string) => {
        setHiddenSeries(prev => {
            const next = new Set(prev)
            if (next.has(id)) {
                next.delete(id)
            } else {
                next.add(id)
            }
            return next
        })
    }, [])

    const period = granularity === 'daily' ? 'day' : 'hour'

    const chartData = useMemo(() => {
        if (!summary && !selectedGroups) {
            return { labels: [], datasets: [] }
        }
        if (metric === 'token_breakdown') {
            if (!summary) {
                return { labels: [], datasets: [] }
            }
            const categoryLabels: Record<TokenCategory, string> = {
                input: t('usage_stats.input_tokens'),
                output: t('usage_stats.output_tokens'),
                cached: t('usage_stats.cached_tokens'),
                reasoning: t('usage_stats.reasoning_tokens'),
            }
            return buildTokenBreakdownChartData(summary, categoryLabels, timezone || undefined, granularity)
        }
        const keyLabels =
            !selectedGroups && chartDimension === 'api_key'
                ? Object.fromEntries(
                      summaryToApiKeyStats(summary?.by_api_key ?? {}, aliases).map(row => [row.key!, row.model])
                  )
                : undefined
        return buildChartDataFromSummary(
            summary,
            metric,
            chartDimension,
            { ...aliases, ...keyLabels },
            {
                timeZone: timezone || undefined,
                granularity,
                totalLabel: t('model_management.all_models'),
                selectedGroups,
            }
        )
    }, [summary, metric, chartDimension, selectedGroups, t, aliases, timezone, granularity])

    const summaryValues = useMemo(() => {
        const format = (source: UsageSummary | null | undefined) => {
            const totals = source?.totals
            if (!totals) {
                return '--'
            }
            const value = getSummaryTrendValue(totals, metric === 'token_breakdown' ? 'tokens' : metric)
            if (value === null) {
                return '--'
            }
            if (metric !== 'cost') {
                return formatCompactNumber(value)
            }
            return formatSummaryCost(value, totals.requests, totals.cost_coverage, t).value
        }
        return { total: format(summary), live: format(liveSummary) }
    }, [summary, liveSummary, metric, t])

    const costNotes = []
    if (metric === 'cost') {
        const windows = [
            [t('usage_stats.unified_total_label'), summary?.totals],
            [t('usage_stats.unified_latest_label'), liveSummary?.totals],
        ] as const
        for (const [label, totals] of windows) {
            if (!totals?.requests || !totals.cost_coverage) {
                continue
            }
            const missing = []
            for (const status of ['partial', 'unpriced'] as const) {
                const count = totals.cost_coverage[status]
                if (count?.requests) {
                    const values = {
                        requests: count.requests.toLocaleString(i18n.language),
                        tokens: count.tokens.toLocaleString(i18n.language),
                    }
                    missing.push(
                        status === 'partial'
                            ? t('usageui_tools.partial_cost', values)
                            : t('usageui_tools.unpriced_cost', values)
                    )
                }
            }
            if (missing.length) {
                costNotes.push(
                    <div key={label}>
                        <strong>{label}</strong>
                        {missing.map(line => (
                            <span key={line}>{line}</span>
                        ))}
                    </div>
                )
            }
        }
    }

    // "Data starts at": earliest point in the series, shown in the card header
    // so users understand why trailing gaps exist for long date ranges.
    const dataStartLabel = useMemo(() => {
        const earliest = getSummaryDataStart(summary)
        if (!earliest) {
            return ''
        }
        const full = formatUnixTimestamp(earliest.getTime(), i18n.language)
        return full ? (full.split(' ')[0] ?? full) : ''
    }, [summary, i18n.language])

    const visibleChartData = useMemo(
        () => ({
            labels: chartData.labels,
            datasets: chartData.datasets.flatMap(({ comparison, ...dataset }) => {
                const id = `${chartDimension}:${dataset.id ?? dataset.label}`
                const main = {
                    ...dataset,
                    id,
                    hidden: hiddenSeries.has(id),
                    spanGaps: false,
                    pointRadius: metric === 'token_breakdown' ? dataset.pointRadius : isolatedPointRadii(dataset.data),
                    pointBorderWidth: 0,
                }
                if (!comparison) {
                    return [main]
                }
                const suffix = chartDimension === 'total' ? '' : ` · ${dataset.label}`
                const comparisonId = `comparison:${id}`
                return [
                    { ...main, label: `${totalLabel}${suffix}`, order: 1 },
                    {
                        ...main,
                        id: comparisonId,
                        label: `${subsetLabel}${suffix}`,
                        data: comparison.data,
                        borderColor: comparison.borderColor,
                        backgroundColor: comparison.borderColor,
                        pointBackgroundColor: comparison.borderColor,
                        pointBorderColor: comparison.borderColor,
                        pointRadius: isolatedPointRadii(comparison.data),
                        borderDash: [5, 4],
                        fill: false,
                        hidden: hiddenSeries.has(comparisonId),
                    },
                ]
            }),
        }),
        [chartData, chartDimension, hiddenSeries, metric, totalLabel, subsetLabel]
    )

    const chartOptions = ((): ChartOptions<'line'> => {
        const base = buildChartOptions({
            period,
            labels: chartData.labels,
            isMobile,
            totalLabel: t('usage_stats.dimension_total'),
            locale: i18n.language,
            formatValue: metric === 'cost' ? value => formatUsd(value, 6) : undefined,
        })
        const y = base.scales?.y
        if ((metric === 'tokens' || metric === 'token_breakdown') && y && 'ticks' in y && y.ticks) {
            y.ticks.callback = value => (Number.isInteger(Number(value)) ? formatCompactNumber(Number(value)) : '')
        }
        if (metric === 'token_breakdown') {
            return {
                ...base,
                scales: {
                    ...base.scales,
                    y: { ...base.scales?.y, stacked: true },
                    x: { ...base.scales?.x, stacked: true },
                },
            }
        }
        if (paired) {
            const tooltip = base.plugins?.tooltip
            const notRecorded = t('usage_stats.request_events_not_recorded')
            const rateLabel = t(metric === 'requests' ? 'usage_stats.success_rate' : 'usage_stats.cache_hit_rate')
            return {
                ...base,
                plugins: {
                    ...base.plugins,
                    tooltip: {
                        ...(tooltip && typeof tooltip === 'object' ? tooltip : {}),
                        callbacks: {
                            label: ({ dataIndex, datasetIndex }) => {
                                const dataset = visibleChartData.datasets[datasetIndex]
                                const value = dataset?.data[dataIndex]
                                return value == null ? '' : `${dataset.label}: ${value.toLocaleString(i18n.language)}`
                            },
                            footer: items => {
                                const index = items[0]?.dataIndex
                                if (index === undefined) {
                                    return []
                                }
                                const groups = new Set(items.map(item => Math.floor(item.datasetIndex / 2)))
                                return Array.from(groups).flatMap(group => {
                                    const dataset = chartData.datasets[group]
                                    if (!dataset?.comparison) {
                                        return []
                                    }
                                    const suffix = chartDimension === 'total' ? '' : ` · ${dataset.label}`
                                    const rate = dataset.comparison.rates[index]
                                    const rateText =
                                        rate == null
                                            ? notRecorded
                                            : rate.toLocaleString(i18n.language, {
                                                  style: 'percent',
                                                  maximumFractionDigits: 2,
                                              })
                                    const lines = [`${rateLabel}${suffix}: ${rateText}`]
                                    const subset = visibleChartData.datasets[group * 2 + 1]
                                    if (!subset.hidden && subset.data[index] == null) {
                                        lines.unshift(`${subset.label}: ${notRecorded}`)
                                    }
                                    return lines
                                })
                            },
                        },
                    },
                },
            }
        }
        return {
            ...base,
            scales: {
                ...base.scales,
                y: {
                    ...base.scales?.y,
                    ticks: {
                        ...(base.scales?.y && 'ticks' in base.scales.y ? base.scales.y.ticks : {}),
                        callback: (value: string | number, _index: number, ticks: { value: number }[]) => {
                            const steps = ticks
                                .slice(1)
                                .map((tick, index) => Math.abs(tick.value - ticks[index].value))
                                .filter(step => step > 0)
                            const step = Math.min(...steps)
                            const digits = Number.isFinite(step)
                                ? Math.min(20, Math.max(2, Math.ceil(-Math.log10(step))))
                                : 2
                            return `$${Number(value).toLocaleString(i18n.language, {
                                minimumFractionDigits: digits,
                                maximumFractionDigits: digits,
                            })}`
                        },
                    },
                },
            },
        }
    })()

    const metricTabs: Array<{ key: Exclude<Metric, 'token_breakdown'>; label: string }> = [
        { key: 'requests', label: t('usage_stats.requests_trend') },
        { key: 'tokens', label: t('usage_stats.tokens_trend') },
        { key: 'cost', label: t('usage_stats.cost_trend') },
    ]

    const isEmpty = visibleChartData.datasets.every(dataset => dataset.data.every(value => value === null))

    // First-load skeleton: show only when there's no prior data — refreshes
    // keep the old chart visible so users don't see a flash on every filter
    // change.
    if (loading && !summary) {
        return (
            <div className={styles.container}>
                <div className={styles.headerFixed}>
                    <span className={styles.metricTitle} style={{ '--metric-accent': accent.border } as CSSProperties}>
                        {metricLabel}
                    </span>
                </div>
                <div className={styles.trendLoadingShell}>
                    <div className={styles.trendLoadingSummary}>
                        <div className={styles.trendLoadingPrimary} />
                        <div className={styles.trendLoadingSecondary} />
                    </div>
                    <CardSkeleton variant="chart" rowCount={1} showTitle={false} className={styles.trendLoadingChart} />
                </div>
            </div>
        )
    }

    const exactCount = (source?: UsageSummary | null) =>
        source?.totals
            ? getSummaryTrendValue(source.totals, metric === 'requests' ? 'requests' : 'tokens')?.toLocaleString(
                  i18n.language
              )
            : undefined
    const breakdown = metric === 'token_breakdown'
    const legendClass = `${pageStyles.chartLegend} ${breakdown ? '' : styles.trendLegend}`
    const { legendItem, legendItemHidden } = pageStyles
    const card = (
        <div className={`${styles.container} ${fixedMetric && !breakdown ? styles.aligned : ''}`}>
            <div
                className={styles.accentBackdrop}
                style={{ background: `radial-gradient(ellipse at top right, ${accent.soft} 0%, transparent 55%)` }}
            />

            {fixedMetric ? (
                <div className={styles.headerFixed}>
                    <span className={styles.metricTitle} style={{ '--metric-accent': accent.border } as CSSProperties}>
                        {metricLabel}
                    </span>
                    {dataStartLabel && (
                        <span className={styles.dataStartsAt}>
                            {t('usage_stats.data_starts_at', { date: dataStartLabel, defaultValue: 'Starts {{date}}' })}
                        </span>
                    )}
                </div>
            ) : (
                <div className={styles.header}>
                    <div className={styles.metricTabs}>
                        {metricTabs.map(({ key, label }) => (
                            <button
                                key={key}
                                type="button"
                                className={`${styles.metricTab} ${metric === key ? styles.metricTabActive : ''}`}
                                onClick={() => handleMetricChange(key)}
                            >
                                {label}
                            </button>
                        ))}
                    </div>
                </div>
            )}

            <div className={styles.chartContent}>
                {loading && summary && <BusyOverlay label={t('common.loading')} />}
                <div className={styles.summaryBar}>
                    <span className={styles.summaryTotal} title={metric === 'cost' ? undefined : exactCount(summary)}>
                        {summaryValues.total}
                        <span className={styles.summaryLabel}>{t('usage_stats.unified_total_label')}</span>
                    </span>
                    <span
                        className={styles.summaryLive}
                        title={metric === 'cost' ? undefined : exactCount(liveSummary)}
                    >
                        <span className={styles.liveDot} />
                        {summaryValues.live}
                        <span className={styles.summaryLabel}>{t('usage_stats.unified_latest_label')}</span>
                    </span>
                    {costNotes.length > 0 && (
                        <button
                            type="button"
                            ref={coverageButton}
                            className={styles.coverageButton}
                            aria-controls={coverageId}
                            aria-expanded={coverageOpen}
                            data-usage-section="prices"
                            onClick={() => setCoverageOpen(open => !open)}
                        >
                            {t('usageui_tools.incomplete_cost')}
                        </button>
                    )}
                </div>
                <div className={styles.chartBody}>
                    <div className={breakdown ? pageStyles.breakdownPlot : pageStyles.chartWrapper}>
                        {(selectedGroups || visibleChartData.datasets.length > 1) && (
                            <div className={legendClass} role="group" aria-label={metricLabel}>
                                {visibleChartData.datasets.map(dataset => (
                                    <button
                                        key={dataset.id}
                                        type="button"
                                        className={`${legendItem} ${dataset.hidden ? legendItemHidden : ''}`}
                                        title={dataset.label}
                                        aria-pressed={!dataset.hidden}
                                        onClick={() => toggleDataset(dataset.id)}
                                    >
                                        <span
                                            className={styles.legendStroke}
                                            aria-hidden="true"
                                            style={{
                                                borderColor: dataset.borderColor,
                                                borderTopStyle: 'borderDash' in dataset ? 'dashed' : 'solid',
                                            }}
                                        />
                                        <span className={pageStyles.legendLabel}>{dataset.label}</span>
                                        {(dataset.unpriced ||
                                            (selectedGroups && dataset.data.every(value => value === null))) && (
                                            <span className={styles.legendStatus}>
                                                {dataset.unpriced
                                                    ? t('usage_stats.request_events_pricing_unpriced')
                                                    : t('usage_stats.request_events_not_recorded')}
                                            </span>
                                        )}
                                    </button>
                                ))}
                            </div>
                        )}
                        <div className={pageStyles.chartArea}>
                            <div className={pageStyles.chartScroller}>
                                <div
                                    className={pageStyles.chartCanvas}
                                    style={
                                        period === 'hour'
                                            ? { minWidth: getHourChartMinWidth(chartData.labels.length, isMobile) }
                                            : undefined
                                    }
                                >
                                    <Line
                                        data={visibleChartData}
                                        options={chartOptions}
                                        datasetIdKey="id"
                                        aria-label={metricLabel}
                                    />
                                </div>
                            </div>
                        </div>
                    </div>
                    {isEmpty && !costNotes.length && <div className={styles.emptyHint}>{t('usage_stats.no_data')}</div>}
                </div>
            </div>
        </div>
    )
    if (!costNotes.length) {
        return card
    }
    return (
        <>
            {card}
            <div id={coverageId} className={styles.costCoverage} hidden={!coverageOpen}>
                {costNotes}
                <Link
                    to="/models?unpriced=1"
                    onClick={event => onVisitPrices?.(coverageButton.current ?? event.currentTarget)}
                >
                    {t('usageui_tools.review_prices')}
                </Link>
            </div>
        </>
    )
}

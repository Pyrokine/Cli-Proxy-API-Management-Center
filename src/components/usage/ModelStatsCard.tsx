import { Sheet, type SheetColumn } from '@/components/common/Sheet'
import { Card } from '@/components/ui/Card'
import { useDataStatus } from '@/hooks/useDataStatus'
import styles from '@/pages/UsagePage.module.scss'
import { formatCompactNumber, formatDurationMs, LATENCY_SOURCE_FIELD } from '@/utils/usage'
import { formatSummaryCost, type ModelStat } from '@/utils/usage/summaryHelpers'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { FailureTarget, OpenFailures } from './hooks/useUsageNavigation'
import { SuccessRateCell } from './SuccessRateCell'

interface ModelStatsCardProps {
    modelStats: ModelStat[]
    loading: boolean
    hasPrices: boolean
    onOpenFailures?: OpenFailures
    nameHeader?: string
    /** Card title override. OverviewTab reuses ModelStatsCard for API Key
     *  aggregates; without this prop the "API Key 统计" pane would still say
     *  "模型统计" at the top — the bug reported as issue 5. */
    cardTitle?: string
}

interface ModelStatWithRate extends ModelStat {
    successRate: number
}

interface FailureCountProps {
    count: number
    label: string
    target?: Exclude<FailureTarget, { startTime: number }>
    onOpen?: OpenFailures
}

export function FailureCount({ count, label, target, onOpen }: FailureCountProps) {
    const { t } = useTranslation()
    if (!count || !onOpen || !target) {
        return <span className={styles.statFailure}>{count.toLocaleString()}</span>
    }
    return (
        <button
            type="button"
            className={`${styles.statFailure} ${styles.failureButton}`}
            data-usage-section={'model' in target ? 'model' : 'apiKey' in target ? 'apiKey' : 'credential'}
            aria-label={t('usageui_tools.show_failures', { label, failures: count.toLocaleString() })}
            onClick={event => onOpen(target, event.currentTarget)}
        >
            {count.toLocaleString()}
        </button>
    )
}

export function ModelStatsCard({
    modelStats,
    loading,
    hasPrices,
    nameHeader,
    cardTitle,
    onOpenFailures,
}: ModelStatsCardProps) {
    const { t, i18n } = useTranslation()
    const latencyHint = t('usage_stats.latency_unit_hint', {
        field: LATENCY_SOURCE_FIELD,
        unit: 'ms',
    })

    const rows = useMemo(
        (): ModelStatWithRate[] =>
            modelStats.map(stat => ({
                ...stat,
                successRate: stat.requests > 0 ? (stat.successCount / stat.requests) * 100 : 100,
            })),
        [modelStats]
    )

    const { status } = useDataStatus({
        loading,
        data: rows,
        isEmpty: data => data.length === 0,
    })
    const measuredRows = rows.filter(row => row.latencySampleCount > 0 && row.averageLatencyMs !== null)
    const latencySamples = measuredRows.reduce((sum, row) => sum + row.latencySampleCount, 0)
    const totalLatencyMs =
        measuredRows.length > 0 && measuredRows.every(row => row.totalLatencyMs != null)
            ? measuredRows.reduce((sum, row) => sum + row.totalLatencyMs!, 0)
            : null
    const averageLatencyMs =
        latencySamples > 0
            ? (totalLatencyMs ??
                  measuredRows.reduce((sum, row) => sum + row.averageLatencyMs! * row.latencySampleCount, 0)) /
              latencySamples
            : null
    const hasLatencyData = latencySamples > 0

    const columns = useMemo<SheetColumn<ModelStatWithRate>[]>(() => {
        const items: SheetColumn<ModelStatWithRate>[] = [
            {
                key: 'model',
                header: nameHeader || t('usage_stats.model_name'),
                sortable: true,
                sortValue: row => row.model,
                cell: row => <span className={styles.modelCell}>{row.model}</span>,
            },
            {
                key: 'requests',
                header: t('usage_stats.requests_count'),
                sortable: true,
                sortValue: row => row.requests,
                headerClassName: styles.requestCountColumn,
                cell: row => (
                    <span className={styles.requestCountCell}>
                        <span>{row.requests.toLocaleString()}</span>
                        <span className={styles.requestBreakdown}>
                            (<span className={styles.statSuccess}>{row.successCount.toLocaleString()}</span>
                            <span className={styles.requestBreakdownSeparator}>·</span>
                            <FailureCount
                                count={row.failureCount}
                                label={row.key === '(none)' ? t('usage_stats.filter_api_key_none') : row.model}
                                target={row.key ? { apiKey: row.key } : { model: row.model }}
                                onOpen={onOpenFailures}
                            />
                            )
                        </span>
                    </span>
                ),
            },
            {
                key: 'tokens',
                header: t('usage_stats.tokens_count'),
                sortable: true,
                sortValue: row => row.tokens ?? -1,
                headerClassName: styles.numericColumn,
                cell: row =>
                    row.tokens === null ? (
                        t('usage_stats.request_events_not_recorded')
                    ) : (
                        <span title={row.tokens.toLocaleString(i18n.language)}>{formatCompactNumber(row.tokens)}</span>
                    ),
            },
            {
                key: 'averageLatencyMs',
                header: <span title={latencyHint}>{t('usage_stats.avg_time')}</span>,
                sortable: true,
                sortValue: row => row.averageLatencyMs ?? -1,
                headerClassName: styles.numericColumn,
                cell: row => formatDurationMs(row.averageLatencyMs, { locale: i18n.language }),
            },
            {
                key: 'successRate',
                header: t('usage_stats.success_rate'),
                sortable: true,
                sortValue: row => row.successRate,
                headerClassName: styles.numericColumn,
                cell: row => <SuccessRateCell value={row.successRate} />,
            },
        ]
        if (hasPrices) {
            items.push({
                key: 'cost',
                header: t('usage_stats.total_cost'),
                sortable: true,
                sortValue: row => row.cost,
                headerClassName: styles.costColumn,
                cell: row => {
                    const cost = formatSummaryCost(row.cost, row.requests, row.costCoverage, t)
                    return (
                        <span className={styles.costCell}>
                            {cost.partial && <span className={styles.costStatus}>{t('prices_tools.partial')}</span>}
                            <span title={cost.exact}>{cost.value}</span>
                        </span>
                    )
                },
            })
        }
        return items
    }, [hasPrices, i18n.language, latencyHint, nameHeader, onOpenFailures, t])

    return (
        <Card
            title={cardTitle ?? t('usage_stats.models')}
            className={styles.detailsFixedCard}
            extra={
                loading && rows.length > 0 ? (
                    <span className={styles.refreshingHint} role="status">
                        {t('common.loading')}
                    </span>
                ) : undefined
            }
        >
            <Sheet
                rows={rows}
                columns={columns}
                rowKey={row => row.key ?? row.model}
                tableWrapClassName={styles.statsTableWrapper}
                tableClassName={styles.statsTable}
                status={status}
                emptyText={t('usage_stats.no_data')}
                loadingText={t('common.loading')}
                defaultSortKey="requests"
                defaultSortDir="desc"
                summaryContent={
                    hasLatencyData ? (
                        <span title={latencyHint}>
                            {t('usage_stats.avg_time')}: {formatDurationMs(averageLatencyMs, { locale: i18n.language })}
                            {' · '}
                            {t('usage_stats.total_time')}: {formatDurationMs(totalLatencyMs, { locale: i18n.language })}
                        </span>
                    ) : null
                }
            />
        </Card>
    )
}

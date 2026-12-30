import type { UsagePerformance, UsageSummary } from '@/services/api/usage'
import type { GeminiKeyConfig, OpenAIProviderConfig, ProviderKeyConfig } from '@/types'
import type { CredentialInfo } from '@/types/sourceInfo'
import { maskApiKey } from '@/utils/format'
import { type ChartDimension, formatSummaryCredentialLabel, type ModelPrice, type TrendGroup } from '@/utils/usage'
import { summaryToApiKeyStats, summaryToCredentialEntries, summaryToModelStats } from '@/utils/usage/summaryHelpers'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { CredentialStatsCard } from './CredentialStatsCard'
import type { UsagePayload } from './hooks/useUsageData'
import type { OpenFailures } from './hooks/useUsageNavigation'
import { ModelStatsCard } from './ModelStatsCard'
import styles from './OverviewTab.module.scss'
import { PerformanceTrends } from './PerformanceTrends'
import { type HeatmapPaging, ServiceHealthCard } from './ServiceHealthCard'
import { TokenBreakdownChart } from './TokenBreakdownChart'
import { UnifiedTrendChart } from './UnifiedTrendChart'

interface CredentialContext {
    loading: boolean
    geminiKeys: GeminiKeyConfig[]
    claudeConfigs: ProviderKeyConfig[]
    codexConfigs: ProviderKeyConfig[]
    vertexConfigs: ProviderKeyConfig[]
    openaiProviders: OpenAIProviderConfig[]
    authFileMap: Map<string, CredentialInfo>
}

interface OverviewTabProps {
    usage: UsagePayload | null
    loading: boolean
    usageLoading?: boolean
    summaryError?: string
    heatmapLoading?: boolean
    heatmapError?: string
    isMobile: boolean
    onOpenFailures?: OpenFailures
    onVisitPrices?: (source: HTMLElement) => void
    chartDimension: ChartDimension
    trendGroupKeys?: readonly string[]
    groupOptionsSummary?: UsageSummary | null
    summary?: UsageSummary | null
    granularity?: 'hourly' | 'daily'
    liveSummary?: UsageSummary | null
    failuresOnly?: boolean
    performance?: UsagePerformance | null
    livePerformance?: UsagePerformance | null
    performanceLoading?: boolean
    performanceError?: string
    livePerformanceLoading?: boolean
    livePerformanceError?: string
    heatmapSummary?: UsageSummary | null
    heatmapPaging?: HeatmapPaging
    fromMs: number
    toMs: number
    modelPrices?: Record<string, ModelPrice>
    credentials?: CredentialContext
    aliases?: Record<string, string>
    /** Refresh handler propagated to ServiceHealthCard so the user can pull
     *  fresh time_series without scrolling back to the top filter bar. */
    onRefresh?: () => void
    refreshing?: boolean
}

export function OverviewTab({
    usage,
    loading,
    usageLoading,
    summaryError,
    heatmapLoading,
    heatmapError,
    isMobile,
    onOpenFailures,
    onVisitPrices,
    chartDimension,
    trendGroupKeys,
    groupOptionsSummary,
    summary,
    granularity,
    liveSummary,
    failuresOnly,
    performance,
    livePerformance,
    performanceLoading,
    performanceError,
    livePerformanceLoading,
    livePerformanceError,
    heatmapSummary,
    heatmapPaging,
    fromMs,
    toMs,
    modelPrices,
    credentials,
    aliases,
    onRefresh,
    refreshing,
}: OverviewTabProps) {
    const { t } = useTranslation()

    const selectedGroups = useMemo<TrendGroup[] | undefined>(() => {
        if (!trendGroupKeys?.length || chartDimension === 'total') {
            return undefined
        }
        if (chartDimension === 'model') {
            return trendGroupKeys.map(id => ({ id, label: id, summaryKey: id }))
        }
        if (chartDimension === 'api_key') {
            const options = { ...summary?.by_api_key, ...groupOptionsSummary?.by_api_key }
            const labels = new Map(summaryToApiKeyStats(options, aliases).map(row => [row.key, row.model]))
            return trendGroupKeys.map(id => ({
                id,
                summaryKey: id,
                label: id === '(none)' ? t('usage_stats.filter_api_key_none') : (labels.get(id) ?? maskApiKey(id)),
            }))
        }
        const stats = summary?.by_credential ?? {}
        const options = { ...stats, ...groupOptionsSummary?.by_credential }
        const displayKeys = new Map(summaryToCredentialEntries(stats).map(row => [row.filterKey, row.key]))
        const labels = new Map(
            summaryToCredentialEntries(options).map(({ filterKey, key }) => [
                filterKey,
                formatSummaryCredentialLabel(key, options[key], aliases),
            ])
        )
        return trendGroupKeys.map(id => ({
            id,
            label: labels.get(id) ?? maskApiKey(id),
            // A display key can name a different credential; use its filter_key to match the request.
            summaryKey: displayKeys.get(id) ?? (Object.prototype.hasOwnProperty.call(stats, id) ? undefined : id),
        }))
    }, [chartDimension, trendGroupKeys, summary, groupOptionsSummary, aliases, t])

    const modelStats = useMemo(() => {
        if (summary?.by_model && Object.keys(summary.by_model).length > 0) {
            return summaryToModelStats(summary.by_model)
        }
        return []
    }, [summary])

    const apiKeyStats = useMemo(() => {
        if (summary?.by_api_key && Object.keys(summary.by_api_key).length > 0) {
            return summaryToApiKeyStats(summary.by_api_key, aliases)
        }
        return []
    }, [summary, aliases])

    const hasPrices = Boolean(
        (modelPrices && Object.keys(modelPrices).length > 0) ||
        modelStats.some(row => row.costCoverage || row.cost > 0) ||
        apiKeyStats.some(row => row.costCoverage || row.cost > 0)
    )
    const showSummary = !summaryError || Boolean(summary)
    const hasCredentialData = !!summary?.by_credential && Object.keys(summary.by_credential).length > 0

    return (
        <>
            {showSummary && (
                <div className={styles.metricsGrid}>
                    {(['requests', 'tokens', 'cost'] as const).map(metric => (
                        <UnifiedTrendChart
                            key={metric}
                            summary={summary ?? null}
                            granularity={granularity}
                            liveSummary={liveSummary ?? null}
                            loading={loading}
                            chartDimension={chartDimension}
                            selectedGroups={selectedGroups}
                            isMobile={isMobile}
                            metric={metric}
                            onVisitPrices={onVisitPrices}
                            aliases={aliases}
                        />
                    ))}
                </div>
            )}

            <PerformanceTrends
                failuresOnly={failuresOnly}
                performance={failuresOnly ? null : (performance ?? null)}
                livePerformance={livePerformance ?? null}
                loading={performanceLoading ?? false}
                error={performanceError}
                liveLoading={livePerformanceLoading ?? false}
                liveError={livePerformanceError}
                onRetry={onRefresh}
                granularity={granularity}
                chartDimension={chartDimension}
                selectedGroups={selectedGroups}
                isMobile={isMobile}
            />

            {(!heatmapError || heatmapError !== summaryError || heatmapSummary) && (
                <ServiceHealthCard
                    loading={heatmapLoading ?? loading}
                    summary={heatmapSummary ?? null}
                    paging={heatmapPaging}
                    fromMs={fromMs}
                    toMs={toMs}
                    error={heatmapError}
                    onOpenFailures={onOpenFailures}
                    onRefresh={onRefresh}
                    refreshing={refreshing}
                />
            )}

            {modelStats.length > 0 && (
                <ModelStatsCard
                    modelStats={modelStats}
                    loading={loading}
                    hasPrices={hasPrices}
                    onOpenFailures={onOpenFailures}
                />
            )}

            {apiKeyStats.length > 0 && (
                <ModelStatsCard
                    modelStats={apiKeyStats}
                    onOpenFailures={onOpenFailures}
                    loading={loading}
                    hasPrices={hasPrices}
                    nameHeader={t('usage_stats.api_key')}
                    cardTitle={t('usage_stats.api_key_stats')}
                />
            )}

            {hasCredentialData && credentials?.authFileMap && (
                <CredentialStatsCard
                    usage={usage}
                    loading={(usageLoading ?? loading) || credentials.loading}
                    onOpenFailures={onOpenFailures}
                    geminiKeys={credentials.geminiKeys}
                    claudeConfigs={credentials.claudeConfigs}
                    codexConfigs={credentials.codexConfigs}
                    vertexConfigs={credentials.vertexConfigs}
                    openaiProviders={credentials.openaiProviders}
                    authFileMap={credentials.authFileMap}
                    summary={summary}
                    aliases={aliases}
                />
            )}

            {showSummary && (
                <TokenBreakdownChart
                    summary={summary ?? null}
                    granularity={granularity}
                    liveSummary={liveSummary}
                    loading={loading}
                    isMobile={isMobile}
                />
            )}
        </>
    )
}

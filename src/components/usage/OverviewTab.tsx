import type { UsagePerformance, UsageSummary } from '@/services/api/usage'
import type { GeminiKeyConfig, OpenAIProviderConfig, ProviderKeyConfig } from '@/types'
import type { CredentialInfo } from '@/types/sourceInfo'
import type { ChartDimension, ModelPrice } from '@/utils/usage'
import { summaryToApiKeyStats, summaryToModelStats } from '@/utils/usage/summaryHelpers'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { CredentialStatsCard } from './CredentialStatsCard'
import type { UsagePayload } from './hooks/useUsageData'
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
    chartDimension: ChartDimension
    summary?: UsageSummary | null
    granularity?: 'hourly' | 'daily'
    liveSummary?: UsageSummary | null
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
    chartDimension,
    summary,
    granularity,
    liveSummary,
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

    const hasPrices = modelPrices ? Object.keys(modelPrices).length > 0 : false
    const hasCredentialData = !!summary?.by_credential && Object.keys(summary.by_credential).length > 0

    return (
        <>
            {/* Three metrics side by side */}
            <div className={styles.metricsGrid}>
                {(['requests', 'tokens', 'cost'] as const).map(metric => (
                    <UnifiedTrendChart
                        key={metric}
                        summary={summary ?? null}
                        granularity={granularity}
                        liveSummary={liveSummary ?? null}
                        loading={loading}
                        error={summaryError}
                        chartDimension={chartDimension}
                        isMobile={isMobile}
                        metric={metric}
                        aliases={aliases}
                    />
                ))}
            </div>

            <PerformanceTrends
                performance={performance ?? null}
                livePerformance={livePerformance ?? null}
                loading={performanceLoading ?? false}
                error={performanceError}
                liveLoading={livePerformanceLoading ?? false}
                liveError={livePerformanceError}
                granularity={granularity}
                isMobile={isMobile}
            />

            <ServiceHealthCard
                loading={heatmapLoading ?? loading}
                summary={heatmapSummary ?? null}
                paging={heatmapPaging}
                fromMs={fromMs}
                toMs={toMs}
                error={heatmapError}
                onRefresh={onRefresh}
                refreshing={refreshing}
            />

            {modelStats.length > 0 && (
                <ModelStatsCard modelStats={modelStats} loading={loading} hasPrices={hasPrices} />
            )}

            {apiKeyStats.length > 0 && (
                <ModelStatsCard
                    modelStats={apiKeyStats}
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

            <TokenBreakdownChart
                summary={summary ?? null}
                granularity={granularity}
                liveSummary={liveSummary}
                error={summaryError}
                loading={loading}
                isMobile={isMobile}
            />
        </>
    )
}

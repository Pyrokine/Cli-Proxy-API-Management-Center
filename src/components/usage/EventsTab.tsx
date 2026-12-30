import type { RequestSpeed } from '@/services/api/usage'
import type { GeminiKeyConfig, OpenAIProviderConfig, ProviderKeyConfig } from '@/types'
import type { CredentialInfo } from '@/types/sourceInfo'
import { RequestEventsDetailsCard } from './RequestEventsDetailsCard'

interface EventsTabProps {
    enabled?: boolean
    rangeLoading?: boolean
    onClearFilters?: () => void
    refreshToken?: number
    onRefreshSettled?: (token: number, error?: Error) => void
    geminiKeys: GeminiKeyConfig[]
    claudeConfigs: ProviderKeyConfig[]
    codexConfigs: ProviderKeyConfig[]
    vertexConfigs: ProviderKeyConfig[]
    openaiProviders: OpenAIProviderConfig[]
    drillDownSearch?: string
    authFileMap: Map<string, CredentialInfo>
    dateRange: { from: string; to: string }
    activePreset?: string
    aliases?: Record<string, string>
    autoRefreshConfigSeconds?: number | null
    pauseAutoRefresh?: boolean
    onVisibleDateRangeChange?: (range: { from: string; to: string }) => void
    selectedModels?: string[]
    selectedCredentials?: string[]
    selectedApiKeys?: string[]
    selectedStatus?: string
    onSelectedStatusChange?: (status: string) => void
    selectedSpeeds?: RequestSpeed[]
    onSelectedSpeedsChange?: (speeds: RequestSpeed[]) => void
    selectedRequestedSpeeds?: RequestSpeed[]
    onSelectedRequestedSpeedsChange?: (speeds: RequestSpeed[]) => void
}

export function EventsTab({
    enabled = true,
    rangeLoading,
    onClearFilters,
    refreshToken,
    onRefreshSettled,
    geminiKeys,
    claudeConfigs,
    codexConfigs,
    vertexConfigs,
    openaiProviders,
    drillDownSearch,
    authFileMap,
    dateRange,
    activePreset,
    aliases,
    autoRefreshConfigSeconds,
    pauseAutoRefresh,
    onVisibleDateRangeChange,
    selectedModels,
    selectedCredentials,
    selectedApiKeys,
    selectedStatus,
    onSelectedStatusChange,
    selectedSpeeds,
    onSelectedSpeedsChange,
    selectedRequestedSpeeds,
    onSelectedRequestedSpeedsChange,
}: EventsTabProps) {
    return (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <RequestEventsDetailsCard
                enabled={enabled}
                rangeLoading={rangeLoading}
                onClearFilters={onClearFilters}
                refreshToken={refreshToken}
                onRefreshSettled={onRefreshSettled}
                geminiKeys={geminiKeys}
                claudeConfigs={claudeConfigs}
                codexConfigs={codexConfigs}
                vertexConfigs={vertexConfigs}
                openaiProviders={openaiProviders}
                drillDownSearch={drillDownSearch}
                authFileMap={authFileMap}
                dateRange={dateRange}
                activePreset={activePreset}
                aliases={aliases}
                autoRefreshConfigSeconds={autoRefreshConfigSeconds}
                pauseAutoRefresh={pauseAutoRefresh}
                onVisibleDateRangeChange={onVisibleDateRangeChange}
                selectedModels={selectedModels}
                selectedCredentials={selectedCredentials}
                selectedApiKeys={selectedApiKeys}
                selectedStatus={selectedStatus}
                onSelectedStatusChange={onSelectedStatusChange}
                selectedSpeeds={selectedSpeeds}
                onSelectedSpeedsChange={onSelectedSpeedsChange}
                selectedRequestedSpeeds={selectedRequestedSpeeds}
                onSelectedRequestedSpeedsChange={onSelectedRequestedSpeedsChange}
            />
        </div>
    )
}

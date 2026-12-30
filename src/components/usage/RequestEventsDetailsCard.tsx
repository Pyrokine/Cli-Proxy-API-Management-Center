import { CardSkeleton } from '@/components/common/CardSkeleton'
import { Sheet, type SheetColumn } from '@/components/common/Sheet'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { EmptyState } from '@/components/ui/EmptyState'
import { Modal } from '@/components/ui/Modal'
import { Pagination } from '@/components/ui/Pagination'
import { Select } from '@/components/ui/Select'
import { ToggleSwitch } from '@/components/ui/ToggleSwitch'
import { useDebounce } from '@/hooks/useDebounce'
import { useLocalStorage } from '@/hooks/useLocalStorage'
import { usePageViewport } from '@/hooks/usePagination'
import { authFilesApi } from '@/services/api/authFiles'
import { apiClient } from '@/services/api/client'
import { logsApi, PendingRequestLogError } from '@/services/api/logs'
import {
    type EventsParams,
    type EventsResponse,
    type PricingReceipt,
    REQUEST_SPEEDS,
    type RequestLogState,
    type RequestSpeed,
    type RequestSpeedSource,
    usageApi,
    type UsageEvent,
    type UsageThinking,
} from '@/services/api/usage'
import { useConfigStore, useNotificationStore } from '@/stores'
import type { GeminiKeyConfig, OpenAIProviderConfig, ProviderKeyConfig } from '@/types'
import type { OAuthModelAliasEntry } from '@/types/oauth'
import type { CredentialInfo } from '@/types/sourceInfo'
import {
    resolveUsageEventsAutoRefreshMs,
    shouldRefreshUsageEvents,
    USAGE_EVENTS_AUTO_REFRESH_INTERVALS,
} from '@/utils/autoRefresh'
import { downloadBlob } from '@/utils/download'
import { formatDateTime, formatNumber, maskApiKey } from '@/utils/format'
import { modelKeyCandidates } from '@/utils/modelTree'
import { redactSensitiveText } from '@/utils/redaction'
import { buildSourceInfoMap, resolveSourceDisplay } from '@/utils/sourceResolver'
import {
    extractLatencyMs,
    formatDurationMs,
    formatThinkingLabel,
    isNoThinkingUsage,
    normalizeUsageThinking,
    resolveUsageTokenMetrics,
} from '@/utils/usage'
import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { useUsageBackupPassword } from './hooks/useUsageBackupPassword'
import styles from './RequestEventsDetailsCard.module.scss'
import { RequestDiagnosisDetails } from './RequestEventsDetailsCardDiagnosis'
import { diagnosisSummary, generationSpeed } from './RequestEventsDetailsCardMetrics'
import {
    createUsageEventExport,
    MAX_USAGE_EVENT_EXPORT_EVENTS,
    USAGE_EVENT_EXPORT_PAGE_SIZE,
    UsageEventExportLimitError,
} from './usageEventExport'

const STATUS_ALL = ''
const DEFAULT_PAGE_SIZE = 50
const LEGACY_MAX_EVENT_OFFSET = 100_000
const USAGE_EVENT_CSV_HEADER = [
    'timestamp',
    'model',
    'speed',
    'speed_observation_source',
    'service_tier',
    'request_service_tier',
    'requested_service_tier',
    'sent_service_tier',
    'response_service_tier',
    'request_speed',
    'response_speed',
    'client_model',
    'upstream_url',
    'response_url',
    'response_url_source',
    'response_url_status',
    'upstream_next_hop_status',
    'cache_read_reported',
    'cache_write_reported',
    'upstream_model',
    'response_model',
    'response_provider',
    'response_provider_source',
    'source',
    'auth_index',
    'provider',
    'api_key',
    'user',
    'request_id',
    'result',
    'latency_ms',
    'time_to_first_byte_ms',
    'total_duration_ms',
    'completed',
    'cache_hit_rate',
    'response_throughput_tokens_per_second',
    'thinking_intensity',
    'thinking_mode',
    'thinking_level',
    'thinking_budget',
    'input_tokens',
    'output_tokens',
    'reasoning_tokens',
    'cache_read_tokens',
    'cache_write_tokens',
    'cached_tokens',
    'total_tokens',
    'cost',
    'cost_status',
    'cost_reason',
    'billing_metadata',
    'pricing_receipt',
    'raw_api_key',
    'import_data',
    'diagnosis',
]

function formatRequestThinkingLabel(
    thinking: UsageThinking | null,
    reasoningEffort: string | null | undefined,
    lang: string,
    notRecordedLabel: string
): string {
    if (thinking) {
        const label = formatThinkingLabel(thinking, lang)
        if (label !== '-') {
            return label
        }
    }
    return reasoningEffort?.trim() || notRecordedLabel
}

type RequestEventRow = ReturnType<typeof readRequestEventFields> & {
    id: string
    detailsId: string
    timestampMs: number
    timestampLabel: string
    lang: string
    diagnosisLabel: string
    generationSpeedLabel: string
    responseUrlLabel: string
    responseUrlSourceLabel: string
    upstreamNextHopLabel: string
    speedLabel: string
    speedSourceLabel: string
    modelAliasRelations: string[]
    sourceLabel: string
    requestLogState: RequestLogState
    requestLogHomeIp: string
    latencyLabel: string
    timeToFirstByteLabel: string
    totalDurationLabel: string
    cacheHitRateLabel: string
    throughputLabel: string
    thinkingLabel: string
    thinkingRecorded: boolean
    thinkingNone: boolean
    inputTokensLabel: string
    outputTokensLabel: string
    reasoningTokensLabel: string
    cachedTokensLabel: string
    cacheReadTokensLabel: string
    cacheWriteTokensLabel: string
    totalTokensLabel: string
    costLabel: string
    costReason: string
    pricingReceiptTitle: string
}

interface RequestEventsDetailsCardProps {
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
    // Mirrored from the top FilterBar so model / credential / api-key choices
    // filter the events table instead of duplicating the dropdowns inside.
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

const encodeCsv = (value: string | number): string => {
    const text = String(value ?? '')
    const trimmedLeft = text.replace(/^\s+/, '')
    const safeText = trimmedLeft && /^[=+\-@]/.test(trimmedLeft) ? `'${text}` : text
    return `"${safeText.replace(/"/g, '""')}"`
}

type SortField =
    'timestampMs' | 'model' | 'totalTokens' | 'inputTokens' | 'outputTokens' | 'reasoningTokens' | 'cachedTokens'
type SortDir = 'asc' | 'desc'

type ModelAliasRelation = {
    channel: string
    name: string
    alias: string
    label: string
}

type ModelAliasLookup = Map<string, ModelAliasRelation[]>

function channelLabel(channel: string): string {
    const labels: Record<string, string> = {
        aistudio: 'AI Studio',
        antigravity: 'Antigravity',
        claude: 'Claude',
        codex: 'Codex',
        'gemini-cli': 'Gemini CLI',
        iflow: 'iFlow',
        openai: 'OpenAI',
        vertex: 'Vertex',
    }
    return labels[channel] ?? channel
}

function addModelAliasLookupEntry(lookup: ModelAliasLookup, key: string, relation: ModelAliasRelation): void {
    const relations = lookup.get(key) ?? []
    if (
        !relations.some(
            item => item.channel === relation.channel && item.name === relation.name && item.alias === relation.alias
        )
    ) {
        lookup.set(key, [...relations, relation])
    }
}

function buildModelAliasLookup(aliases: Record<string, OAuthModelAliasEntry[]>): ModelAliasLookup {
    const lookup: ModelAliasLookup = new Map()
    for (const [channel, entries] of Object.entries(aliases)) {
        for (const entry of entries ?? []) {
            const name = entry.name.trim()
            const alias = entry.alias.trim()
            if (!name || !alias) {
                continue
            }
            const relation = {
                channel,
                name,
                alias,
                label: `${channelLabel(channel)}: ${alias} ↔ ${name}`,
            }
            modelKeyCandidates(name).forEach(key => addModelAliasLookupEntry(lookup, key, relation))
            modelKeyCandidates(alias).forEach(key => addModelAliasLookupEntry(lookup, key, relation))
        }
    }
    return lookup
}

function resolveModelAliasRelations(model: string, lookup: ModelAliasLookup): string[] {
    return (lookup.get(model.trim().toLowerCase()) ?? []).map(item => item.label)
}

/** Append shared filter fields to a params object. API keys remain separate query
 *  values so a key containing a comma is not confused with multiple selections. */
function applyFilters(
    params: EventsParams,
    from: string,
    to: string,
    selectedModels: readonly string[],
    selectedCredentials: readonly string[],
    selectedApiKeys: readonly string[],
    searchQuery: string,
    statusFilter: string,
    speedFilters?: readonly RequestSpeed[],
    requestedSpeedFilters?: readonly RequestSpeed[]
): void {
    params.api_key_identity = 'canonical'
    if (from) {
        params.from = from
    }
    if (to) {
        params.to = to
    }
    if (selectedModels.length > 0) {
        params.model = selectedModels.join(',')
    }
    if (selectedCredentials.length > 0) {
        params.source = selectedCredentials.join(',')
    }
    if (selectedApiKeys.length > 0) {
        params.api_key = selectedApiKeys
    }
    if (searchQuery.trim()) {
        params.search = searchQuery.trim()
    }
    if (statusFilter === 'success' || statusFilter === 'failure') {
        params.status = statusFilter
    }
    if (speedFilters?.length) {
        params.speed = speedFilters
    }
    if (requestedSpeedFilters?.length) {
        params.requested_speed = requestedSpeedFilters
    }
}

function renderFailedNoUsage(t: ReturnType<typeof useTranslation>['t']) {
    return t('usage_stats.request_events_failed_no_usage', { defaultValue: '失败未返回用量' })
}

const responseDataToText = async (data: unknown): Promise<string> => {
    if (typeof Blob !== 'undefined' && data instanceof Blob) {
        return data.text()
    }
    if (typeof data === 'string') {
        return data
    }
    return String(data ?? '')
}

/** Map backend sort field name */
function toBackendSortField(field: SortField): string {
    switch (field) {
        case 'timestampMs':
            return 'timestamp'
        case 'totalTokens':
        case 'inputTokens':
        case 'outputTokens':
        case 'reasoningTokens':
        case 'cachedTokens':
            return 'tokens'
        default:
            return field
    }
}

function numberFromValue(value: number | string | null | undefined): number | null {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : null
    }
    if (typeof value === 'string' && value.trim() !== '') {
        const parsed = Number(value)
        return Number.isFinite(parsed) ? parsed : null
    }
    return null
}

function formatPercent(value: number | null, lang: string, missingText: string): string {
    if (value === null) {
        return missingText
    }
    return `${new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(value)}%`
}

function formatThroughput(value: number | null, lang: string, missingText: string): string {
    if (value === null) {
        return missingText
    }
    return `${new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(value)} tok/s`
}

function formatTokenValue(value: number | null, lang: string, missingText: string): string {
    if (value === null) {
        return missingText
    }
    return formatNumber(value, lang)
}

function formatEventCost(value: number, lang: string, currency = 'USD'): string {
    const cent = 0.01
    const subCent = value > 0 && value < cent
    try {
        return new Intl.NumberFormat(lang, {
            style: 'currency',
            currency,
            minimumFractionDigits: 2,
            maximumFractionDigits: subCent ? 6 : 4,
        }).format(value)
    } catch {
        return `${currency} ${new Intl.NumberFormat(lang, { maximumFractionDigits: 6 }).format(value)}`
    }
}

function pricingLineItemLabel(category: string, t: ReturnType<typeof useTranslation>['t']): string {
    return t(`usage_stats.request_events_pricing_category_${category}`, { defaultValue: category })
}

function formatPricingReason(reason: string | undefined, t: ReturnType<typeof useTranslation>['t']): string {
    if (!reason) {
        return ''
    }
    let translated = false
    const parts = reason.split(';').map(part => {
        switch (part.trim()) {
            case 'billing region was not reported':
            case 'The actual processing geography required for this model was not reported':
                translated = true
                return t('usage_stats.request_events_pricing_region_missing')
            case 'Additional billable operations were not fully reported for this request':
            case 'additional billing quantities or rates are incomplete':
                translated = true
                return t('usage_stats.request_events_pricing_charges_incomplete')
            default:
                return part.trim()
        }
    })
    return translated ? [...new Set(parts.filter(Boolean))].join('\n') : reason
}

function formatPricingReceiptTitle(
    receipt: PricingReceipt,
    currentCost: number | null,
    lang: string,
    t: ReturnType<typeof useTranslation>['t']
): string {
    const receiptCostMicro = nonNegativeNumber(receipt.cost_micro) ?? 0
    const receiptCost = receiptCostMicro / 1_000_000
    const currency = receipt.currency || 'USD'
    const lines = [
        `${t('usage_stats.request_events_pricing_provider', { defaultValue: 'Provider' })}: ${receipt.provider || '-'}`,
        `${t('usage_stats.request_events_pricing_model', { defaultValue: 'Model' })}: ${receipt.model || '-'} → ${
            receipt.canonical_model || '-'
        }`,
        `${t('usage_stats.request_events_pricing_source', { defaultValue: 'Source' })}: ${receipt.source || '-'}`,
        `${t('usage_stats.request_events_pricing_revision', { defaultValue: 'Revision' })}: ${
            receipt.price_revision || '-'
        }`,
        `${t('usage_stats.request_events_pricing_request_cost', { defaultValue: 'Request-time cost' })}: ${
            receipt.cost_status === 'unpriced'
                ? t('usage_stats.request_events_pricing_unpriced')
                : formatEventCost(receiptCost, lang, currency)
        }`,
        `${t('usage_stats.request_events_pricing_current_cost', { defaultValue: 'Current cost' })}: ${
            currentCost === null ? t('usage_stats.request_events_pricing_unpriced') : formatEventCost(currentCost, lang)
        }`,
    ]
    const effectiveRange = [receipt.effective_from, receipt.effective_until].filter(Boolean).join(' → ')
    if (effectiveRange) {
        lines.push(
            `${t('usage_stats.request_events_pricing_effective', { defaultValue: 'Effective' })}: ${effectiveRange}`
        )
    }
    lines.push(
        `${t('usage_stats.request_events_actual_speed')}: ${t(
            `usage_stats.request_events_speed_${receipt.speed ?? 'unknown'}`
        )}`,
        `${t('usage_stats.request_events_pricing_speed_source')}: ${
            receipt.speed_source
                ? t(`usage_stats.request_events_speed_source_${receipt.speed_source}`)
                : t('usage_stats.request_events_not_recorded')
        }`,
        `${t('usage_stats.request_events_pricing_speed_multiplier')}: ${
            typeof receipt.speed_multiplier === 'number'
                ? `×${receipt.speed_multiplier}`
                : t('usage_stats.request_events_not_recorded')
        }`
    )
    if (receipt.reference_speed) {
        const referenceSourceKeys: Record<string, string> = {
            request_speed: 'usage_stats.request_events_pricing_reference_speed_source_request_speed',
            sent_service_tier: 'usage_stats.request_events_pricing_reference_speed_source_sent_service_tier',
            requested_service_tier: 'usage_stats.request_events_pricing_reference_speed_source_request_service_tier',
            request_service_tier: 'usage_stats.request_events_pricing_reference_speed_source_request_service_tier',
        }
        const referenceSourceKey = receipt.reference_speed_source
            ? referenceSourceKeys[receipt.reference_speed_source]
            : undefined
        const referenceSource = referenceSourceKey ? t(referenceSourceKey) : receipt.reference_speed_source || ''
        lines.push(
            `${t('usage_stats.request_events_pricing_reference_speed')}: ${t(
                `usage_stats.request_events_speed_${receipt.reference_speed}`
            )}${referenceSource ? ` (${referenceSource})` : ''}`
        )
    }
    if (receipt.speed_rate_source) {
        lines.push(`${t('usage_stats.request_events_pricing_speed_rate_source')}: ${receipt.speed_rate_source}`)
    }
    const speedEffectiveRange = [receipt.speed_effective_from, receipt.speed_effective_until]
        .filter(Boolean)
        .join(' → ')
    if (speedEffectiveRange) {
        lines.push(`${t('usage_stats.request_events_pricing_speed_effective')}: ${speedEffectiveRange}`)
    }
    const contextInputTokens = numberFromValue(receipt.billing_metadata?.context_input_tokens)
    if (contextInputTokens !== null) {
        lines.push(
            `${t('usage_stats.request_events_pricing_context_input')}: ${formatNumber(contextInputTokens, lang)}`
        )
    }
    if (receipt.billing_metadata?.region) {
        lines.push(`${t('usage_stats.request_events_pricing_region')}: ${receipt.billing_metadata.region}`)
    }
    receipt.line_items.forEach(item => {
        const tokens = numberFromValue(item.tokens) ?? 0
        const itemCost = (numberFromValue(item.cost_micro) ?? 0) / 1_000_000
        const rateLabel =
            item.priced && typeof item.rate_per_million === 'number'
                ? `${item.rate_per_million}/${t('usage_stats.request_events_pricing_million_tokens', {
                      defaultValue: 'MTok',
                  })}`
                : t('usage_stats.request_events_pricing_unpriced', { defaultValue: 'Unpriced' })
        const rateDetails = [
            typeof item.base_rate_per_million === 'number'
                ? `${t('usage_stats.request_events_pricing_base_rate')}: ${item.base_rate_per_million}`
                : '',
            typeof item.speed_multiplier === 'number'
                ? `${t('usage_stats.request_events_pricing_speed_multiplier')}: ×${item.speed_multiplier}`
                : '',
        ]
            .filter(Boolean)
            .join(' · ')
        const modality = item.modality
            ? t(`usage_stats.request_events_pricing_modality_${item.modality.toLowerCase()}`, {
                  defaultValue: item.modality,
              })
            : ''
        const label = `${pricingLineItemLabel(item.category, t)}${modality ? ` (${modality})` : ''}`
        const costLabel = item.priced
            ? formatEventCost(itemCost, lang, currency)
            : t('usage_stats.request_events_pricing_unpriced')
        lines.push(
            `${label}: ${formatNumber(tokens, lang)} × ${rateLabel} = ${costLabel} [${item.rate_source}]` +
                (rateDetails ? ` (${rateDetails})` : '')
        )
    })
    receipt.additional_line_items?.forEach(item => {
        const kind = t(`usage_stats.request_events_pricing_charge_${item.kind}`, { defaultValue: item.kind })
        const unit = t(`usage_stats.request_events_pricing_unit_${item.unit}`, { defaultValue: item.unit })
        const rate =
            item.priced && typeof item.price === 'number' && typeof item.per_units === 'number'
                ? `${formatEventCost(item.price, lang, currency)} / ${formatNumber(item.per_units, lang)} ${unit}`
                : t('usage_stats.request_events_pricing_unpriced')
        const cost = item.priced
            ? formatEventCost((numberFromValue(item.cost_micro) ?? 0) / 1_000_000, lang, currency)
            : t('usage_stats.request_events_pricing_unpriced')
        lines.push(
            `${kind}${item.resolution ? ` (${item.resolution})` : ''}: ` +
                `${formatNumber(item.quantity, lang)} ${unit} × ${rate} = ${cost} [${item.rate_source}]`
        )
    })
    if (receipt.cost_reason) {
        lines.push(formatPricingReason(receipt.cost_reason, t))
    }
    return lines.join('\n')
}

function nonNegativeNumber(value: number | string | null | undefined): number | null {
    const parsed = numberFromValue(value)
    return parsed === null ? null : Math.max(parsed, 0)
}

function displayApiKey(apiKey: string, alias: string, noApiKeyLabel: string): string {
    if (!apiKey) {
        return noApiKeyLabel
    }
    if (alias) {
        return alias
    }
    return apiKey.includes('...') ? apiKey : maskApiKey(apiKey)
}

function errorMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err || '')
}

function normalizeRequestLogState(value: unknown): RequestLogState {
    switch (value) {
        case 'pending':
        case 'available':
        case 'disabled':
        case 'not_captured':
        case 'publish_failed':
        case 'expired':
        case 'legacy_unknown':
            return value
        default:
            return 'legacy_unknown'
    }
}

function requestLogStateLabel(state: RequestLogState, t: ReturnType<typeof useTranslation>['t']): string {
    switch (state) {
        case 'pending':
            return t('usage_stats.request_events_log_state_pending', { defaultValue: 'Log is being generated' })
        case 'disabled':
            return t('usage_stats.request_events_log_state_disabled', { defaultValue: 'Logging was disabled' })
        case 'not_captured':
            return t('usage_stats.request_events_log_state_not_captured', { defaultValue: 'Log was not captured' })
        case 'publish_failed':
            return t('usage_stats.request_events_log_state_publish_failed', { defaultValue: 'Log generation failed' })
        case 'expired':
            return t('usage_stats.request_events_log_state_expired', { defaultValue: 'Log has expired' })
        case 'legacy_unknown':
            return t('usage_stats.request_events_log_state_legacy_unknown', {
                defaultValue: 'Historical request has no log status',
            })
        case 'available':
            return t('usage_stats.request_events_log_state_available', { defaultValue: 'Log available' })
    }
}

function safeRequestLogFilename(requestId: string): string {
    return `request-${requestId.replace(/[^a-zA-Z0-9_.-]/g, '_')}.log`
}

function requestLogKey(requestId: string, homeIp: string): string {
    return JSON.stringify([requestId, homeIp])
}

function sanitizeUpstreamUrl(value: string | null | undefined): string {
    if (!value?.trim()) {
        return ''
    }
    try {
        const url = new URL(value)
        if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) {
            return ''
        }
        url.username = ''
        url.password = ''
        url.hash = ''
        const sensitiveName = /authorization|api[-_]?key|token|secret|credential|password|passwd|cookie|signature/i
        const sensitivePart = /(?:^|[-_])(?:key|code|state|sig)(?:$|[-_])/i
        for (const key of Array.from(url.searchParams.keys())) {
            const normalized = key.replace(/(?<lower>[a-z])(?<upper>[A-Z])/g, '$<lower>_$<upper>')
            if (sensitiveName.test(normalized) || sensitivePart.test(normalized)) {
                url.searchParams.set(key, '***')
            }
        }
        return url.toString()
    } catch {
        return ''
    }
}

function normalizeSpeedValue(value: string | null | undefined): string {
    // Match the server's strings.TrimSpace, including U+0085 and excluding U+FEFF.
    return (value ?? '').replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '').toLowerCase()
}

function requestSpeedFromValue(value: string, serviceTier = false): RequestSpeed {
    if (serviceTier && value === 'priority') {
        return 'fast'
    }
    if (serviceTier && value === 'default') {
        return 'standard'
    }
    return REQUEST_SPEEDS.find(speed => speed === value) ?? 'unknown'
}

function observedRequestSpeed(event: UsageEvent): { speed: RequestSpeed; speedSource: 'speed' | RequestSpeedSource } {
    if (event.speed != null) {
        return { speed: requestSpeedFromValue(event.speed), speedSource: 'speed' }
    }
    const responseSpeed = normalizeSpeedValue(event.response_speed)
    const fromClaude =
        normalizeSpeedValue(event.provider) === 'claude' ||
        normalizeSpeedValue(event.executor_type) === 'claudeexecutor'
    const usesSpeed = fromClaude || normalizeSpeedValue(event.request_speed) !== '' || responseSpeed !== ''
    const value = usesSpeed ? responseSpeed : normalizeSpeedValue(event.response_service_tier)
    const speed = requestSpeedFromValue(value, !usesSpeed)
    if (speed === 'unknown') {
        return { speed, speedSource: 'unknown' }
    }
    return { speed, speedSource: usesSpeed ? 'response_speed' : 'response_service_tier' }
}

const REQUEST_OBSERVATION_GROUPS = [
    {
        title: 'usage_stats.request_events_cpa_observed',
        fallback: 'Observed by CPA',
        fields: [
            ['clientModel', 'usage_stats.request_events_client_model', 'Client-requested model'],
            ['upstreamUrl', 'usage_stats.request_events_upstream_url', 'CPA request target'],
            ['responseUrlLabel', 'usage_stats.request_events_redirect_target', 'Final response URL'],
            ['responseUrlSourceLabel', 'usage_stats.request_events_response_url_source', 'Response URL source'],
            ['upstreamModel', 'usage_stats.request_events_upstream_model', 'Forwarded model'],
            ['requestServiceTier', 'usage_stats.request_events_requested_tier', 'Client-requested tier'],
            ['sentServiceTier', 'usage_stats.request_events_sent_tier', 'Forwarded tier'],
            ['requestSpeed', 'usage_stats.request_events_requested_speed', 'Requested speed'],
        ],
    },
    {
        title: 'usage_stats.request_events_upstream_reported',
        fallback: 'Reported by upstream',
        fields: [
            ['responseModel', 'usage_stats.request_events_response_model', 'Returned model'],
            ['responseProvider', 'usage_stats.request_events_response_provider', 'Reported channel'],
            ['responseProviderSource', 'usage_stats.request_events_response_provider_source', 'Channel source'],
            ['responseServiceTier', 'usage_stats.request_events_returned_tier', 'Returned tier'],
            ['responseSpeed', 'usage_stats.request_events_returned_speed', 'Returned speed'],
            ['upstreamNextHopLabel', 'usage_stats.request_events_next_hop', 'Upstream next hop'],
        ],
    },
] as const

function RequestObservationDetails({
    row,
    t,
    children,
}: {
    row: RequestEventRow
    t: ReturnType<typeof useTranslation>['t']
    children?: ReactNode
}) {
    const unknown = t('usage_stats.request_events_observation_unknown', { defaultValue: 'Unknown' })
    const completionKey = row.completed
        ? 'usage_stats.request_events_completed'
        : 'usage_stats.request_events_incomplete'
    const completion = t(row.completed === null ? 'usage_stats.request_events_not_recorded' : completionKey)
    const groups = [
        {
            title: t('usage_stats.request_events_identity'),
            fields: [
                [t('usage_stats.request_events_timestamp'), row.timestampLabel],
                [t('usage_stats.model_name'), row.model],
                [t('usage_stats.credential_name'), row.user],
                [t('usage_stats.request_events_provider'), row.sourceType || unknown],
                [t('usage_stats.request_events_api_key'), row.apiKeyMasked],
                [t('usage_stats.request_events_auth_index'), row.authIndex],
                [t('usage_stats.request_events_thinking_column'), row.thinkingLabel],
            ],
        },
        {
            title: t('usage_stats.tokens_count'),
            fields: [
                [t('usage_stats.total_tokens'), row.totalTokensLabel],
                [t('usage_stats.input_tokens'), row.inputTokensLabel],
                [t('usage_stats.output_tokens'), row.outputTokensLabel],
                [t('usage_stats.reasoning_tokens'), row.reasoningTokensLabel],
                [t('usage_stats.cached_tokens'), row.cachedTokensLabel],
                [t('usage_stats.request_events_cache_read_short'), row.cacheReadTokensLabel],
                [t('usage_stats.request_events_cache_write_short'), row.cacheWriteTokensLabel],
                [t('usage_stats.request_events_cache_hit_rate'), row.cacheHitRateLabel],
            ],
        },
        {
            title: t('usage_stats.request_events_duration'),
            fields: [
                [
                    t('usage_stats.request_events_result'),
                    `${t(row.failed ? 'stats.failure' : 'stats.success')} · ${completion}`,
                ],
                [t('usage_stats.request_events_total_duration'), row.totalDurationLabel],
                [t('usage_stats.request_events_recorded_latency'), row.latencyLabel],
                [t('usage_stats.request_events_ttfb'), row.timeToFirstByteLabel],
                [t('usage_stats.request_events_throughput'), row.throughputLabel],
                [t('diagnosis_tools.generation_speed'), row.generationSpeedLabel],
            ],
        },
    ]
    return (
        <div className={styles.requestObservationDetails}>
            {row.diagnosis ? (
                <RequestDiagnosisDetails diagnosis={row.diagnosis} failed={row.failed} lang={row.lang} t={t} />
            ) : null}
            {!row.diagnosis && row.failed && (
                <section className={styles.requestDiagnosis}>
                    <h3>{t('diagnosis_tools.title')}</h3>
                    {t('diagnosis_tools.unknown_failure')}
                </section>
            )}
            {children}
            {groups.map(({ title, fields }) => (
                <section key={title}>
                    <h3>{title}</h3>
                    <dl>
                        {fields.map(([label, value]) => (
                            <Fragment key={label}>
                                <dt>{label}</dt>
                                <dd>{value}</dd>
                            </Fragment>
                        ))}
                    </dl>
                </section>
            ))}
            <section>
                <h3>{t('usage_stats.request_events_actual_speed')}</h3>
                <span
                    className={
                        row.speed === 'unknown' ? styles.requestEventsPlainMissing : styles.requestEventsThinkingBadge
                    }
                >
                    {row.speedLabel}
                </span>
                <p className={styles.requestEventsSubline}>{row.speedSourceLabel}</p>
                {row.modelAliasRelations.map(relation => (
                    <p key={relation}>{relation}</p>
                ))}
            </section>
            {REQUEST_OBSERVATION_GROUPS.map(({ title, fallback, fields }) => (
                <section key={title}>
                    <h3>{t(title, { defaultValue: fallback })}</h3>
                    <dl>
                        {fields.map(([field, key, label]) => (
                            <Fragment key={key}>
                                <dt>{t(key, { defaultValue: label })}</dt>
                                <dd>{row[field] || unknown}</dd>
                            </Fragment>
                        ))}
                    </dl>
                </section>
            ))}
            <section className={styles.requestPricingSection}>
                <h3>{t('usage_stats.request_events_cost')}</h3>
                <div className={styles.requestEventsMetricPrimary}>{row.costLabel}</div>
                {row.costReason && <p className={styles.requestEventsCostReason}>{row.costReason}</p>}
                <h3>{t('usage_stats.request_events_pricing_receipt')}</h3>
                {row.pricingReceiptTitle ? (
                    <div className={styles.requestPricingReceipt}>{row.pricingReceiptTitle}</div>
                ) : (
                    <span>{t('usage_stats.request_events_pricing_receipt_missing')}</span>
                )}
            </section>
        </div>
    )
}

function readRequestEventFields(
    event: UsageEvent,
    sourceInfoMap: ReturnType<typeof buildSourceInfoMap>,
    authFileMap: Map<string, CredentialInfo>,
    noApiKeyLabel: string,
    aliases?: Record<string, string>
) {
    const sourceRaw = event.source || ''
    const sourceInfo = resolveSourceDisplay(sourceRaw, event.auth_index, sourceInfoMap, authFileMap, event.provider)
    const apiKey = event.api_key || ''
    const alias = event.api_key_alias?.trim() || aliases?.[apiKey]?.trim() || ''
    const source =
        aliases?.[sourceRaw]?.trim() || aliases?.[sourceInfo.displayName]?.trim() || sourceInfo.displayName.trim()
    const apiKeyMasked = displayApiKey(apiKey, alias, noApiKeyLabel)
    const user = source && source !== '-' && source !== apiKeyMasked ? source : alias || source || noApiKeyLabel
    const totalDurationMs = numberFromValue(event.total_duration_ms)
    const tokenMetrics = resolveUsageTokenMetrics(event.tokens)
    const { inputTokens, outputTokens, reasoningTokens, totalTokens } = tokenMetrics
    const legacyReadMissing = event.cache_read_reported == null && !!event.diagnosis && !tokenMetrics.cacheReadTokens
    const readMissing = event.cache_read_reported === false || legacyReadMissing
    const cacheHitTokens = readMissing ? null : tokenMetrics.cacheHitTokens

    return {
        timestamp: event.timestamp,
        diagnosis: event.diagnosis,
        model: event.model || '-',
        clientModel: event.client_model?.trim() || '',
        upstreamUrl: sanitizeUpstreamUrl(event.upstream_url),
        responseUrl: sanitizeUpstreamUrl(event.response_url),
        upstreamModel: event.upstream_model?.trim() || '',
        responseModel: event.response_model?.trim() || '',
        responseProvider: event.response_provider?.trim() || '',
        responseProviderSource: event.response_provider_source?.trim() || '',
        serviceTier: event.service_tier?.trim() || '',
        requestServiceTier:
            event.requested_service_tier?.trim() ||
            event.request_service_tier?.trim() ||
            (event.sent_service_tier ? '' : event.service_tier?.trim() || ''),
        sentServiceTier: event.sent_service_tier?.trim() || '',
        responseServiceTier: event.response_service_tier?.trim() || '',
        requestSpeed: event.request_speed?.trim() || '',
        responseSpeed: event.response_speed?.trim() || '',
        ...observedRequestSpeed(event),
        sourceRaw,
        source,
        sourceType: (event.provider?.trim() || sourceInfo.type || '').trim(),
        authIndex: event.auth_index || '-',
        apiKey,
        apiKeyMasked,
        user,
        requestId: typeof event.request_id === 'string' ? event.request_id.trim() : '',
        latencyMs: extractLatencyMs(event),
        timeToFirstByteMs: numberFromValue(event.time_to_first_byte_ms),
        totalDurationMs,
        completed: event.metadata_recorded === true && typeof event.completed === 'boolean' ? event.completed : null,
        cacheHitRate:
            inputTokens !== null && cacheHitTokens !== null && inputTokens > 0
                ? (cacheHitTokens / inputTokens) * 100
                : null,
        throughputTokensPerSecond:
            totalDurationMs !== null && totalDurationMs > 0 && outputTokens !== null
                ? outputTokens / (totalDurationMs / 1000)
                : null,
        thinking: normalizeUsageThinking(event.thinking),
        failed: event.failed,
        inputTokens,
        outputTokens,
        reasoningTokens,
        cachedTokens: readMissing || event.cache_write_reported === false ? null : tokenMetrics.cachedTokens,
        cacheReadTokens: readMissing ? null : tokenMetrics.cacheReadTokens,
        cacheWriteTokens: event.cache_write_reported === false ? null : tokenMetrics.cacheWriteTokens,
        totalTokens,
        cost: nonNegativeNumber(event.cost) ?? 0,
    }
}

function eventToRow(
    event: UsageEvent,
    index: number,
    sourceInfoMap: ReturnType<typeof buildSourceInfoMap>,
    authFileMap: Map<string, CredentialInfo>,
    lang: string,
    noApiKeyLabel: string,
    notRecordedLabel: string,
    modelAliasLookup: ModelAliasLookup,
    t: ReturnType<typeof useTranslation>['t'],
    aliases?: Record<string, string>
): RequestEventRow {
    const row = readRequestEventFields(event, sourceInfoMap, authFileMap, noApiKeyLabel, aliases)
    const timestampMs = Date.parse(event.timestamp)
    const date = Number.isNaN(timestampMs) ? null : new Date(timestampMs)
    const { speed, speedSource, thinking, cost } = row
    const pricingReceipt = event.pricing_receipt
    const responseUrlStatusKeys: Record<string, string> = {
        observed: 'usage_stats.request_events_response_url_unavailable',
        no_response: 'usage_stats.request_events_response_url_no_response',
        unavailable: 'usage_stats.request_events_response_url_unavailable',
        not_provided: 'usage_stats.request_events_response_url_not_provided',
        connection_reused: 'usage_stats.request_events_response_url_connection_reused',
    }
    const responseUrlSourceKeys: Record<string, string> = {
        http_response_request_url: 'usage_stats.request_events_response_url_source_http',
        ws_handshake_request_url: 'usage_stats.request_events_response_url_source_websocket',
        ws_connection_handshake_url: 'usage_stats.request_events_response_url_source_connection',
        bridge_final_url: 'usage_stats.request_events_response_url_source_bridge',
    }
    const responseStatus = typeof event.response_url_status === 'string' ? event.response_url_status : ''
    const responseSource = typeof event.response_url_source === 'string' ? event.response_url_source : ''
    const responseUrlStatusKey = Object.prototype.hasOwnProperty.call(responseUrlStatusKeys, responseStatus)
        ? responseUrlStatusKeys[responseStatus]
        : undefined
    const responseUrlSourceKey = Object.prototype.hasOwnProperty.call(responseUrlSourceKeys, responseSource)
        ? responseUrlSourceKeys[responseSource]
        : undefined

    let cachedTokensLabel: string
    if (event.cache_read_reported === false || (event.diagnosis && row.cacheReadTokens === null)) {
        cachedTokensLabel = t('usage_stats.request_events_cache_not_reported')
    } else if (event.cache_write_reported === false) {
        cachedTokensLabel = t('usage_stats.request_events_cache_write_not_reported')
    } else {
        cachedTokensLabel = formatTokenValue(row.cachedTokens, lang, notRecordedLabel)
    }
    const pricedCost = event.cost_status === 'unpriced' ? null : cost
    const missingDiagnosis = row.failed ? t('diagnosis_tools.unknown_failure') : ''

    return {
        ...row,
        id: `${row.requestId || event.timestamp}-${event.model}-${row.sourceRaw}-${row.authIndex}-${index}`,
        detailsId: `usage-request-details-${index}`,
        timestampMs: Number.isNaN(timestampMs) ? 0 : timestampMs,
        timestampLabel: date ? formatDateTime(date, lang) : event.timestamp || '-',
        lang,
        diagnosisLabel: row.diagnosis ? diagnosisSummary(row.diagnosis, row.failed, lang, t) : missingDiagnosis,
        generationSpeedLabel: formatThroughput(
            row.diagnosis ? generationSpeed(row.diagnosis, row.outputTokens) : null,
            lang,
            notRecordedLabel
        ),
        responseUrlLabel: row.responseUrl || (responseUrlStatusKey ? t(responseUrlStatusKey) : notRecordedLabel),
        responseUrlSourceLabel: responseUrlSourceKey ? t(responseUrlSourceKey) : notRecordedLabel,
        upstreamNextHopLabel:
            event.upstream_next_hop_status === 'not_reported'
                ? t('usage_stats.request_events_next_hop_not_reported')
                : notRecordedLabel,
        speedLabel: t(`usage_stats.request_events_speed_${speed}`, { defaultValue: speed }),
        speedSourceLabel: t(`usage_stats.request_events_speed_source_${speedSource}`),
        modelAliasRelations: resolveModelAliasRelations(event.model || '', modelAliasLookup),
        sourceRaw: row.sourceRaw || '-',
        sourceType: row.sourceType ? channelLabel(row.sourceType) : '',
        sourceLabel: row.user,
        requestLogState: normalizeRequestLogState(event.request_log_state),
        requestLogHomeIp: typeof event.request_log_home_ip === 'string' ? event.request_log_home_ip.trim() : '',
        latencyLabel: formatDurationMs(row.latencyMs, { locale: lang, invalidText: notRecordedLabel }),
        timeToFirstByteLabel: formatDurationMs(row.timeToFirstByteMs, { locale: lang, invalidText: notRecordedLabel }),
        totalDurationLabel: formatDurationMs(row.totalDurationMs, { locale: lang, invalidText: notRecordedLabel }),
        cacheHitRateLabel:
            event.cache_read_reported === false
                ? t('usage_stats.request_events_cache_not_reported')
                : formatPercent(row.cacheHitRate, lang, notRecordedLabel),
        throughputLabel: formatThroughput(row.throughputTokensPerSecond, lang, notRecordedLabel),
        thinkingLabel: formatRequestThinkingLabel(thinking, event.reasoning_effort, lang, notRecordedLabel),
        thinkingRecorded: Boolean(thinking || event.reasoning_effort?.trim()),
        thinkingNone: isNoThinkingUsage(thinking),
        inputTokensLabel: formatTokenValue(row.inputTokens, lang, notRecordedLabel),
        outputTokensLabel: formatTokenValue(row.outputTokens, lang, notRecordedLabel),
        reasoningTokensLabel: formatTokenValue(row.reasoningTokens, lang, notRecordedLabel),
        cachedTokensLabel,
        cacheReadTokensLabel:
            event.cache_read_reported === false
                ? t('usage_stats.request_events_cache_not_reported')
                : formatTokenValue(row.cacheReadTokens, lang, notRecordedLabel),
        cacheWriteTokensLabel:
            event.cache_write_reported === false
                ? t('usage_stats.request_events_cache_write_not_reported')
                : formatTokenValue(row.cacheWriteTokens, lang, notRecordedLabel),
        totalTokensLabel: formatTokenValue(row.totalTokens, lang, notRecordedLabel),
        costLabel:
            row.diagnosis?.not_dispatched === true
                ? t('diagnosis_tools.no_charge')
                : event.cost_status === 'unpriced'
                  ? t('usage_stats.request_events_pricing_unpriced')
                  : formatEventCost(cost, lang),
        costReason: row.diagnosis?.not_dispatched ? '' : formatPricingReason(event.cost_reason, t),
        pricingReceiptTitle:
            pricingReceipt && !row.diagnosis?.not_dispatched
                ? formatPricingReceiptTitle(pricingReceipt, pricedCost, lang, t)
                : '',
    }
}

export function RequestEventsDetailsCard({
    enabled = true,
    rangeLoading,
    onClearFilters,
    refreshToken = 0,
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
}: RequestEventsDetailsCardProps) {
    const { t, i18n } = useTranslation()
    const config = useConfigStore(state => state.config)
    const showNotification = useNotificationStore(state => state.showNotification)

    const { requestBackupPassword, backupPasswordDialog } = useUsageBackupPassword()

    // Shared filters come from FilterBar; free-text search is specific to this table.
    const topModels = useMemo(() => selectedModels ?? [], [selectedModels])
    const topCredentials = useMemo(() => selectedCredentials ?? [], [selectedCredentials])
    const topApiKeys = useMemo(() => selectedApiKeys ?? [], [selectedApiKeys])

    const statusFilter = selectedStatus ?? STATUS_ALL
    const speedFilters = selectedSpeeds
    const requestedSpeedFilters = selectedRequestedSpeeds
    const speedFilterKey = [speedFilters?.join(','), requestedSpeedFilters?.join(',')].join('|')
    const [searchInput, setSearchInput] = useState('')
    const debouncedSearch = useDebounce(searchInput, 300)
    const searchQuery = searchInput.trim() ? debouncedSearch : ''
    const [sortField, setSortField] = useState<SortField>('timestampMs')
    const [sortDir, setSortDir] = useState<SortDir>('desc')
    const [page, setPage] = useState(1)
    const [pageRetry, setPageRetry] = useState(0)
    const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE)

    // 自动刷新需要手动开启，并且只用于滚动的最近 24 小时范围
    const configuredAutoRefreshInterval = useMemo(
        () => resolveUsageEventsAutoRefreshMs(autoRefreshConfigSeconds ?? config?.autoRefreshInterval),
        [autoRefreshConfigSeconds, config?.autoRefreshInterval]
    )
    const [autoRefreshEnabled, setAutoRefreshEnabled] = useState(false)
    const [autoRefreshIntervalOverride, setAutoRefreshIntervalOverride] = useState<number | null>(null)
    const autoRefresh = activePreset === '24h' && autoRefreshEnabled
    const autoRefreshInterval = autoRefreshIntervalOverride ?? configuredAutoRefreshInterval
    const [autoRefreshClockMs, setAutoRefreshClockMs] = useState(() => Date.now())

    // Server-side data
    const [lastEvents, setLastEvents] = useState<{ data: EventsResponse; pageResetSignature: string } | null>(null)
    const [settledRequestSignature, setSettledRequestSignature] = useState('')
    const [fetchError, setFetchError] = useState<string>('')
    const [requestLogPreview, setRequestLogPreview] = useState<{
        id: string
        homeIp: string
        content: string
        truncated: boolean
        totalLines: number
        state?: RequestLogState | ''
        message?: string
        observations?: RequestEventRow
    } | null>(null)
    const [requestDetails, setRequestDetails] = useState<RequestEventRow | null>(null)
    const [requestLogError, setRequestLogError] = useState('')
    const [requestLogPreviewing, setRequestLogPreviewing] = useState<Set<string>>(() => new Set())
    const [requestLogDownloading, setRequestLogDownloading] = useState<Set<string>>(() => new Set())
    const [oauthModelAlias, setOauthModelAlias] = useState<Record<string, OAuthModelAliasEntry[]>>({})
    const [modelAliasError, setModelAliasError] = useState('')
    const [exportingFormat, setExportingFormat] = useState<'csv' | 'json' | null>(null)
    const eventsRequestControllerRef = useRef<AbortController | null>(null)
    const exportControllerRef = useRef<AbortController | null>(null)
    const requestLogPreviewSeqRef = useRef(0)
    const activeRequestLogPreviewRef = useRef<string | null>(null)

    // 从图表钻取时，同步搜索关键词
    const [prevDrillDown, setPrevDrillDown] = useState(drillDownSearch)
    if (prevDrillDown !== drillDownSearch) {
        setPrevDrillDown(drillDownSearch)
        if (drillDownSearch) {
            setSearchInput(drillDownSearch)
            setPage(1)
        }
    }

    const effectiveDateRange = useMemo(() => {
        if (!autoRefresh) {
            return { from: dateRange.from, to: dateRange.to }
        }
        const nowMs = Math.max(autoRefreshClockMs, Date.parse(dateRange.to) || 0)
        return {
            from: new Date(nowMs - 24 * 60 * 60 * 1000).toISOString(),
            to: new Date(nowMs).toISOString(),
        }
    }, [autoRefresh, autoRefreshClockMs, dateRange.from, dateRange.to])

    useEffect(() => {
        onVisibleDateRangeChange?.(effectiveDateRange)
    }, [effectiveDateRange, onVisibleDateRangeChange])

    const sourceInfoMap = useMemo(
        () =>
            buildSourceInfoMap({
                geminiApiKeys: geminiKeys,
                claudeApiKeys: claudeConfigs,
                codexApiKeys: codexConfigs,
                vertexApiKeys: vertexConfigs,
                openaiCompatibility: openaiProviders,
            }),
        [claudeConfigs, codexConfigs, geminiKeys, openaiProviders, vertexConfigs]
    )
    const modelAliasLookup = useMemo(() => buildModelAliasLookup(oauthModelAlias), [oauthModelAlias])

    useEffect(() => {
        if (!enabled) {
            return undefined
        }
        let cancelled = false
        authFilesApi
            .getOauthModelAlias()
            .then(data => {
                if (!cancelled) {
                    setOauthModelAlias(data)
                    setModelAliasError('')
                }
            })
            .catch(err => {
                console.warn('Failed to load model aliases:', err)
                if (!cancelled) {
                    setModelAliasError(errorMessage(err) || t('common.unknown_error'))
                }
            })
        return () => {
            cancelled = true
        }
    }, [enabled, t])

    // Reset page when filters change
    const pageResetSignature = JSON.stringify([
        topModels,
        topCredentials,
        topApiKeys,
        statusFilter,
        speedFilterKey,
        searchQuery,
        sortField,
        sortDir,
        dateRange.from,
        dateRange.to,
    ])
    const eventsData =
        lastEvents && (!fetchError || lastEvents.pageResetSignature === pageResetSignature) ? lastEvents.data : null
    const [prevPageResetSig, setPrevPageResetSig] = useState(pageResetSignature)
    if (prevPageResetSig !== pageResetSignature) {
        setPrevPageResetSig(pageResetSignature)
        setPage(1)
    }

    const eventsParams = useMemo<EventsParams>(() => {
        const params: EventsParams = {
            page,
            page_size: pageSize,
            sort: toBackendSortField(sortField),
            order: sortDir,
            view: 'compact',
        }
        applyFilters(
            params,
            effectiveDateRange.from,
            effectiveDateRange.to,
            topModels,
            topCredentials,
            topApiKeys,
            searchQuery,
            statusFilter,
            speedFilters,
            requestedSpeedFilters
        )
        return params
    }, [
        page,
        pageSize,
        sortField,
        sortDir,
        effectiveDateRange.from,
        effectiveDateRange.to,
        topModels,
        topCredentials,
        topApiKeys,
        statusFilter,
        speedFilters,
        requestedSpeedFilters,
        searchQuery,
    ])
    const eventsRequestSignature = useMemo(
        () => JSON.stringify([eventsParams, refreshToken, pageRetry]),
        [eventsParams, refreshToken, pageRetry]
    )
    const [previousDetailsSignature, setPreviousDetailsSignature] = useState(eventsRequestSignature)
    if (previousDetailsSignature !== eventsRequestSignature) {
        setPreviousDetailsSignature(eventsRequestSignature)
        setRequestDetails(null)
    }

    // Fetch events from backend
    useEffect(() => {
        if (!enabled) {
            eventsRequestControllerRef.current?.abort()
            eventsRequestControllerRef.current = null
            return undefined
        }

        const controller = new AbortController()
        eventsRequestControllerRef.current = controller

        usageApi
            .getEvents(eventsParams, { signal: controller.signal })
            .then(data => {
                if (eventsRequestControllerRef.current === controller && !controller.signal.aborted) {
                    const lastPage = Math.max(1, data.accessible_pages ?? data.total_pages)
                    if (data.page > lastPage) {
                        setPage(lastPage)
                    } else {
                        setLastEvents({ data, pageResetSignature })
                        setFetchError('')
                        setSettledRequestSignature(eventsRequestSignature)
                    }
                }
            })
            .catch((err: unknown) => {
                if (eventsRequestControllerRef.current === controller && !controller.signal.aborted) {
                    setFetchError(err instanceof Error && err.message ? err.message : 'request failed')
                    setSettledRequestSignature(eventsRequestSignature)
                }
            })
            .finally(() => {
                if (eventsRequestControllerRef.current === controller) {
                    eventsRequestControllerRef.current = null
                }
            })

        return () => {
            if (eventsRequestControllerRef.current === controller) {
                eventsRequestControllerRef.current = null
            }
            controller.abort()
        }
    }, [enabled, eventsParams, eventsRequestSignature, pageResetSignature])

    useEffect(() => {
        const scheduleEligible = shouldRefreshUsageEvents({
            activePreset,
            enabled: enabled && autoRefreshEnabled,
            page,
            sortField,
            sortDir,
            pageVisible: true,
            busy: false,
        })
        const hasOpenDetail = requestLogPreview !== null || requestDetails !== null
        const isBusyWithDialog = backupPasswordDialog || hasOpenDetail || exportingFormat !== null
        if (!scheduleEligible || pauseAutoRefresh || isBusyWithDialog) {
            return undefined
        }
        const intervalId = window.setInterval(() => {
            const busy = Boolean(eventsRequestControllerRef.current)
            if (
                shouldRefreshUsageEvents({
                    activePreset,
                    enabled: enabled && autoRefreshEnabled,
                    page,
                    sortField,
                    sortDir,
                    pageVisible: document.visibilityState === 'visible',
                    busy,
                })
            ) {
                setAutoRefreshClockMs(Date.now())
            }
        }, autoRefreshInterval)
        return () => window.clearInterval(intervalId)
    }, [
        activePreset,
        autoRefreshEnabled,
        autoRefreshInterval,
        backupPasswordDialog,
        enabled,
        exportingFormat,
        page,
        pauseAutoRefresh,
        requestLogPreview,
        requestDetails,
        sortDir,
        sortField,
    ])

    useEffect(
        () => () => {
            exportControllerRef.current?.abort()
        },
        [pageResetSignature]
    )

    const noApiKeyLabel = t('usage_stats.filter_api_key_none')
    const identityLabel = t('usage_stats.request_events_identity', { defaultValue: 'Identity' })
    const apiKeyLabel = t('usage_stats.request_events_api_key', { defaultValue: 'API Key' })
    const requestLogLabel = t('usage_stats.request_events_request_log', { defaultValue: 'Request log' })
    const missingMetadataTitle = t('usage_stats.request_events_missing_metadata_hint', {
        defaultValue: 'Historical events do not contain this metadata',
    })
    const notRecordedLabel = t('usage_stats.request_events_not_recorded', { defaultValue: 'Not recorded' })

    const rows = useMemo<RequestEventRow[]>(() => {
        if (!enabled || !eventsData?.events) {
            return []
        }
        return eventsData.events.map((event, index) =>
            eventToRow(
                event,
                index,
                sourceInfoMap,
                authFileMap,
                i18n.language,
                noApiKeyLabel,
                notRecordedLabel,
                modelAliasLookup,
                t,
                aliases
            )
        )
    }, [
        enabled,
        eventsData,
        sourceInfoMap,
        authFileMap,
        i18n.language,
        noApiKeyLabel,
        notRecordedLabel,
        modelAliasLookup,
        t,
        aliases,
    ])

    const totalCount = enabled ? (eventsData?.total ?? 0) : 0
    const fetching = enabled && settledRequestSignature !== eventsRequestSignature
    const isInitialLoading = fetching && !eventsData
    const isRefreshingRows = fetching && rows.length > 0
    const isLoading = rangeLoading || fetching
    const reportedRefreshToken = useRef(0)
    useEffect(() => {
        if (!refreshToken) {
            reportedRefreshToken.current = 0
            return
        }
        if (!enabled || isLoading || reportedRefreshToken.current === refreshToken) {
            return
        }
        reportedRefreshToken.current = refreshToken
        onRefreshSettled?.(refreshToken, fetchError ? new Error(fetchError) : undefined)
    }, [enabled, isLoading, refreshToken, fetchError, onRefreshSettled])

    const accessiblePages =
        eventsData &&
        (eventsData.accessible_pages ??
            Math.min(eventsData.total_pages, Math.floor(LEGACY_MAX_EVENT_OFFSET / eventsData.page_size) + 1))
    const { viewportProps, rememberPage } = usePageViewport(
        eventsData?.page ?? page,
        eventsData?.page_size ?? pageSize,
        enabled && (accessiblePages ?? 0) > 1,
        pageResetSignature,
        rows.length > 0 && lastEvents?.pageResetSignature === pageResetSignature
    )
    const hasSettledResults = !fetching && !fetchError
    const hasExportableRows = enabled && hasSettledResults && totalCount > 0
    const exportFilterMatchesResults = searchInput.trim() === searchQuery.trim()
    const canExport = hasExportableRows && exportFilterMatchesResults && exportingFormat === null

    const hasSpeedFilters = Boolean(speedFilters?.length || requestedSpeedFilters?.length)
    const hasSelection = topModels.length > 0 || topCredentials.length > 0 || topApiKeys.length > 0
    const hasActiveFilters = statusFilter !== STATUS_ALL || hasSpeedFilters || searchInput.trim() !== '' || hasSelection

    const handleClearFilters = () => {
        if (onClearFilters) {
            onClearFilters()
        } else {
            onSelectedStatusChange?.(STATUS_ALL)
            onSelectedSpeedsChange?.([])
            onSelectedRequestedSpeedsChange?.([])
        }
        setSearchInput('')
    }
    const clearFiltersButton = (
        <Button variant="ghost" size="sm" onClick={handleClearFilters} disabled={!hasActiveFilters}>
            {t('usage_stats.clear_filters')}
        </Button>
    )

    const buildExportParams = useCallback(
        (page: number): EventsParams => {
            const params: EventsParams = {
                page,
                page_size: USAGE_EVENT_EXPORT_PAGE_SIZE,
                sort: toBackendSortField(sortField),
                order: sortDir,
            }
            applyFilters(
                params,
                effectiveDateRange.from,
                effectiveDateRange.to,
                topModels,
                topCredentials,
                topApiKeys,
                searchQuery,
                statusFilter,
                speedFilters,
                requestedSpeedFilters
            )
            return params
        },
        [
            effectiveDateRange,
            topModels,
            topCredentials,
            topApiKeys,
            statusFilter,
            speedFilters,
            requestedSpeedFilters,
            searchQuery,
            sortField,
            sortDir,
        ]
    )

    const exportEvents = useCallback(
        async (format: 'csv' | 'json', backupPassword: string) => {
            const generation = apiClient.getAuthGeneration()
            exportControllerRef.current?.abort()
            const controller = new AbortController()
            exportControllerRef.current = controller
            setExportingFormat(format)

            try {
                const blob = await createUsageEventExport({
                    format,
                    signal: controller.signal,
                    csvHeader: USAGE_EVENT_CSV_HEADER,
                    fetchPage: async (page, signal, snapshot) => {
                        if (generation !== apiClient.getAuthGeneration()) {
                            throw new Error(t('common.connection_changed'))
                        }
                        return usageApi.getEvents(
                            { ...buildExportParams(page), export: true, export_snapshot: snapshot },
                            { signal, backupPassword }
                        )
                    },
                    formatCsvRow: event => {
                        const row = readRequestEventFields(event, sourceInfoMap, authFileMap, noApiKeyLabel, aliases)
                        return [
                            event.timestamp,
                            event.model,
                            row.speed,
                            row.speedSource,
                            event.service_tier ?? '',
                            row.requestServiceTier,
                            event.requested_service_tier ?? '',
                            row.sentServiceTier,
                            row.responseServiceTier,
                            row.requestSpeed,
                            row.responseSpeed,
                            row.clientModel,
                            row.upstreamUrl,
                            row.responseUrl,
                            event.response_url_source ?? '',
                            event.response_url_status ?? '',
                            event.upstream_next_hop_status ?? '',
                            typeof event.cache_read_reported === 'boolean' ? String(event.cache_read_reported) : '',
                            typeof event.cache_write_reported === 'boolean' ? String(event.cache_write_reported) : '',
                            row.upstreamModel,
                            row.responseModel,
                            row.responseProvider,
                            row.responseProviderSource,
                            event.source,
                            event.auth_index ?? '',
                            event.provider ?? '',
                            event.api_key,
                            row.user,
                            row.requestId,
                            event.failed ? 'failed' : 'success',
                            row.latencyMs ?? '',
                            row.timeToFirstByteMs ?? '',
                            row.totalDurationMs ?? '',
                            row.completed === null ? '' : String(row.completed),
                            row.cacheHitRate ?? '',
                            row.throughputTokensPerSecond ?? '',
                            row.thinking?.intensity ?? '',
                            row.thinking?.mode ?? '',
                            row.thinking?.level ?? '',
                            row.thinking?.budget ?? '',
                            row.inputTokens ?? '',
                            row.outputTokens ?? '',
                            row.reasoningTokens ?? '',
                            row.cacheReadTokens ?? '',
                            row.cacheWriteTokens ?? '',
                            row.cachedTokens ?? '',
                            row.totalTokens ?? '',
                            row.cost,
                            event.cost_status ?? '',
                            event.cost_reason ?? '',
                            event.billing_metadata ? JSON.stringify(event.billing_metadata) : '',
                            event.pricing_receipt ? JSON.stringify(event.pricing_receipt) : '',
                            event.raw_api_key ?? '',
                            event.import_data ?? '',
                            event.diagnosis ? JSON.stringify(event.diagnosis) : '',
                        ]
                            .map(encodeCsv)
                            .join(',')
                    },
                    formatJsonEvent: event => {
                        const { speed, speedSource } = observedRequestSpeed(event)
                        return {
                            ...event,
                            speed,
                            speed_observation_source: speedSource,
                            upstream_url: sanitizeUpstreamUrl(event.upstream_url) || undefined,
                            response_url: sanitizeUpstreamUrl(event.response_url) || undefined,
                            thinking: normalizeUsageThinking(event.thinking) ?? undefined,
                        }
                    },
                }).catch((err: unknown) => {
                    if (controller.signal.aborted) {
                        return null
                    }
                    if (err instanceof UsageEventExportLimitError) {
                        throw Object.assign(
                            new Error(
                                t('usage_stats.export_limit_exceeded', {
                                    limit: formatNumber(MAX_USAGE_EVENT_EXPORT_EVENTS, i18n.language),
                                })
                            ),
                            { cause: err }
                        )
                    }
                    throw err
                })
                if (controller.signal.aborted) {
                    return
                }
                if (generation !== apiClient.getAuthGeneration()) {
                    throw new Error(t('common.connection_changed'))
                }
                if (!blob) {
                    showNotification(t('usage_stats.request_events_no_result_title'), 'warning')
                    return
                }
                const fileTime = new Date().toISOString().replace(/[:.]/g, '-')
                downloadBlob({
                    filename: `usage-events-${fileTime}.${format}`,
                    blob,
                    revokeDelayMs: 60000,
                })
                showNotification(t('usage_stats.export_success'), 'success')
            } finally {
                if (exportControllerRef.current === controller) {
                    exportControllerRef.current = null
                    setExportingFormat(null)
                }
            }
        },
        [aliases, authFileMap, buildExportParams, i18n.language, noApiKeyLabel, showNotification, sourceInfoMap, t]
    )

    const handleExport = (format: 'csv' | 'json') =>
        requestBackupPassword({
            title: t(format === 'csv' ? 'usage_stats.export_csv' : 'usage_stats.export_json'),
            confirmText: t('usage_stats.export'),
            message: t('usage_stats.request_events_export_scope', {
                defaultValue: 'Exports the displayed time range and all table filters, including result and search',
            }),
            onConfirm: backupPassword => exportEvents(format, backupPassword),
        })

    const handleSort = useCallback((field: SortField) => {
        setSortField(prev => {
            if (prev === field) {
                setSortDir(d => (d === 'asc' ? 'desc' : 'asc'))
            } else {
                setSortDir(field === 'model' ? 'asc' : 'desc')
            }
            return field
        })
    }, [])

    const previewRequestLog = useCallback(
        async (requestId: string, homeIp: string, observations?: RequestEventRow) => {
            if (!requestId) {
                return
            }
            const key = requestLogKey(requestId, homeIp)
            ++requestLogPreviewSeqRef.current
            const seq = requestLogPreviewSeqRef.current
            const generation = apiClient.getAuthGeneration()
            const isCurrent = () =>
                requestLogPreviewSeqRef.current === seq && generation === apiClient.getAuthGeneration()
            activeRequestLogPreviewRef.current = key
            setRequestLogPreview(previous =>
                previous?.id === requestId && previous.homeIp === homeIp
                    ? previous
                    : { id: requestId, homeIp, content: '', truncated: false, totalLines: 0, observations }
            )
            setRequestLogError('')
            setRequestLogPreviewing(prev => new Set(prev).add(key))
            try {
                const preview = await logsApi.previewRequestLogById(requestId, 300, homeIp || undefined)
                if (isCurrent()) {
                    const resolvedHomeIp = preview.requestLogHomeIp || homeIp
                    activeRequestLogPreviewRef.current = requestLogKey(requestId, resolvedHomeIp)
                    setRequestLogPreview({
                        id: requestId,
                        homeIp: resolvedHomeIp,
                        content: redactSensitiveText(preview.content),
                        truncated: preview.truncated,
                        totalLines: preview.total_lines,
                        state: preview.requestLogState,
                        message: redactSensitiveText(preview.message ?? ''),
                        observations,
                    })
                }
            } catch (err) {
                if (isCurrent()) {
                    setRequestLogError(redactSensitiveText(errorMessage(err)) || t('notification.load_failed'))
                }
            } finally {
                setRequestLogPreviewing(prev => {
                    const next = new Set(prev)
                    next.delete(key)
                    return next
                })
            }
        },
        [t]
    )

    const downloadRequestLog = useCallback(
        async (requestId: string, homeIp: string) => {
            if (!requestId) {
                return
            }
            const key = requestLogKey(requestId, homeIp)
            const generation = apiClient.getAuthGeneration()
            const canUpdatePreview = () =>
                activeRequestLogPreviewRef.current === null || activeRequestLogPreviewRef.current === key
            if (canUpdatePreview()) {
                setRequestLogError('')
            }
            setRequestLogDownloading(prev => new Set(prev).add(key))
            try {
                const response = await logsApi.downloadRequestLogById(requestId, homeIp || undefined)
                const content = redactSensitiveText(await responseDataToText(response.data))
                if (generation === apiClient.getAuthGeneration()) {
                    downloadBlob({
                        filename: safeRequestLogFilename(requestId),
                        blob: new Blob([content], { type: 'text/plain' }),
                    })
                }
            } catch (err) {
                if (generation !== apiClient.getAuthGeneration()) {
                    return
                }
                const pending = err instanceof PendingRequestLogError ? err.preview : null
                const message = pending
                    ? redactSensitiveText(pending.message ?? '')
                    : redactSensitiveText(errorMessage(err)) || t('notification.download_failed')
                if (!canUpdatePreview()) {
                    showNotification(
                        `${requestId}: ${pending ? t('logs.request_log_download_pending') : message}`,
                        pending ? 'warning' : 'error'
                    )
                    return
                }
                const resolvedHomeIp = pending?.requestLogHomeIp || homeIp
                activeRequestLogPreviewRef.current = requestLogKey(requestId, resolvedHomeIp)
                setRequestLogPreview(prev => ({
                    ...(prev?.id === requestId && prev.homeIp === homeIp
                        ? prev
                        : { content: '', truncated: false, totalLines: 0 }),
                    id: requestId,
                    homeIp: resolvedHomeIp,
                    ...(pending ? { state: pending.requestLogState, message } : {}),
                }))
                setRequestLogError(pending ? '' : message)
            } finally {
                setRequestLogDownloading(prev => {
                    const next = new Set(prev)
                    next.delete(key)
                    return next
                })
            }
        },
        [showNotification, t]
    )

    const renderSortableHeader = useCallback(
        (field: SortField, label: string) => {
            const sortIndicator = sortDir === 'asc' ? ' ↑' : ' ↓'
            return (
                <button type="button" className={styles.sortHeaderButton} onClick={() => handleSort(field)}>
                    {label}
                    {sortField === field && sortIndicator}
                </button>
            )
        },
        [handleSort, sortDir, sortField]
    )

    const renderRequestLog = useCallback(
        (row: RequestEventRow) => {
            if (!row.requestId) {
                return (
                    <span className={styles.requestEventsPlainMissing} title={missingMetadataTitle}>
                        {notRecordedLabel}
                    </span>
                )
            }
            const key = requestLogKey(row.requestId, row.requestLogHomeIp)
            const stateLabel = requestLogStateLabel(row.requestLogState, t)
            const available = row.requestLogState === 'available'
            return (
                <div className={styles.requestLogActions}>
                    <span className={styles.requestEventsRequestId}>{row.requestId}</span>
                    <div className={styles.requestLogButtonRow}>
                        {!available && <span className={styles.requestEventsLogDisabled}>{stateLabel}</span>}
                        {(available || row.requestLogState === 'pending') && (
                            <Button
                                id={`${row.detailsId}-log`}
                                variant="secondary"
                                size="sm"
                                loading={requestLogPreviewing.has(key)}
                                onClick={() => void previewRequestLog(row.requestId, row.requestLogHomeIp, row)}
                            >
                                {t('usage_stats.request_events_log_preview')}
                            </Button>
                        )}
                        {available && (
                            <Button
                                variant="ghost"
                                size="sm"
                                loading={requestLogDownloading.has(key)}
                                onClick={() => void downloadRequestLog(row.requestId, row.requestLogHomeIp)}
                            >
                                {t('common.download')}
                            </Button>
                        )}
                    </div>
                </div>
            )
        },
        [
            downloadRequestLog,
            missingMetadataTitle,
            notRecordedLabel,
            previewRequestLog,
            requestLogDownloading,
            requestLogPreviewing,
            t,
        ]
    )

    const [columnPreference, setColumnPreference] = useLocalStorage<string[]>('usage.requestEvents.hiddenColumns', [])
    const optionalColumns = [
        ['timestamp', t('usage_stats.request_events_timestamp')],
        ['identity', t('usage_stats.request_events_identity')],
        ['tokens', t('usage_stats.request_events_usage_cost')],
    ] as const
    const hiddenColumns = useMemo(
        () =>
            Array.isArray(columnPreference)
                ? columnPreference.filter(key => ['timestamp', 'identity', 'tokens'].includes(key))
                : [],
        [columnPreference]
    )
    const requestEventColumns = useMemo<SheetColumn<RequestEventRow>[]>(
        () =>
            (
                [
                    {
                        key: 'timestamp',
                        header: renderSortableHeader('timestampMs', t('usage_stats.request_events_timestamp')),
                        headerClassName: `${styles.sortableHeader} ${styles.requestEventsTimestamp}`,
                        className: styles.requestEventsTimestamp,
                        cell: row => <time dateTime={row.timestamp}>{row.timestampLabel}</time>,
                    },
                    {
                        key: 'model',
                        header: renderSortableHeader('model', t('usage_stats.request_events_request_summary')),
                        headerClassName: `${styles.sortableHeader} ${styles.requestEventsModelCell}`,
                        className: styles.requestEventsModelCell,
                        cell: row => {
                            const tier = (value: string) => requestSpeedFromValue(normalizeSpeedValue(value), true)
                            const requested = row.requestSpeed
                                ? requestSpeedFromValue(normalizeSpeedValue(row.requestSpeed))
                                : tier(row.sentServiceTier || row.serviceTier || row.requestServiceTier)
                            const client = tier(row.requestServiceTier)
                            const sent = tier(row.sentServiceTier)
                            const showClient = row.requestServiceTier && client !== requested
                            const showSent = row.sentServiceTier && (sent !== client || sent !== requested)
                            return (
                                <div className={styles.requestEventsSummaryStack}>
                                    <div className={styles.requestEventsResultLine}>
                                        <strong className={styles.requestEventsModelPrimary}>{row.model}</strong>
                                        <span className={styles.requestEventsSubline}>
                                            {t('usage_stats.request_events_thinking_column')}: {row.thinkingLabel}
                                        </span>
                                    </div>
                                    <time className={styles.mobileTimestamp} dateTime={row.timestamp}>
                                        {row.timestampLabel}
                                    </time>
                                    <div className={styles.requestEventsModes}>
                                        <span>
                                            {t('usage_stats.request_events_requested_speed_filter')}:{' '}
                                            {t(`usage_stats.request_events_speed_${requested}`)}
                                        </span>
                                        <span title={row.speedSourceLabel}>
                                            {t('usage_stats.request_events_actual_speed')}: {row.speedLabel}
                                        </span>
                                    </div>
                                    {(showClient || showSent) && (
                                        <div className={styles.requestEventsMetrics}>
                                            {showClient && (
                                                <span>
                                                    {t('usage_stats.request_events_requested_tier')}:{' '}
                                                    {t(`usage_stats.request_events_speed_${client}`)}
                                                </span>
                                            )}
                                            {showSent && (
                                                <span>
                                                    {t('usage_stats.request_events_sent_tier')}:{' '}
                                                    {t(`usage_stats.request_events_speed_${sent}`)}
                                                </span>
                                            )}
                                        </div>
                                    )}
                                    {row.clientModel && row.clientModel !== row.model && (
                                        <div className={styles.requestEventsSubline}>
                                            {t('usage_stats.request_events_client_model')}: {row.clientModel}
                                        </div>
                                    )}
                                    {row.upstreamUrl && (
                                        <div className={styles.requestEventsSubline}>
                                            {t('usage_stats.request_events_upstream_url')}:{' '}
                                            {new URL(row.upstreamUrl).host}
                                        </div>
                                    )}
                                    {row.responseUrl && row.responseUrl !== row.upstreamUrl && (
                                        <div className={styles.requestEventsSubline}>
                                            {t('usage_stats.request_events_redirect_target')}:{' '}
                                            {new URL(row.responseUrl).host}
                                        </div>
                                    )}
                                    {row.upstreamModel && row.upstreamModel !== row.model && (
                                        <div className={styles.requestEventsSubline}>
                                            {t('usage_stats.request_events_upstream_model')}: {row.upstreamModel}
                                        </div>
                                    )}
                                    {row.responseModel && row.responseModel !== (row.upstreamModel || row.model) && (
                                        <div className={styles.requestEventsSubline}>
                                            {t('usage_stats.request_events_response_model')}: {row.responseModel}
                                        </div>
                                    )}
                                </div>
                            )
                        },
                    },
                    {
                        key: 'identity',
                        header: `${identityLabel} / ${apiKeyLabel}`,
                        headerClassName: styles.requestEventsCallerCell,
                        className: styles.requestEventsCallerCell,
                        cell: row => (
                            <div className={styles.requestEventsIdentityStack}>
                                <div className={styles.requestEventsIdentityLine}>
                                    {row.sourceType && (
                                        <span className={styles.requestEventsProviderChip}>{row.sourceType}</span>
                                    )}
                                    <span className={styles.requestEventsSourceText}>{row.user}</span>
                                </div>
                                <div className={styles.requestEventsApiKeyLine}>
                                    <span className={styles.requestEventsApiKeyLabel}>{apiKeyLabel}</span>
                                    <span className={styles.requestEventsApiKeyValue}>{row.apiKeyMasked}</span>
                                </div>
                            </div>
                        ),
                    },
                    {
                        key: 'result',
                        header: t('usage_stats.request_events_result_duration'),
                        headerClassName: styles.requestEventsResultCell,
                        className: styles.requestEventsResultCell,
                        cell: row => {
                            const completionKey = row.completed
                                ? 'usage_stats.request_events_completed'
                                : 'usage_stats.request_events_incomplete'
                            const duration =
                                row.totalDurationMs === null && row.latencyMs !== null
                                    ? `${t('usage_stats.request_events_recorded_latency')}: ${row.latencyLabel}`
                                    : `${t('usage_stats.request_events_total_duration')}: ${row.totalDurationLabel}`
                            return (
                                <div className={styles.requestEventsSummaryStack}>
                                    <div className={styles.requestEventsResultLine}>
                                        <span
                                            className={
                                                row.failed
                                                    ? styles.requestEventsResultFailed
                                                    : styles.requestEventsResultSuccess
                                            }
                                        >
                                            {row.failed ? t('stats.failure') : t('stats.success')}
                                        </span>
                                        {row.diagnosisLabel && (
                                            <span className={styles.diagnosisSummary}>{row.diagnosisLabel}</span>
                                        )}
                                        {(row.failed || row.completed !== true) && (
                                            <span className={styles.requestEventsSubline}>
                                                {row.completed === null ? notRecordedLabel : t(completionKey)}
                                            </span>
                                        )}
                                    </div>
                                    <div className={styles.requestEventsMetrics}>
                                        <span>
                                            {t('usage_stats.request_events_ttfb')}: {row.timeToFirstByteLabel}
                                        </span>
                                        <span>{duration}</span>
                                    </div>
                                    <div className={styles.requestEventsMetrics}>
                                        <span>
                                            {t('usage_stats.request_events_throughput')}: {row.throughputLabel}
                                        </span>
                                        {row.diagnosis && row.generationSpeedLabel !== notRecordedLabel && (
                                            <span>
                                                {t('diagnosis_tools.generation_speed')}: {row.generationSpeedLabel}
                                            </span>
                                        )}
                                    </div>
                                </div>
                            )
                        },
                    },
                    {
                        key: 'tokens',
                        header: renderSortableHeader('totalTokens', t('usage_stats.request_events_usage_cost')),
                        headerClassName: `${styles.sortableHeader} ${styles.requestEventsTokenCell}`,
                        className: styles.requestEventsTokenCell,
                        cell: row => (
                            <div className={styles.requestEventsSummaryStack}>
                                <div className={styles.requestEventsResultLine}>
                                    <span className={styles.requestEventsMetricPrimary}>{row.costLabel}</span>
                                    {row.failed && row.totalTokens === 0 ? (
                                        <span className={styles.requestEventsNoUsage}>{renderFailedNoUsage(t)}</span>
                                    ) : (
                                        <span className={styles.requestEventsMetricPrimary}>
                                            {t('usage_stats.total_tokens')}: {row.totalTokensLabel}
                                        </span>
                                    )}
                                </div>
                                <div className={styles.requestEventsMetrics}>
                                    <span>
                                        {t('usage_stats.request_events_input_short')}: {row.inputTokensLabel}
                                    </span>
                                    <span>
                                        {t('usage_stats.request_events_output_short')}: {row.outputTokensLabel}
                                    </span>
                                    <span>
                                        {t('usage_stats.request_events_reasoning_short')}: {row.reasoningTokensLabel}
                                    </span>
                                </div>
                                <div className={styles.requestEventsMetrics}>
                                    <span>
                                        {t('usage_stats.request_events_cache_read_short')}: {row.cacheReadTokensLabel}
                                    </span>
                                    <span>
                                        {t('usage_stats.request_events_cache_write_short')}: {row.cacheWriteTokensLabel}
                                    </span>
                                    <span>
                                        {t('usage_stats.request_events_cache_hit_rate')}: {row.cacheHitRateLabel}
                                    </span>
                                </div>
                            </div>
                        ),
                    },
                    {
                        key: 'details',
                        header: t('usage_stats.request_events_observation_details'),
                        headerClassName: styles.requestEventsDetailsCell,
                        className: styles.requestEventsDetailsCell,
                        cell: row => (
                            <Button
                                variant="ghost"
                                size="sm"
                                id={`${row.detailsId}-trigger`}
                                aria-haspopup="dialog"
                                aria-expanded={requestDetails?.id === row.id}
                                aria-controls={requestDetails?.id === row.id ? row.detailsId : undefined}
                                aria-label={`${t('usage_stats.request_events_observation_details')} · ${
                                    row.model
                                } · ${row.timestampLabel}`}
                                onClick={() => setRequestDetails(row)}
                            >
                                {t('common.expand')}
                            </Button>
                        ),
                    },
                ] satisfies SheetColumn<RequestEventRow>[]
            ).filter(column => !hiddenColumns.includes(column.key)),
        [apiKeyLabel, hiddenColumns, identityLabel, notRecordedLabel, renderSortableHeader, requestDetails, t]
    )

    // First-load skeleton: page=1 + no data + still fetching = haven't shown
    // anything yet. Re-fetches (page change, filter change with prior data)
    // keep the table visible.
    if (isInitialLoading) {
        return (
            <Card
                title={t('usage_stats.request_events_title')}
                className={styles.eventsCard}
                extra={hasActiveFilters ? clearFiltersButton : undefined}
            >
                <CardSkeleton variant="rows" rowCount={6} />
            </Card>
        )
    }

    return (
        <Card
            className={styles.eventsCard}
            title={t('usage_stats.request_events_title')}
            extra={
                <div className={styles.requestEventsActions}>
                    <div className={styles.autoRefreshGroup}>
                        <ToggleSwitch
                            label={t('usage_stats.auto_refresh')}
                            checked={autoRefresh}
                            onChange={value => {
                                setAutoRefreshEnabled(value)
                                if (value) {
                                    setAutoRefreshClockMs(Date.now())
                                }
                            }}
                            disabled={activePreset !== '24h'}
                        />
                        <Select
                            value={String(autoRefreshInterval)}
                            options={USAGE_EVENTS_AUTO_REFRESH_INTERVALS}
                            onChange={v => setAutoRefreshIntervalOverride(Number(v))}
                            disabled={activePreset !== '24h'}
                            fullWidth={false}
                        />
                    </div>
                    {clearFiltersButton}
                    <Button variant="secondary" size="sm" onClick={() => handleExport('csv')} disabled={!canExport}>
                        {t('usage_stats.export_csv')}
                    </Button>
                    <Button variant="secondary" size="sm" onClick={() => handleExport('json')} disabled={!canExport}>
                        {t('usage_stats.export_json')}
                    </Button>
                </div>
            }
        >
            <div className={styles.requestEventsToolbar}>
                <input
                    type="text"
                    className={styles.requestEventsSearch}
                    placeholder={t('usage_stats.request_events_search_placeholder')}
                    aria-label={t('usage_stats.request_events_search_placeholder')}
                    value={searchInput}
                    onChange={e => setSearchInput(e.target.value)}
                />
                <details className={styles.columnChooser}>
                    <summary>{t('diagnosis_tools.columns')}</summary>
                    <div>
                        {optionalColumns.map(([key, label]) => (
                            <label key={key}>
                                <input
                                    type="checkbox"
                                    checked={!hiddenColumns.includes(key)}
                                    onChange={event => {
                                        setColumnPreference(
                                            event.target.checked
                                                ? hiddenColumns.filter(value => value !== key)
                                                : [...hiddenColumns, key]
                                        )
                                    }}
                                />
                                {label}
                            </label>
                        ))}
                        <Button
                            variant="ghost"
                            size="sm"
                            disabled={!hiddenColumns.length}
                            onClick={() => setColumnPreference([])}
                        >
                            {t('diagnosis_tools.restore')}
                        </Button>
                    </div>
                </details>
                <details className={styles.requestEventsGuide}>
                    <summary>{t('usage_stats.request_events_field_guide_title')}</summary>
                    <p>{t('usage_stats.request_events_metric_guide')}</p>
                    <p>{t('diagnosis_tools.metrics')}</p>
                    <p>{t('usage_stats.request_events_speed_hint')}</p>
                    <p>{t('usage_stats.request_events_cost_guide')}</p>
                    <p>
                        {t(
                            config?.requestLog
                                ? 'usage_stats.request_events_log_enabled_guide'
                                : 'usage_stats.request_events_log_disabled_guide'
                        )}{' '}
                        <Link to="/logs">{t('logs.title')}</Link>
                    </p>
                </details>
                <span className={styles.requestEventsRefreshingHint} aria-live="polite">
                    {isRefreshingRows && t('common.loading')}
                </span>
            </div>

            {modelAliasError && (
                <div className="error-box">
                    {t('usage_stats.request_events_alias_load_failed')}: {modelAliasError}
                </div>
            )}

            {isLoading && rows.length === 0 ? (
                <div className={styles.hint}>{t('common.loading')}</div>
            ) : fetchError && rows.length === 0 ? (
                <EmptyState
                    title={t('usage_stats.request_events_error_title', '加载失败')}
                    description={fetchError}
                    action={
                        <Button variant="secondary" size="sm" onClick={() => setPageRetry(prev => prev + 1)}>
                            {t('common.retry')}
                        </Button>
                    }
                />
            ) : totalCount === 0 ? (
                <EmptyState
                    title={t(
                        hasActiveFilters
                            ? 'usage_stats.request_events_no_result_title'
                            : 'usage_stats.request_events_empty_title'
                    )}
                    description={t(
                        hasActiveFilters
                            ? 'usage_stats.request_events_no_result_desc'
                            : 'usage_stats.request_events_empty_desc'
                    )}
                />
            ) : (
                <div className={styles.cardLoadingShell}>
                    <Sheet
                        className={styles.eventsSheet}
                        rows={rows}
                        columns={requestEventColumns}
                        rowKey={row => row.id}
                        status="ready"
                        pageViewport={viewportProps}
                        tableWrapClassName={styles.requestEventsTableWrapper}
                        tableClassName={styles.table}
                    />

                    {accessiblePages != null && eventsData && accessiblePages < eventsData.total_pages && (
                        <div className={styles.hint}>
                            {t('usage_stats.request_events_paging_limit', {
                                maxPage: formatNumber(accessiblePages, i18n.language),
                                defaultValue:
                                    'Pages 1–{{maxPage}} are available; ' +
                                    'narrow the time range or filters to see more matches',
                            })}
                        </div>
                    )}
                    <Pagination
                        total={totalCount}
                        page={eventsData?.page ?? page}
                        pageSize={eventsData?.page_size ?? pageSize}
                        maxPage={accessiblePages ?? undefined}
                        onPageChange={next => {
                            if (next !== eventsData?.page) {
                                rememberPage()
                            }
                            if (next === page && fetchError && !fetching) {
                                setPageRetry(prev => prev + 1)
                            } else {
                                setPage(next)
                            }
                        }}
                        onPageSizeChange={setPageSize}
                    />
                    {!fetching && fetchError && (
                        <div className="error-box" role="alert">
                            {t('usage_stats.request_events_page_load_failed', {
                                requested: page,
                                shown: eventsData?.page ?? page,
                                defaultValue:
                                    'Could not load page {{requested}}; ' +
                                    'showing the last loaded results (page {{shown}})',
                            })}
                            : {fetchError}{' '}
                            <Button variant="secondary" size="sm" onClick={() => setPageRetry(prev => prev + 1)}>
                                {t('common.retry')}
                            </Button>
                        </div>
                    )}
                </div>
            )}

            {backupPasswordDialog}

            {requestDetails && enabled && (
                <Modal
                    open
                    title={t('usage_stats.request_events_observation_details')}
                    onClose={() => setRequestDetails(null)}
                    width={960}
                    className={styles.requestDetailsPanel}
                    overlayClassName={styles.requestDetailsOverlay}
                    initialFocusId={requestDetails.detailsId}
                    returnFocusId={`${requestDetails.detailsId}-trigger`}
                >
                    <div id={requestDetails.detailsId} tabIndex={0}>
                        <RequestObservationDetails row={requestDetails} t={t}>
                            <section className={styles.requestLogSection}>
                                <h3>{requestLogLabel}</h3>
                                {renderRequestLog(requestDetails)}
                            </section>
                        </RequestObservationDetails>
                    </div>
                </Modal>
            )}

            <Modal
                open={requestLogPreview !== null && enabled}
                returnFocusId={
                    requestDetails &&
                    !requestLogPreviewing.has(requestLogKey(requestDetails.requestId, requestDetails.requestLogHomeIp))
                        ? `${requestDetails.detailsId}-log`
                        : requestDetails?.detailsId
                }
                closeDisabled={
                    requestLogPreview !== null &&
                    requestLogDownloading.has(requestLogKey(requestLogPreview.id, requestLogPreview.homeIp))
                }
                onClose={() => {
                    ++requestLogPreviewSeqRef.current
                    activeRequestLogPreviewRef.current = null
                    setRequestLogPreview(null)
                    setRequestLogError('')
                }}
                title={
                    requestLogPreview
                        ? t('usage_stats.request_events_log_title', {
                              id: requestLogPreview.id,
                              defaultValue: `Request log ${requestLogPreview.id}`,
                          })
                        : ''
                }
                width={860}
                className={styles.requestLogPreviewModal}
                footer={
                    <>
                        <Button
                            variant="secondary"
                            disabled={
                                requestLogPreview !== null &&
                                requestLogDownloading.has(requestLogKey(requestLogPreview.id, requestLogPreview.homeIp))
                            }
                            onClick={() => {
                                ++requestLogPreviewSeqRef.current
                                activeRequestLogPreviewRef.current = null
                                setRequestLogPreview(null)
                                setRequestLogError('')
                            }}
                        >
                            {t('common.close')}
                        </Button>
                        {requestLogPreview && (requestLogPreview.state === 'pending' || requestLogError) && (
                            <Button
                                variant="secondary"
                                loading={requestLogPreviewing.has(
                                    requestLogKey(requestLogPreview.id, requestLogPreview.homeIp)
                                )}
                                onClick={() =>
                                    void previewRequestLog(
                                        requestLogPreview.id,
                                        requestLogPreview.homeIp,
                                        requestLogPreview.observations
                                    )
                                }
                            >
                                {t('common.retry')}
                            </Button>
                        )}
                        <Button
                            onClick={() => {
                                if (requestLogPreview?.id) {
                                    void downloadRequestLog(requestLogPreview.id, requestLogPreview.homeIp)
                                }
                            }}
                            loading={
                                requestLogPreview
                                    ? requestLogDownloading.has(
                                          requestLogKey(requestLogPreview.id, requestLogPreview.homeIp)
                                      )
                                    : false
                            }
                            disabled={
                                !requestLogPreview?.id ||
                                requestLogPreviewing.has(
                                    requestLogKey(requestLogPreview.id, requestLogPreview.homeIp)
                                ) ||
                                Boolean(requestLogPreview.state && requestLogPreview.state !== 'available')
                            }
                        >
                            {t('common.download')}
                        </Button>
                    </>
                }
            >
                {requestLogError && (
                    <div className={styles.requestLogError} role="alert">
                        {requestLogError}
                    </div>
                )}
                {requestLogPreview?.state && requestLogPreview.state !== 'available' && (
                    <div className={styles.hint} role="status">
                        {requestLogStateLabel(requestLogPreview.state, t)}
                        {requestLogPreview.message && <> · {requestLogPreview.message}</>}
                    </div>
                )}
                {requestLogPreview &&
                    requestLogPreviewing.has(requestLogKey(requestLogPreview.id, requestLogPreview.homeIp)) &&
                    !requestLogPreview.content && <div className={styles.hint}>{t('common.loading')}</div>}
                {requestLogPreview?.content && (
                    <>
                        <div className={styles.requestLogPreviewMeta}>
                            <span>
                                {t('usage_stats.request_events_log_lines', {
                                    count: requestLogPreview.totalLines,
                                    defaultValue: `${requestLogPreview.totalLines} lines`,
                                })}
                            </span>
                            {requestLogPreview.truncated && (
                                <span>
                                    {t('usage_stats.request_events_log_truncated', {
                                        defaultValue: 'Preview truncated, download for the full log',
                                    })}
                                </span>
                            )}
                        </div>
                        <pre className={styles.requestLogPreview} tabIndex={0}>
                            {requestLogPreview.content}
                        </pre>
                    </>
                )}
                {requestLogPreview?.observations && (
                    <details>
                        <summary tabIndex={0}>{t('usage_stats.request_events_observation_details')}</summary>
                        <RequestObservationDetails row={requestLogPreview.observations} t={t} />
                    </details>
                )}
            </Modal>
        </Card>
    )
}

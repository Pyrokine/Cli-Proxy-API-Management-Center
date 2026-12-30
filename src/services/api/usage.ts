/**
 * 使用统计相关 API
 */

import i18n from '@/i18n'
import { HttpStatusCode } from 'axios'
import { apiClient, MUTATION_TARGET_REACHED } from './client'

const USAGE_TIMEOUT_MS = 60 * 1000

interface UsageBackupOptions {
    signal?: AbortSignal
    backupPassword?: string
}

function backupPasswordHeaders(value?: string): Record<string, string> | undefined {
    if (value === undefined) {
        return undefined
    }
    const password = value.trim()
    if (!password) {
        throw new Error(i18n.t('usage_stats.backup_password_required'))
    }
    if (/^[ -~]+$/.test(password)) {
        return { 'X-Usage-Backup-Key': password }
    }
    // Browser request headers cannot carry arbitrary UTF-8 bytes.
    const bytes = new TextEncoder().encode(password)
    return { 'X-Usage-Backup-Key-Base64': btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join('')) }
}

/**
 * 把 datetime-local 字符串(浏览器按本地时区填写,无 timezone 后缀)
 * 转成带 Z 的 ISO UTC 字符串,后端 parseTimeParam 优先匹配 RFC3339,
 * 这样就消除了"前端选 10:15 本地、后端当 10:15 UTC 处理"造成的偏移
 *
 * 已经带时区后缀(toISOString 输出或手动带 ±hh:mm)的字符串透传,
 * 让 hook 的 reload({from: precomputedIso}) 这类用法不被双转换
 *
 */
function localToIsoUtc(value: string): string {
    if (!value) {
        return value
    }
    if (/Z$|[+-]\d{2}:?\d{2}$/.test(value)) {
        return value
    }
    // datetime-local input 没有秒,补 :00 或 T00:00 让 Date 解析稳定
    const normalized = value.includes('T') ? value : `${value}T00:00`
    const d = new Date(normalized)
    if (Number.isNaN(d.getTime())) {
        return value
    }
    return d.toISOString()
}

function appendQueryValues(
    searchParams: URLSearchParams,
    name: string,
    value: string | readonly string[] | undefined
): void {
    if (typeof value !== 'string') {
        value?.forEach(item => {
            if (item.trim()) {
                searchParams.append(name, item)
            }
        })
        return
    }
    if (value.trim()) {
        searchParams.set(name, value)
    }
}

function speedFilterValues(speed: RequestSpeedFilter | undefined): RequestSpeed[] {
    if (typeof speed === 'string') {
        return speed ? [speed] : []
    }
    return [...new Set(speed)]
}

function validateSpeedFilter(payload: unknown, speeds: readonly RequestSpeed[]): void {
    if (speeds.length === 0) {
        return
    }
    if (payload && typeof payload === 'object') {
        if (speeds.length === 1 && 'speed_filter' in payload && payload.speed_filter === speeds[0]) {
            return
        }
        if (speeds.length > 1 && 'speed_filters' in payload) {
            const echo = payload.speed_filters
            if (Array.isArray(echo) && echo.length === speeds.length && speeds.every(speed => echo.includes(speed))) {
                return
            }
        }
    }
    throw new Error(i18n.t('usage_stats.request_events_speed_filter_unsupported'))
}

function rethrowSpeedFilterError(error: unknown, speeds: readonly RequestSpeed[]): never {
    const failure = error as { status?: number; data?: { error?: string } } | null
    if (
        speeds.length > 1 &&
        failure?.status === HttpStatusCode.BadRequest &&
        failure.data?.error === 'invalid speed parameter'
    ) {
        throw new Error(i18n.t('usage_stats.request_events_speed_filter_unsupported'))
    }
    throw error
}

function validateRequestedSpeedFilter(payload: unknown, speeds: readonly RequestSpeed[]): void {
    if (speeds.length === 0) {
        return
    }
    if (payload && typeof payload === 'object') {
        if (
            speeds.length === 1 &&
            'requested_speed_filter' in payload &&
            payload.requested_speed_filter === speeds[0]
        ) {
            return
        }
        if (speeds.length > 1 && 'requested_speed_filters' in payload) {
            const echo = payload.requested_speed_filters
            if (Array.isArray(echo) && echo.length === speeds.length && speeds.every(speed => echo.includes(speed))) {
                return
            }
        }
    }
    throw new Error(i18n.t('usage_stats.request_events_requested_speed_filter_unsupported'))
}

function rethrowRequestedSpeedFilterError(error: unknown, speeds: readonly RequestSpeed[]): never {
    const failure = error as { status?: number; data?: { error?: string } } | null
    if (
        speeds.length > 1 &&
        failure?.status === HttpStatusCode.BadRequest &&
        failure.data?.error === 'invalid requested_speed parameter'
    ) {
        throw new Error(i18n.t('usage_stats.request_events_requested_speed_filter_unsupported'))
    }
    throw error
}

interface UsageImportResponse {
    added?: number
    skipped?: number
    total_requests?: number
    failed_requests?: number
    warning?: string

    [key: string]: unknown
}

export interface UsageRetention {
    days: number
    max_db_size_mb?: number
    warning_threshold_pct?: number
}

export interface UsageStorageUpgradeStatus {
    status: 'idle' | 'running' | 'complete' | 'error'
    running: boolean
    processed_events?: number
    total_events?: number
    percent?: number
    started_at?: string
    updated_at?: string
    completed_at?: string
    error?: string
}

interface TrimResponse {
    status: string
    deleted?: number
}

export interface UsageStorage {
    state: 'persistent' | 'memory' | 'error' | 'capped' | 'disabled'
    persistent: boolean
    statistics_enabled: boolean
    last_write_failure?: string
    pending_events: number
    rejected_events: number
    write_failed: boolean
}

export interface UsageDBSize {
    storage?: UsageStorage
    size_bytes: number
    max_size_bytes?: number
    warning_threshold_pct?: number
    warning?: boolean
    capped?: boolean
}

type DBSizeReadback = { data: UsageDBSize } | { error: string }

interface TrimPreviewDateRange {
    oldest: string
    newest: string
}

interface TrimPreviewFile {
    date: string
    size_bytes: number
}

interface TrimPreviewResponse {
    preview_id?: string
    cutoff?: string
    days?: number
    event_count?: number
    files_count: number
    total_size_bytes: number
    date_range?: TrimPreviewDateRange
    details: TrimPreviewFile[]
}

export interface SummaryTokens {
    input: number
    output: number
    cached: number
    cache_read?: number
    cache_write?: number
    cache_hit?: { input_tokens: number; cache_read_tokens: number }
    reasoning: number
    total: number
}

interface SummaryCostCoverageCount {
    requests: number
    tokens: number
}

interface SummaryCostCoverage {
    complete: SummaryCostCoverageCount
    partial: SummaryCostCoverageCount
    unpriced: SummaryCostCoverageCount
}

export interface SummaryTotals {
    requests: number
    success: number
    failure: number
    tokens: SummaryTokens
    cost: number
    cost_coverage?: SummaryCostCoverage
    average_latency_ms?: number | null
    total_latency_ms?: number | null
    latency_sample_count?: number
}

export interface SummaryModelStats {
    requests: number
    success: number
    failure: number
    tokens: SummaryTokens
    cost: number
    cost_coverage?: SummaryCostCoverage
    average_latency_ms?: number | null
    total_latency_ms?: number | null
    latency_sample_count?: number
}

export interface SummaryCredentialStats {
    success: number
    failure: number
    /** The upstream vendor and safe source display. Empty/undefined for legacy
     *  payloads. Current responses also provide a stable, type-aware filter key;
     *  the map key is reserved for unique chart labels. */
    provider?: string
    source?: string
    source_kind?: 'api_key' | 'identity'
    filter_key?: string
}

export interface SummaryApiKeyStats {
    alias?: string
    display_name?: string
    requests: number
    success: number
    failure: number
    tokens: SummaryTokens
    cost: number
    cost_coverage?: SummaryCostCoverage
    average_latency_ms?: number | null
    total_latency_ms?: number | null
    latency_sample_count?: number
}

export interface SummaryProviderStats {
    provider: string
    requests: number
    success: number
    failure: number
    error_rate: number
}

export interface SummaryTimePoint {
    time: string
    requests: number
    success: number
    failure: number
    tokens: SummaryTokens
    cost: number
    has_cost: boolean
}

export interface UsageSummary extends OverviewFilterResponse {
    period: { from: string; to: string; granularity?: 'hourly' | 'daily' }
    totals: SummaryTotals
    by_model: Record<string, SummaryModelStats>
    by_credential: Record<string, SummaryCredentialStats>
    by_provider?: Record<string, SummaryProviderStats>
    by_api_key: Record<string, SummaryApiKeyStats>
    by_auth_index?: Record<string, SummaryApiKeyStats>
    time_series: SummaryTimePoint[]
    time_series_by_model: Record<string, SummaryTimePoint[]>
    time_series_by_credential: Record<string, SummaryTimePoint[]>
    time_series_by_api_key: Record<string, SummaryTimePoint[]>
    time_series_by_auth_index?: Record<string, SummaryTimePoint[]>
}

export interface EventTokens {
    input_tokens: number
    output_tokens: number
    cached_tokens: number
    cache_tokens?: number | string | null
    cache_read_tokens?: number | string | null
    cache_write_tokens?: number | string | null
    reasoning_tokens: number
    total_tokens: number
}

export interface UsageThinking {
    intensity?: string
    mode?: string
    level?: string
    budget?: number
}

export type RequestLogState =
    'pending' | 'available' | 'disabled' | 'not_captured' | 'publish_failed' | 'expired' | 'legacy_unknown'

export type RequestLogLocation = 'local' | 'home'
export type UsageCostStatus = 'complete' | 'partial' | 'unpriced'

export const REQUEST_SPEEDS = ['standard', 'fast', 'ultrafast', 'flex', 'batch', 'unknown'] as const
export type RequestSpeed = (typeof REQUEST_SPEEDS)[number]
export type RequestSpeedFilter = RequestSpeed | '' | readonly RequestSpeed[]
export type RequestSpeedSource = 'response_speed' | 'response_service_tier' | 'unknown'

type PricingLineItemCategory =
    | 'uncached_input'
    | 'cache_read'
    | 'cache_write_5m'
    | 'cache_write_1h'
    | 'cache_write_30m'
    | 'cache_write_12h'
    | 'cache_write_unknown'
    | 'output'
    | 'reasoning'
    | 'unclassified'

export interface PricingCoverage {
    uncached_input_tokens?: number | string
    cache_read_tokens?: number | string
    cache_write_5m_tokens?: number | string
    cache_write_1h_tokens?: number | string
    cache_write_30m_tokens?: number | string
    cache_write_12h_tokens?: number | string
    cache_write_unknown_tokens?: number | string
    output_tokens?: number | string
    reasoning_tokens?: number | string
    unclassified_tokens?: number | string
    priced_tokens: number | string
    unpriced_tokens: number | string
    total_tokens: number | string
}

export interface UsageBillingMetadata {
    schema_version: number
    context_input_tokens?: number | string | null
    region?: string
    region_source?: string
    modalities?: Array<{ category: string; modality: string; tokens: number | string }>
    charges?: Array<{ kind: string; unit: string; quantity: number; resolution?: string }>
    charges_reported: boolean
}

export interface PricingAdditionalLineItem {
    kind: string
    unit: string
    quantity: number
    resolution?: string
    price?: number
    per_units?: number
    rate_source: string
    cost_micro: number | string
    priced: boolean
}

export interface PricingLineItem {
    category: PricingLineItemCategory
    modality?: string
    tokens: number | string
    rate_per_million?: number
    base_rate_per_million?: number
    speed_multiplier?: number
    rate_source: string
    cost_micro: number | string
    priced: boolean
}

export interface PricingReceipt {
    schema_version: number
    captured_at: string
    priced_at: string
    provider: string
    model: string
    canonical_model: string
    price_revision?: string
    source: string
    currency: string
    effective_from?: string
    effective_until?: string
    speed?: RequestSpeed
    speed_source?: RequestSpeedSource
    reference_speed?: RequestSpeed
    reference_speed_source?: string
    speed_multiplier?: number
    speed_rate_source?: string
    speed_effective_from?: string
    speed_effective_until?: string
    cost_micro: number | string
    cost_status: UsageCostStatus
    cost_reason?: string
    coverage: PricingCoverage
    line_items: PricingLineItem[]
    billing_metadata?: UsageBillingMetadata | null
    cache_read_reported?: boolean | null
    cache_write_reported?: boolean | null
    condition_ids?: string[]
    additional_line_items?: PricingAdditionalLineItem[]
}

interface UsageFailureSummary {
    category?: string
    stage?: string
    status_code?: number
    retry_after_ms?: number
    retry_at?: string
}

interface UsageRequestAttempt extends UsageFailureSummary {
    provider?: string
    model?: string
    transport?: 'http' | 'websocket' | 'websocket_relay'
    method?: string
    sent_speed?: string
    outcome?: 'completed' | 'failed' | 'unknown'
    upstream_url?: string
    response_url?: string
    response_url_source?: string
    started_at?: string
    headers_ms?: number
    first_output_ms?: number
    generation_ms?: number
    duration_ms?: number
}

interface UsageRequestDiagnosis extends UsageFailureSummary {
    not_dispatched?: boolean
    received_at?: string
    routing_ms?: number
    attempts?: UsageRequestAttempt[]
    omitted?: number
}

export interface UsageEvent {
    diagnosis?: UsageRequestDiagnosis | null
    /** Opaque canonical backup data; re-import requires the key used for export. */
    import_data?: string
    raw_api_key?: string
    timestamp: string
    model: string
    source: string
    auth_index: string
    api_key: string
    api_key_alias?: string
    provider?: string
    latency_ms?: number | string | null
    request_id?: string | null
    request_log_state?: RequestLogState | null
    request_log_location?: RequestLogLocation | null
    request_log_file_name?: string | null
    request_log_home_ip?: string | null
    request_log_reason?: string | null
    request_log_revision?: number | string | null
    request_log_updated_at?: string | null
    time_to_first_byte_ms?: number | string | null
    total_duration_ms?: number | string | null
    completed?: boolean | null
    metadata_recorded?: boolean | null
    reasoning_effort?: string | null
    service_tier?: string | null
    speed?: RequestSpeed | null
    request_service_tier?: string | null
    requested_service_tier?: string | null
    sent_service_tier?: string | null
    response_service_tier?: string | null
    executor_type?: string | null
    request_speed?: string | null
    response_speed?: string | null
    cache_read_reported?: boolean | null
    cache_write_reported?: boolean | null
    billing_metadata?: UsageBillingMetadata | null
    client_model?: string | null
    upstream_url?: string | null
    response_url?: string | null
    response_url_source?: string | null
    response_url_status?: string | null
    upstream_next_hop_status?: string | null
    upstream_model?: string | null
    response_model?: string | null
    response_provider?: string | null
    response_provider_source?: string | null
    thinking?: UsageThinking | null
    tokens: EventTokens
    cost?: number
    cost_status?: UsageCostStatus
    cost_reason?: string
    pricing_receipt?: PricingReceipt
    failed: boolean
}

export interface EventsParams {
    /** Include canonical data only for the explicit download action. */
    export?: boolean
    export_snapshot?: string
    from?: string
    to?: string
    page?: number
    page_size?: number
    model?: string
    source?: string
    api_key?: string | readonly string[]
    api_key_identity?: 'canonical'
    status?: 'success' | 'failure' | ''
    speed?: RequestSpeedFilter
    requested_speed?: RequestSpeedFilter
    search?: string
    request_id?: string
    sort?: string
    order?: 'asc' | 'desc'
    view?: 'compact'
}

interface SpeedFilterResponse {
    speed_filter?: RequestSpeed
    speed_filters?: RequestSpeed[]
    requested_speed_filter?: RequestSpeed
    requested_speed_filters?: RequestSpeed[]
}

interface OverviewFilterResponse extends SpeedFilterResponse {
    status_filter?: 'success' | 'failure'
}

export interface EventsResponse extends SpeedFilterResponse {
    export_snapshot?: string
    events: UsageEvent[]
    total: number
    page: number
    page_size: number
    total_pages: number
    accessible_pages?: number
    request_id_filter?: string
}

export interface PerformanceStatValues {
    mean: number | null
    p50: number | null
    p95: number | null
    p99: number | null
    count: number
}

export type PerformanceMetric = 'throughput' | 'ttft' | 'duration'
export type PerformanceGroupBy = 'model' | 'credential' | 'api_key'

export interface PerformanceBucket {
    start: string
    end: string
    throughput: PerformanceStatValues
    ttft: PerformanceStatValues
    duration: PerformanceStatValues
}

export interface PerformanceMetricSummary {
    throughput: PerformanceStatValues
    ttft: PerformanceStatValues
    duration: PerformanceStatValues
}

export interface UsagePerformance extends OverviewFilterResponse {
    available: boolean
    period: { from: string; to: string; granularity?: 'hourly' | 'daily' }
    buckets: PerformanceBucket[]
    summary?: PerformanceMetricSummary
    group_by?: PerformanceGroupBy
    groups?: Record<string, PerformanceBucket[]>
}

interface UsageQueryParams {
    from?: string
    to?: string
    granularity?: 'hourly' | 'daily'
    model?: string
    credential?: string
    api_key?: string | readonly string[]
    api_key_identity?: 'canonical'
    status?: EventsParams['status']
    speed?: readonly RequestSpeed[]
    requested_speed?: readonly RequestSpeed[]
}

export interface PerformanceParams extends UsageQueryParams {
    group_by?: PerformanceGroupBy
}

export interface UsageSummaryParams extends UsageQueryParams {
    groups?: 'none' | 'all'
    auth_index_groups?: boolean
    auth_index_granularity?: '10m' | 'hourly' | 'daily'
}

function usageQueryParams(params?: UsageQueryParams) {
    const query = new URLSearchParams()
    if (params?.from) {
        query.set('from', localToIsoUtc(params.from))
    }
    if (params?.to) {
        query.set('to', localToIsoUtc(params.to))
    }
    if (params?.granularity) {
        query.set('granularity', params.granularity)
    }
    if (params?.model) {
        query.set('model', params.model)
    }
    appendQueryValues(query, 'api_key', params?.api_key)
    if (params?.credential) {
        query.set('credential', params.credential)
    }
    if (params?.api_key_identity) {
        query.set('api_key_identity', params.api_key_identity)
    }
    if (params?.status) {
        query.set('status', params.status)
    }
    const speeds = speedFilterValues(params?.speed)
    const requestedSpeeds = speedFilterValues(params?.requested_speed)
    appendQueryValues(query, 'speed', speeds)
    appendQueryValues(query, 'requested_speed', requestedSpeeds)
    // 旧服务端会忽略不认识的条件，显示统计前先确认实际采用的筛选
    const validate = (response: OverviewFilterResponse) => {
        validateSpeedFilter(response, speeds)
        validateRequestedSpeedFilter(response, requestedSpeeds)
        if (params?.status && response.status_filter !== params.status) {
            throw new Error(i18n.t('usage_stats.status_filter_unsupported'))
        }
    }
    return { searchParams: query, validate }
}

function eventQueryParams(params?: EventsParams) {
    const searchParams = new URLSearchParams()
    if (params?.from) {
        searchParams.set('from', localToIsoUtc(params.from))
    }
    if (params?.to) {
        searchParams.set('to', localToIsoUtc(params.to))
    }
    for (const key of ['page', 'page_size', 'model', 'source'] as const) {
        if (params?.[key]) {
            searchParams.set(key, String(params[key]))
        }
    }
    appendQueryValues(searchParams, 'api_key', params?.api_key)
    if (params?.api_key_identity) {
        searchParams.set('api_key_identity', params.api_key_identity)
    }
    if (params?.status) {
        searchParams.set('status', params.status)
    }
    const speeds = speedFilterValues(params?.speed)
    appendQueryValues(searchParams, 'speed', speeds)
    const requestedSpeeds = speedFilterValues(params?.requested_speed)
    appendQueryValues(searchParams, 'requested_speed', requestedSpeeds)
    if (params?.export) {
        searchParams.set('export', 'true')
        if (params.export_snapshot) {
            searchParams.set('export_snapshot', params.export_snapshot)
        }
    }
    for (const key of ['search', 'request_id', 'sort', 'order', 'view'] as const) {
        if (params?.[key]) {
            searchParams.set(key, params[key])
        }
    }
    return { qs: searchParams.toString(), speeds, requestedSpeeds }
}

export const usageApi = {
    getStorageUpgradeStatus: (options: { signal?: AbortSignal } = {}) =>
        apiClient.get<UsageStorageUpgradeStatus>('/usage/storage-upgrade', options),

    /**
     * 获取使用统计原始数据
     */
    getUsage: () => apiClient.get<Record<string, unknown>>('/usage', { timeout: USAGE_TIMEOUT_MS }),

    /**
     * 导出使用统计快照,可选筛选
     * 不传 filters 或全部为空 = 导出全量
     */
    exportUsage: async (
        filters?: {
            from?: string
            to?: string
            model?: string
            api_key?: string | readonly string[]
            api_key_identity?: 'canonical'
            credential?: string
            speed?: RequestSpeedFilter
            requested_speed?: RequestSpeedFilter
        },
        options?: UsageBackupOptions
    ) => {
        const params = new URLSearchParams()
        const speeds = speedFilterValues(filters?.speed)
        const requestedSpeeds = speedFilterValues(filters?.requested_speed)
        if (filters?.from?.trim()) {
            params.set('from', localToIsoUtc(filters.from))
        }
        if (filters?.to?.trim()) {
            params.set('to', localToIsoUtc(filters.to))
        }
        appendQueryValues(params, 'model', filters?.model)
        appendQueryValues(params, 'api_key', filters?.api_key)
        appendQueryValues(params, 'api_key_identity', filters?.api_key_identity)
        appendQueryValues(params, 'credential', filters?.credential)
        appendQueryValues(params, 'speed', speeds)
        appendQueryValues(params, 'requested_speed', requestedSpeeds)
        const qs = params.toString()
        const url = qs ? `/usage/export?${qs}` : '/usage/export'
        const response = await apiClient
            .getRaw(url, {
                timeout: USAGE_TIMEOUT_MS,
                responseType: 'blob',
                signal: options?.signal,
                headers: backupPasswordHeaders(options?.backupPassword),
            })
            .catch(error => rethrowSpeedFilterError(error, speeds))
            .catch(error => rethrowRequestedSpeedFilterError(error, requestedSpeeds))
        if (speeds.length > 0 || requestedSpeeds.length > 0) {
            const body: unknown = response.data
            let payload = body instanceof Blob ? await body.text() : body
            if (typeof payload === 'string') {
                try {
                    payload = JSON.parse(payload)
                } catch {
                    const key =
                        speeds.length > 0
                            ? 'usage_stats.request_events_speed_filter_unsupported'
                            : 'usage_stats.request_events_requested_speed_filter_unsupported'
                    throw new Error(i18n.t(key))
                }
            }
            validateSpeedFilter(payload, speeds)
            validateRequestedSpeedFilter(payload, requestedSpeeds)
        }
        return response
    },

    /**
     * 导入使用统计快照
     */
    importUsage: (payload: unknown, options?: UsageBackupOptions) =>
        apiClient.post<UsageImportResponse>('/usage/import', payload, {
            timeout: USAGE_TIMEOUT_MS,
            signal: options?.signal,
            headers: {
                ...backupPasswordHeaders(options?.backupPassword),
                ...(typeof payload === 'string' ? { 'Content-Type': 'text/csv' } : {}),
            },
            mutationReadback: async data => {
                await usageApi.getDBSize()
                const result = data as UsageImportResponse | undefined
                return result?.added === 0 && typeof result.skipped === 'number' && !result.warning
                    ? MUTATION_TARGET_REACHED
                    : undefined
            },
        }),

    /**
     * 获取数据保留配置
     */
    getRetention: () => apiClient.get<UsageRetention>('/usage-retention'),

    /**
     * 更新数据保留配置
     */
    putRetention: (retention: Partial<UsageRetention>) =>
        apiClient.put<UsageRetention & { status: string }>('/usage-retention', retention, {
            mutationReadback: () => usageApi.getRetention(),
        }),

    /**
     * 预览即将清理的数据（不实际删除）
     */
    trimPreview: () => apiClient.get<TrimPreviewResponse>('/usage-retention/trim-preview'),

    /**
     * 手动触发数据清理
     */
    triggerTrim: async (previewId: string, onSizeReadback?: (result: DBSizeReadback) => void) => {
        if (!previewId?.trim()) {
            throw new Error(i18n.t('storage_tools.trim_changed'))
        }
        let readback: DBSizeReadback | undefined
        const result = await apiClient.post<TrimResponse>(
            '/usage-retention/trim',
            { preview_id: previewId },
            {
                mutationReadback: async data => {
                    try {
                        readback = { data: await usageApi.getDBSize() }
                    } catch (error: unknown) {
                        if (!onSizeReadback) {
                            throw error
                        }
                        readback = { error: error instanceof Error ? error.message : String(error) }
                    }
                    const response = data as TrimResponse | undefined
                    return response?.status === 'ok' && response.deleted === 0 ? MUTATION_TARGET_REACHED : undefined
                },
            }
        )
        if (readback) {
            onSizeReadback?.(readback)
        }
        return result
    },

    /**
     * 获取数据库文件大小(events.db + WAL + SHM)
     */
    getDBSize: (options: { signal?: AbortSignal } = {}) => apiClient.get<UsageDBSize>('/usage/db-size', options),

    /**
     * 获取聚合后的使用统计摘要
     */
    getSummary: async (params?: UsageSummaryParams, options?: { signal?: AbortSignal }) => {
        const { searchParams, validate } = usageQueryParams(params)
        if (params?.groups) {
            searchParams.set('groups', params.groups)
        }
        if (params?.auth_index_groups) {
            searchParams.set('auth_index_groups', 'true')
        }
        if (params?.auth_index_granularity) {
            searchParams.set('auth_index_granularity', params.auth_index_granularity)
        }
        const qs = searchParams.toString()
        const summary = await apiClient
            .get<UsageSummary>(`/usage/summary${qs ? `?${qs}` : ''}`, {
                timeout: USAGE_TIMEOUT_MS,
                signal: options?.signal,
            })
            .catch((error: unknown) => {
                const failure = error as { status?: number; data?: { error?: string } } | null
                if (
                    failure?.status === HttpStatusCode.Conflict &&
                    failure.data?.error === 'summary_precision_unavailable'
                ) {
                    throw new Error(i18n.t('usage_stats.summary_precision_unavailable'))
                }
                throw error
            })
        if (!summary || typeof summary !== 'object' || Array.isArray(summary)) {
            throw new Error('Invalid usage summary response')
        }
        validate(summary)
        return summary
    },

    /**
     * 获取逐请求性能统计（响应吞吐、首字耗时、总耗时）
     */
    getPerformance: async (params?: PerformanceParams, options?: { signal?: AbortSignal }) => {
        const { searchParams, validate } = usageQueryParams(params)
        if (params?.group_by) {
            searchParams.set('group_by', params.group_by)
        }
        const qs = searchParams.toString()
        const performance = await apiClient.get<UsagePerformance>(`/usage/performance${qs ? `?${qs}` : ''}`, {
            timeout: USAGE_TIMEOUT_MS,
            signal: options?.signal,
        })
        if (!performance || typeof performance !== 'object' || Array.isArray(performance)) {
            throw new Error('Invalid usage performance response')
        }
        const groups = performance.groups
        if (groups !== undefined) {
            const isMap = groups !== null && typeof groups === 'object' && !Array.isArray(groups)
            if (!isMap || !Object.values(groups).every(Array.isArray)) {
                throw new Error('Invalid usage performance groups')
            }
        }
        validate(performance)
        return performance
    },

    /**
     * 获取分页事件明细（支持筛选、排序）
     */
    getEvents: async (params?: EventsParams, options?: UsageBackupOptions) => {
        const { qs, speeds, requestedSpeeds } = eventQueryParams(params)
        const data = await apiClient
            .get<EventsResponse>(`/usage/events${qs ? `?${qs}` : ''}`, {
                timeout: USAGE_TIMEOUT_MS,
                signal: options?.signal,
                headers: params?.export ? backupPasswordHeaders(options?.backupPassword) : undefined,
            })
            .catch(error => rethrowSpeedFilterError(error, speeds))
            .catch(error => rethrowRequestedSpeedFilterError(error, requestedSpeeds))
        if (!Array.isArray(data?.events)) {
            throw new Error('Invalid usage events response')
        }
        validateSpeedFilter(data, speeds)
        validateRequestedSpeedFilter(data, requestedSpeeds)
        return data
    },
}

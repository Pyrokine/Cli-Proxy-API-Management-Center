/**
 * 使用统计相关工具
 * 迁移自基线 modules/usage.js 的纯逻辑部分
 */
import i18n from '@/i18n'
import type { PutModelPricesResponse } from '@/services/api/modelPrices'
import type { ModelCatalogPrice } from '@/services/api/models'
import type {
    EventTokens,
    PerformanceGroupBy,
    SummaryCredentialStats,
    SummaryTimePoint,
    SummaryTokens,
    SummaryTotals,
    UsageCostStatus,
    UsageSummary as ApiUsageSummary,
    UsageThinking,
} from '@/services/api/usage'
import { getEffectiveTimezone } from '@/stores/useTimezoneStore'
import type { RecentRequestBucket } from '@/types/authFile'
import type { ScriptableContext } from 'chart.js'
import { formatKeyDisplay } from './format'

export type ModelPrice = ModelCatalogPrice & {
    prompt: number
    completion: number
    cache: number
}

interface UsageDetail {
    timestamp: string
    source: string
    auth_index: number | string
    request_id?: string | null
    latency_ms?: number | string | null
    time_to_first_byte_ms?: number | string | null
    total_duration_ms?: number | string | null
    completed?: boolean | null
    metadata_recorded?: boolean | null
    reasoning_effort?: string | null
    thinking?: UsageThinking | null
    tokens: {
        input_tokens: number
        output_tokens: number
        reasoning_tokens: number
        cached_tokens: number
        cache_tokens?: number | string | null
        cache_read_tokens?: number | string | null
        cache_write_tokens?: number | string | null
        total_tokens: number
    }
    cost?: number
    cost_status?: UsageCostStatus
    cost_reason?: string
    failed: boolean
    __modelName?: string
    __timestampMs?: number
    __apiKey?: string
}

export interface UsageDetailWithEndpoint extends UsageDetail {
    __endpoint: string
    __endpointMethod?: string
    __endpointPath?: string
    __timestampMs: number
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value)

const nonNegativeToken = (value: number | string | null | undefined): number | null => {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? Math.max(value, 0) : null
    }
    if (typeof value === 'string' && value.trim()) {
        const parsed = Number(value)
        return Number.isFinite(parsed) ? Math.max(parsed, 0) : null
    }
    return null
}

interface UsageTokenMetrics {
    inputTokens: number | null
    outputTokens: number | null
    reasoningTokens: number | null
    cachedTokens: number | null
    cacheReadTokens: number | null
    cacheWriteTokens: number | null
    cacheHitTokens: number | null
    totalTokens: number | null
}

type UsageTokenMetricInput = Partial<Record<keyof EventTokens, number | string | null>>

export function resolveUsageTokenMetrics(tokens?: UsageTokenMetricInput | null): UsageTokenMetrics {
    const inputTokens = nonNegativeToken(tokens?.input_tokens)
    const outputTokens = nonNegativeToken(tokens?.output_tokens)
    const reasoningTokens = nonNegativeToken(tokens?.reasoning_tokens)
    const cacheReadTokens = nonNegativeToken(tokens?.cache_read_tokens)
    const cacheWriteTokens = nonNegativeToken(tokens?.cache_write_tokens)
    const legacyCached = [tokens?.cached_tokens, tokens?.cache_tokens]
        .map(nonNegativeToken)
        .filter((value): value is number => value !== null)
        .reduce<number | null>((highest, value) => (highest === null ? value : Math.max(highest, value)), null)
    const hasCanonicalCache = cacheReadTokens !== null || cacheWriteTokens !== null
    const cachedTokens = hasCanonicalCache ? (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0) : legacyCached
    const explicitTotal = nonNegativeToken(tokens?.total_tokens)
    const totalTokens =
        explicitTotal ??
        (inputTokens !== null || outputTokens !== null ? (inputTokens ?? 0) + (outputTokens ?? 0) : null)

    return {
        inputTokens,
        outputTokens,
        reasoningTokens,
        cachedTokens,
        cacheReadTokens,
        cacheWriteTokens,
        cacheHitTokens: hasCanonicalCache ? (cacheReadTokens ?? 0) : cachedTokens,
        totalTokens,
    }
}

const parseTimestamp = (input: unknown): number => {
    if (input instanceof Date) {
        return input.getTime()
    }
    if (typeof input === 'number') {
        return Number.isFinite(input) ? input : Number.NaN
    }
    if (typeof input !== 'string') {
        return Number.NaN
    }

    const trimmed = input.trim()
    if (!trimmed) {
        return Number.NaN
    }
    const normalized = trimmed.replace(
        /(?<time>T\d{2}:\d{2}:\d{2})\.(?<ms>\d{3})\d+(?<tz>[Zz]|[+-]\d{2}:?\d{2})$/,
        '$<time>.$<ms>$<tz>'
    )
    return Date.parse(normalized)
}

const timestampText = (input: unknown): string => {
    if (input instanceof Date) {
        return input.toISOString()
    }
    return typeof input === 'string' ? input : String(input ?? '')
}

const getApisRecord = (usageData: unknown): Record<string, unknown> | null => {
    const usageRecord = isRecord(usageData) ? usageData : null
    const apisRaw = usageRecord ? usageRecord.apis : null
    return isRecord(apisRaw) ? apisRaw : null
}

interface UsageSummary {
    totalRequests: number
    successCount: number
    failureCount: number
    totalTokens: number
}

const createUsageSummary = (): UsageSummary => ({
    totalRequests: 0,
    successCount: 0,
    failureCount: 0,
    totalTokens: 0,
})

const toUsageSummaryFields = (summary: UsageSummary) => ({
    total_requests: summary.totalRequests,
    success_count: summary.successCount,
    failure_count: summary.failureCount,
    total_tokens: summary.totalTokens,
})

function filterUsageByTimestampRange<T>(usageData: T, windowStartMs: number, windowEndMs: number): T {
    const usageRecord = isRecord(usageData) ? usageData : null
    const apis = getApisRecord(usageData)
    if (!usageRecord || !apis) {
        return usageData
    }

    const filteredApis: Record<string, unknown> = {}
    const totalSummary = createUsageSummary()

    Object.entries(apis).forEach(([apiName, apiEntry]) => {
        if (!isRecord(apiEntry)) {
            return
        }

        const models = isRecord(apiEntry.models) ? apiEntry.models : null
        if (!models) {
            return
        }

        const filteredModels: Record<string, unknown> = {}
        const apiSummary = createUsageSummary()
        let hasModelData = false

        Object.entries(models).forEach(([modelName, modelEntry]) => {
            if (!isRecord(modelEntry)) {
                return
            }

            const detailsRaw = Array.isArray(modelEntry.details) ? modelEntry.details : []
            const modelSummary = createUsageSummary()
            const filteredDetails: unknown[] = []

            detailsRaw.forEach(detail => {
                const detailRecord = isRecord(detail) ? detail : null
                if (!detailRecord || detailRecord.timestamp === undefined || detailRecord.timestamp === null) {
                    return
                }
                const timestamp = parseTimestamp(detailRecord.timestamp)
                if (Number.isNaN(timestamp) || timestamp < windowStartMs || timestamp > windowEndMs) {
                    return
                }

                filteredDetails.push(detail)
                modelSummary.totalRequests += 1
                if (detailRecord.failed === true) {
                    modelSummary.failureCount += 1
                } else {
                    modelSummary.successCount += 1
                }
                modelSummary.totalTokens += extractTotalTokens(detailRecord)
            })

            if (!filteredDetails.length) {
                return
            }

            filteredModels[modelName] = {
                ...modelEntry,
                ...toUsageSummaryFields(modelSummary),
                details: filteredDetails,
            }
            hasModelData = true

            apiSummary.totalRequests += modelSummary.totalRequests
            apiSummary.successCount += modelSummary.successCount
            apiSummary.failureCount += modelSummary.failureCount
            apiSummary.totalTokens += modelSummary.totalTokens
        })

        if (!hasModelData) {
            return
        }

        filteredApis[apiName] = {
            ...apiEntry,
            ...toUsageSummaryFields(apiSummary),
            models: filteredModels,
        }

        totalSummary.totalRequests += apiSummary.totalRequests
        totalSummary.successCount += apiSummary.successCount
        totalSummary.failureCount += apiSummary.failureCount
        totalSummary.totalTokens += apiSummary.totalTokens
    })

    return {
        ...usageRecord,
        ...toUsageSummaryFields(totalSummary),
        apis: filteredApis,
    } as T
}

/** Filter usage data by explicit from/to date strings (datetime-local format). */
export function filterUsageByDateRange<T>(usageData: T, from: string, to: string): T {
    if (!from && !to) {
        return usageData
    }
    const fromMs = from ? parseTimestamp(from) : 0
    const toMs = to ? parseTimestamp(to) : Date.now()
    if (Number.isNaN(fromMs) || Number.isNaN(toMs)) {
        return usageData
    }
    return filterUsageByTimestampRange(usageData, fromMs, toMs)
}

export const normalizeAuthIndex = (value: unknown) => {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value.toString()
    }
    if (typeof value === 'string') {
        const trimmed = value.trim()
        return trimmed ? trimmed : null
    }
    return null
}

const USAGE_SOURCE_PREFIX_KEY = 'k:'
const USAGE_SOURCE_PREFIX_MASKED = 'm:'
const USAGE_SOURCE_PREFIX_TEXT = 't:'

// noinspection SpellCheckingInspection
const KEY_LIKE_TOKEN_REGEX = new RegExp(
    [
        'sk-[A-Za-z0-9-_]{6,}',
        'sk-ant-[A-Za-z0-9-_]{6,}',
        'AIza[0-9A-Za-z-_]{8,}',
        'AI[a-zA-Z0-9_-]{6,}',
        'hf_[A-Za-z0-9]{6,}',
        'pk_[A-Za-z0-9]{6,}',
        'rk_[A-Za-z0-9]{6,}',
    ].join('|')
)
const MASKED_TOKEN_HINT_REGEX = /^\S{1,24}(?:\*{2,}|\.{3}|…)\S{1,24}$/

const keyFingerprintCache = new Map<string, string>()

const fnv1a64Hex = (value: string): string => {
    const cached = keyFingerprintCache.get(value)
    if (cached) {
        return cached
    }

    const FNV_OFFSET_BASIS = 0xcbf29ce484222325n
    const FNV_PRIME = 0x100000001b3n

    let hash = FNV_OFFSET_BASIS
    for (let i = 0; i < value.length; i++) {
        hash ^= BigInt(value.charCodeAt(i))
        hash = BigInt.asUintN(64, hash * FNV_PRIME)
    }

    const hex = hash.toString(16).padStart(16, '0')
    keyFingerprintCache.set(value, hex)
    return hex
}

const looksLikeRawSecret = (text: string): boolean => {
    if (!text || /\s/.test(text)) {
        return false
    }

    const lower = text.toLowerCase()
    if (lower.endsWith('.json')) {
        return false
    }
    // noinspection HttpUrlsUsage
    if (lower.startsWith('http://') || lower.startsWith('https://')) {
        return false
    }
    if (/[\\/]/.test(text)) {
        return false
    }

    if (KEY_LIKE_TOKEN_REGEX.test(text)) {
        return true
    }

    if (text.length >= 32 && text.length <= 512) {
        return true
    }

    if (text.length >= 16 && text.length < 32 && /^[A-Za-z0-9._=-]+$/.test(text)) {
        return /[A-Za-z]/.test(text) && /\d/.test(text)
    }

    return false
}

const extractRawSecretFromText = (text: string): string | null => {
    if (!text) {
        return null
    }
    if (looksLikeRawSecret(text)) {
        return text
    }

    const keyLikeMatch = text.match(KEY_LIKE_TOKEN_REGEX)
    if (keyLikeMatch?.[0]) {
        return keyLikeMatch[0]
    }

    const queryMatch = text.match(/[?&](?<name>api[-_]?key|key|token|access_token|authorization)=(?<value>[^&#\s]+)/i)
    const queryValue = queryMatch?.groups?.value
    if (queryValue && looksLikeRawSecret(queryValue)) {
        return queryValue
    }

    const headerMatch = text.match(
        /(?<name>api[-_]?key|key|token|access[-_]?token|authorization)\s*[:=]\s*(?<value>[A-Za-z0-9._=-]+)/i
    )
    const headerValue = headerMatch?.groups?.value
    if (headerValue && looksLikeRawSecret(headerValue)) {
        return headerValue
    }

    const bearerMatch = text.match(/\bBearer\s+(?<token>[A-Za-z0-9._=-]{6,})/i)
    const bearerValue = bearerMatch?.groups?.token
    if (bearerValue && looksLikeRawSecret(bearerValue)) {
        return bearerValue
    }

    return null
}

export function normalizeUsageSourceId(value: unknown, masker: (val: string) => string = formatKeyDisplay): string {
    const raw = typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value)
    const trimmed = raw.trim()
    if (!trimmed) {
        return ''
    }

    const extracted = extractRawSecretFromText(trimmed)
    if (extracted) {
        return `${USAGE_SOURCE_PREFIX_KEY}${fnv1a64Hex(extracted)}`
    }

    if (MASKED_TOKEN_HINT_REGEX.test(trimmed)) {
        return `${USAGE_SOURCE_PREFIX_MASKED}${masker(trimmed)}`
    }

    return `${USAGE_SOURCE_PREFIX_TEXT}${trimmed}`
}

export function buildCandidateUsageSourceIds(input: { apiKey?: string; prefix?: string }): string[] {
    const result: string[] = []

    const prefix = input.prefix?.trim()
    if (prefix) {
        result.push(`${USAGE_SOURCE_PREFIX_TEXT}${prefix}`)
    }

    const apiKey = input.apiKey?.trim()
    if (apiKey) {
        result.push(`${USAGE_SOURCE_PREFIX_KEY}${fnv1a64Hex(apiKey)}`)
        result.push(`${USAGE_SOURCE_PREFIX_MASKED}${formatKeyDisplay(apiKey)}`)
    }

    return Array.from(new Set(result))
}

function normalizeCredentialFilterValue(value: string): string {
    const trimmed = value.trim()
    if (!trimmed) {
        return ''
    }
    if (/^[tkm]:/.test(trimmed)) {
        return trimmed
    }

    const separator = trimmed.indexOf(':')
    const source = separator > 0 && separator < trimmed.length - 1 ? trimmed.slice(separator + 1) : trimmed
    return normalizeUsageSourceId(source)
}

const compactNumber = new Intl.NumberFormat('en', {
    notation: 'compact',
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
})

/**
 * 格式化紧凑数字
 */
export function formatCompactNumber(value: number): string {
    const num = Number(value)
    if (!Number.isFinite(num) || num === 0) {
        return '0'
    }
    const abs = Math.abs(num)
    if (abs >= 1_000) {
        return compactNumber.format(num)
    }
    return abs >= 1 ? num.toFixed(0) : num.toFixed(2)
}

/**
 * 格式化美元
 */
export function formatUsd(value: number, maximumFractionDigits = 2): string {
    const num = Number(value)
    if (!Number.isFinite(num)) {
        return '$0.00'
    }
    const parts = num.toLocaleString(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits,
    })
    return `$${parts}`
}

export const LATENCY_SOURCE_FIELD = 'latency_ms'

interface DurationFormatOptions {
    maxUnits?: number
    invalidText?: string
    secondDecimals?: number | 'auto'
    locale?: string
}

export function extractLatencyMs(detail: unknown): number | null {
    const record = isRecord(detail) ? detail : null
    const rawValue = record?.[LATENCY_SOURCE_FIELD]
    if (rawValue === null || rawValue === undefined || (typeof rawValue === 'string' && rawValue.trim() === '')) {
        return null
    }

    const parsed = Number(rawValue)
    if (!Number.isFinite(parsed) || parsed < 0) {
        return null
    }
    return parsed
}

function resolveDurationLocale(locale?: string): string | undefined {
    return locale || undefined
}

function resolveSecondDecimalPlaces(seconds: number, option?: number | 'auto'): number {
    if (typeof option === 'number') {
        return Math.max(0, Math.min(3, option))
    }
    if (seconds < 10) {
        return 2
    }
    return seconds < 60 ? 1 : 0
}

function formatDurationPart(value: number, unit: string, locale?: string, options?: Intl.NumberFormatOptions): string {
    return `${value.toLocaleString(locale, options)}${unit}`
}

export function formatDurationMs(value: number | null | undefined, options: DurationFormatOptions = {}): string {
    const invalidText = options.invalidText ?? '--'
    if (value === null || value === undefined) {
        return invalidText
    }

    const parsed = Number(value)
    if (!Number.isFinite(parsed) || parsed < 0) {
        return invalidText
    }

    const locale = resolveDurationLocale(options.locale)
    if (parsed < 1000) {
        return formatDurationPart(Math.round(parsed), 'ms', locale)
    }

    const seconds = parsed / 1000
    if (seconds < 60) {
        const digits = resolveSecondDecimalPlaces(seconds, options.secondDecimals)
        return formatDurationPart(seconds, 's', locale, {
            minimumFractionDigits: 0,
            maximumFractionDigits: digits,
        })
    }

    const units = [
        { unit: 'd', value: Math.floor(seconds / 86400) },
        { unit: 'h', value: Math.floor((seconds % 86400) / 3600) },
        { unit: 'm', value: Math.floor((seconds % 3600) / 60) },
        { unit: 's', value: Math.floor(seconds % 60) },
    ].filter(part => part.value > 0)

    const maxUnits = Math.max(1, options.maxUnits ?? 2)
    return units
        .slice(0, maxUnits)
        .map(part => formatDurationPart(part.value, part.unit, locale))
        .join(' ')
}

const NO_THINKING_VALUES = new Set(['none', 'off', 'disabled', 'no', 'false', 'no_thinking', 'without_thinking'])

function normalizeThinkingText(value: unknown): string {
    return typeof value === 'string' ? value.trim() : ''
}

function noThinkingLabel(): string {
    return i18n.t('usage_stats.no_thinking')
}

export function normalizeUsageThinking(value: unknown): UsageThinking | null {
    if (!isRecord(value)) {
        return null
    }
    const intensity = normalizeThinkingText(value.intensity)
    const mode = normalizeThinkingText(value.mode)
    const level = normalizeThinkingText(value.level)
    const rawBudget = Number(value.budget)
    const hasBudget = value.budget !== undefined && value.budget !== null && Number.isFinite(rawBudget)
    if (!intensity && !mode && !level && !hasBudget) {
        return null
    }
    return {
        ...(intensity ? { intensity } : {}),
        ...(mode ? { mode } : {}),
        ...(level ? { level } : {}),
        ...(hasBudget ? { budget: rawBudget } : {}),
    }
}

export function isNoThinkingUsage(thinking: UsageThinking | null | undefined): boolean {
    if (!thinking) {
        return false
    }
    const intensity = normalizeThinkingText(thinking.intensity).toLowerCase()
    const level = normalizeThinkingText(thinking.level).toLowerCase()
    const mode = normalizeThinkingText(thinking.mode).toLowerCase()
    const budget = typeof thinking.budget === 'number' && Number.isFinite(thinking.budget) ? thinking.budget : null
    return [intensity, level, mode].some(value => NO_THINKING_VALUES.has(value)) || budget === 0
}

export function formatThinkingLabel(thinking: UsageThinking | null | undefined, locale?: string): string {
    if (!thinking) {
        return '-'
    }

    const intensity = normalizeThinkingText(thinking.intensity)
    const level = normalizeThinkingText(thinking.level)
    const mode = normalizeThinkingText(thinking.mode)
    const budget = typeof thinking.budget === 'number' && Number.isFinite(thinking.budget) ? thinking.budget : null
    const label = intensity || level || (budget !== null ? String(budget) : mode)
    const budgetLabel = budget !== null ? budget.toLocaleString(locale) : null

    if (!label) {
        return '-'
    }
    if (isNoThinkingUsage(thinking)) {
        return noThinkingLabel()
    }
    if (budgetLabel !== null && label === String(budget)) {
        return budgetLabel
    }
    if (mode === 'budget' && budget !== null && budget > 0) {
        return `${label} (${budgetLabel})`
    }
    if (budget === -1 && label !== 'auto') {
        return `${label} (-1)`
    }
    return label
}

const usageDetailsCache = new WeakMap<object, UsageDetail[]>()

/**
 * 从使用数据中收集所有请求明细
 */
export function collectUsageDetails(usageData: unknown): UsageDetail[] {
    const cacheKey = isRecord(usageData) ? (usageData as object) : null
    if (cacheKey) {
        const cached = usageDetailsCache.get(cacheKey)
        if (cached) {
            return cached
        }
    }

    const apis = getApisRecord(usageData)
    if (!apis) {
        return []
    }
    const details: UsageDetail[] = []
    // noinspection DuplicatedCode
    const sourceCache = new Map<string, string>()

    const normalizeSource = (value: unknown): string => {
        const raw = typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value)
        const trimmed = raw.trim()
        if (!trimmed) {
            return ''
        }
        const cached = sourceCache.get(trimmed)
        if (cached !== undefined) {
            return cached
        }
        const normalized = normalizeUsageSourceId(trimmed)
        sourceCache.set(trimmed, normalized)
        return normalized
    }

    Object.entries(apis).forEach(([apiKey, apiEntry]) => {
        if (!isRecord(apiEntry)) {
            return
        }
        const modelsRaw = apiEntry.models
        const models = isRecord(modelsRaw) ? modelsRaw : null
        if (!models) {
            return
        }

        Object.entries(models).forEach(([modelName, modelEntry]) => {
            if (!isRecord(modelEntry)) {
                return
            }
            const modelDetailsRaw = modelEntry.details
            const modelDetails = Array.isArray(modelDetailsRaw) ? modelDetailsRaw : []

            modelDetails.forEach(detailRaw => {
                if (!isRecord(detailRaw) || detailRaw.timestamp === undefined || detailRaw.timestamp === null) {
                    return
                }
                const timestamp = timestampText(detailRaw.timestamp)
                const timestampMs = parseTimestamp(detailRaw.timestamp)
                const tokensRaw = isRecord(detailRaw.tokens) ? detailRaw.tokens : {}
                details.push({
                    timestamp,
                    source: normalizeSource(detailRaw.source),
                    auth_index: detailRaw.auth_index as unknown as number,
                    request_id: typeof detailRaw.request_id === 'string' ? detailRaw.request_id : null,
                    latency_ms: detailRaw.latency_ms as UsageDetail['latency_ms'],
                    time_to_first_byte_ms: detailRaw.time_to_first_byte_ms as UsageDetail['time_to_first_byte_ms'],
                    total_duration_ms: detailRaw.total_duration_ms as UsageDetail['total_duration_ms'],
                    completed: typeof detailRaw.completed === 'boolean' ? detailRaw.completed : null,
                    metadata_recorded:
                        typeof detailRaw.metadata_recorded === 'boolean' ? detailRaw.metadata_recorded : null,
                    reasoning_effort:
                        typeof detailRaw.reasoning_effort === 'string' ? detailRaw.reasoning_effort : null,
                    thinking: normalizeUsageThinking(detailRaw.thinking),
                    tokens: tokensRaw as unknown as UsageDetail['tokens'],
                    cost: typeof detailRaw.cost === 'number' ? detailRaw.cost : undefined,
                    cost_status:
                        detailRaw.cost_status === 'complete' ||
                        detailRaw.cost_status === 'partial' ||
                        detailRaw.cost_status === 'unpriced'
                            ? detailRaw.cost_status
                            : undefined,
                    cost_reason: typeof detailRaw.cost_reason === 'string' ? detailRaw.cost_reason : undefined,
                    failed: detailRaw.failed === true,
                    __modelName: modelName,
                    __timestampMs: Number.isNaN(timestampMs) ? 0 : timestampMs,
                    __apiKey: apiKey,
                })
            })
        })
    })

    if (cacheKey) {
        usageDetailsCache.set(cacheKey, details)
    }
    return details
}

/**
 * 从单条明细提取总 tokens
 */
function extractTotalTokens(detail: unknown): number {
    const record = isRecord(detail) ? detail : null
    const tokensRaw = record?.tokens
    const tokens = isRecord(tokensRaw) ? (tokensRaw as Partial<EventTokens>) : null
    return resolveUsageTokenMetrics(tokens).totalTokens ?? 0
}

/**
 * 从使用数据获取模型名称列表
 */
export function getModelNamesFromUsage(usageData: unknown): string[] {
    const apis = getApisRecord(usageData)
    if (!apis) {
        return []
    }
    const names = new Set<string>()
    Object.values(apis).forEach(apiEntry => {
        if (!isRecord(apiEntry)) {
            return
        }
        const modelsRaw = apiEntry.models
        const models = isRecord(modelsRaw) ? modelsRaw : null
        if (!models) {
            return
        }
        Object.keys(models).forEach(modelName => {
            if (modelName) {
                names.add(modelName)
            }
        })
    })
    return Array.from(names).sort((a, b) => a.localeCompare(b))
}

/**
 * 从服务端统一模型文件加载模型价格
 */
export async function loadModelPrices(): Promise<Record<string, ModelPrice>> {
    const { modelPricesApi } = await import('@/services/api/modelPrices')
    return modelPricesApi.get()
}

/**
 * 保存模型价格到服务端统一模型文件
 */
export async function saveModelPrices(prices: Record<string, ModelPrice>): Promise<PutModelPricesResponse> {
    const { modelPricesApi } = await import('@/services/api/modelPrices')
    return modelPricesApi.put(prices)
}

/**
 * 格式化小时标签
 */
function formatHourLabel(date: Date, timeZone = getEffectiveTimezone()): string {
    const parts = new Intl.DateTimeFormat('en-GB', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
        timeZone,
    }).formatToParts(date)
    const value = (type: string) => parts.find(part => part.type === type)?.value ?? ''
    return `${value('month')}-${value('day')} ${value('hour')}:${value('minute')}`
}

function formatDayLabel(date: Date, timeZone = getEffectiveTimezone()): string {
    const parts = new Intl.DateTimeFormat('en-GB', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        timeZone,
    }).formatToParts(date)
    const value = (type: string) => parts.find(part => part.type === type)?.value ?? ''
    return `${value('year')}-${value('month')}-${value('day')}`
}

export type ChartDimension = 'total' | PerformanceGroupBy
export type TokenCategory = 'input' | 'output' | 'cached' | 'reasoning'

export interface TrendGroup {
    id: string
    label: string
    summaryKey?: string
}

interface ChartDataset {
    id?: string
    label: string
    data: Array<number | null>
    unpriced?: boolean
    comparison?: { data: Array<number | null>; rates: Array<number | null>; borderColor: string }
    borderColor: string
    backgroundColor: string | CanvasGradient | ((context: ScriptableContext<'line'>) => string | CanvasGradient)
    pointBackgroundColor?: string
    pointBorderColor?: string
    pointRadius?: number
    fill: boolean
    tension: number
}

interface ChartData {
    labels: string[]
    datasets: ChartDataset[]
}

// 每组依次使用用量总量、用量子量和性能曲线的颜色
const CHART_COLORS = [
    ['#216f8c', '#377dcc', '#b66c28'],
    ['#b45049', '#c36026', '#6f5dd6'],
    ['#588119', '#408757', '#d14747'],
    ['#bb4278', '#ab51a5', '#008569'],
    ['#6a4ce2', '#8469c8', '#9c6f03'],
    ['#ad5d26', '#a45155', '#257de0'],
    ['#008266', '#1f7ca3', '#c24a86'],
    ['#5658ad', '#a04dae', '#458413'],
] as const

export function trendGroupColors(id: string) {
    let hash = 2166136261
    for (let index = 0; index < id.length; ++index) {
        hash = Math.imul(hash ^ id.charCodeAt(index), 16777619)
    }
    return CHART_COLORS[((hash ^ (hash >>> 16)) >>> 0) % CHART_COLORS.length]
}

export const METRIC_COLORS = {
    requests: { border: '#0891b2', soft: 'rgba(8, 145, 178, 0.14)' },
    tokens: { border: '#8b5cf6', soft: 'rgba(139, 92, 246, 0.14)' },
    cost: { border: '#b45309', soft: 'rgba(180, 83, 9, 0.14)' },
}

const TOKEN_BREAKDOWN_COLORS: Record<TokenCategory, { borderColor: string; backgroundColor: string }> = {
    input: { borderColor: '#8b8680', backgroundColor: 'rgba(139, 134, 128, 0.25)' },
    output: { borderColor: '#10b981', backgroundColor: 'rgba(16, 185, 129, 0.25)' },
    cached: { borderColor: '#f59e0b', backgroundColor: 'rgba(245, 158, 11, 0.25)' },
    reasoning: { borderColor: '#8b5cf6', backgroundColor: 'rgba(139, 92, 246, 0.25)' },
}

const TOKEN_BREAKDOWN_CATEGORIES: TokenCategory[] = ['input', 'output', 'cached', 'reasoning']

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)

const hexToRgb = (hex: string): { r: number; g: number; b: number } | null => {
    const normalized = hex.trim().replace('#', '')
    if (normalized.length !== 6) {
        return null
    }
    const r = Number.parseInt(normalized.slice(0, 2), 16)
    const g = Number.parseInt(normalized.slice(2, 4), 16)
    const b = Number.parseInt(normalized.slice(4, 6), 16)
    if (![r, g, b].every(channel => Number.isFinite(channel))) {
        return null
    }
    return { r, g, b }
}

const withAlpha = (hex: string, alpha: number) => {
    const rgb = hexToRgb(hex)
    if (!rgb) {
        return hex
    }
    const clamped = clamp(alpha, 0, 1)
    return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${clamped})`
}

const buildAreaGradient = (context: ScriptableContext<'line'>, baseHex: string, fallback: string) => {
    const chart = context.chart
    const ctx = chart.ctx
    const area = chart.chartArea

    if (!area) {
        return fallback
    }

    const gradient = ctx.createLinearGradient(0, area.top, 0, area.bottom)
    gradient.addColorStop(0, withAlpha(baseHex, 0.28))
    gradient.addColorStop(0.6, withAlpha(baseHex, 0.12))
    gradient.addColorStop(1, withAlpha(baseHex, 0.02))
    return gradient
}

type SummaryTrendMetric = keyof typeof METRIC_COLORS

function getSummaryCacheHitRate(tokens: SummaryTokens): number | null {
    const match = tokens?.cache_hit
    if (!match) {
        return null
    }
    const { input_tokens: input, cache_read_tokens: read } = match
    return Number.isFinite(input) && input > 0 && Number.isFinite(read) && read >= 0 && read <= input
        ? read / input
        : null
}

export function getSummaryTrendValue(sample: SummaryTotals, metric: SummaryTrendMetric): number | null {
    const value =
        metric === 'tokens'
            ? typeof sample.tokens === 'number'
                ? sample.tokens
                : sample.tokens?.total
            : sample[metric]
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

export function formatSummaryBucketLabel(iso: string, granularity: 'hourly' | 'daily', timeZone?: string): string {
    const parsed = parseTimestamp(iso)
    if (!Number.isFinite(parsed)) {
        return iso
    }
    const date = new Date(parsed)
    return granularity === 'daily' ? formatDayLabel(date, timeZone) : formatHourLabel(date, timeZone)
}

export function buildTokenBreakdownChartData(
    summary: ApiUsageSummary,
    categoryLabels: Record<TokenCategory, string>,
    timeZone = getEffectiveTimezone(),
    granularity = summary.period?.granularity ?? 'hourly'
): ChartData {
    const points = summary.time_series
    if (!points || points.length === 0) {
        return { labels: [], datasets: [] }
    }

    return {
        labels: points.map(pt => formatSummaryBucketLabel(pt.time, granularity, timeZone)),
        datasets: TOKEN_BREAKDOWN_CATEGORIES.map(category => {
            const style = TOKEN_BREAKDOWN_COLORS[category]
            return {
                label: categoryLabels[category],
                data: points.map(pt => {
                    const tokens = typeof pt.tokens === 'object' && pt.tokens ? pt.tokens : undefined
                    return tokens?.[category] ?? 0
                }),
                borderColor: style.borderColor,
                backgroundColor: style.backgroundColor,
                pointBackgroundColor: style.borderColor,
                pointBorderColor: style.borderColor,
                pointRadius: 0,
                fill: true,
                tension: 0.35,
            }
        }),
    }
}

export function getSummaryDataStart(summary?: ApiUsageSummary | null): Date | undefined {
    const points = summary?.time_series
    if (!points?.length) {
        return undefined
    }

    let earliestActive = Infinity
    let earliestAny = Infinity
    for (const pt of points) {
        const ms = parseTimestamp(pt.time)
        if (!Number.isFinite(ms)) {
            continue
        }
        if (ms < earliestAny) {
            earliestAny = ms
        }
        if (pt.requests > 0 && ms < earliestActive) {
            earliestActive = ms
        }
    }

    const resolved = Number.isFinite(earliestActive) ? earliestActive : earliestAny
    return Number.isFinite(resolved) ? new Date(resolved) : undefined
}

export function formatSummaryCredentialLabel(
    id: string,
    credential: SummaryCredentialStats | undefined,
    aliases?: Record<string, string>
): string {
    const sourceAlias = credential?.source ? aliases?.[credential.source]?.trim() : ''
    return (
        aliases?.[id]?.trim() ||
        (sourceAlias && credential?.provider ? `${credential.provider}: ${sourceAlias}` : sourceAlias) ||
        id
    )
}

/**
 * 从后端 summary API 的预聚合时序数据构建图表数据
 * 跳过前端全量 details 遍历，直接使用预聚合结果
 * 支持 total、model、credential、api_key 维度
 */
export function buildChartDataFromSummary(
    summary: ApiUsageSummary | null,
    metric: SummaryTrendMetric,
    dimension: ChartDimension = 'total',
    aliases?: Record<string, string>,
    {
        timeZone = getEffectiveTimezone(),
        granularity = summary?.period?.granularity ?? 'hourly',
        totalLabel = 'All Models',
        selectedGroups,
    }: {
        timeZone?: string
        granularity?: 'hourly' | 'daily'
        totalLabel?: string
        selectedGroups?: readonly TrendGroup[]
    } = {}
): ChartData {
    const totalPoints = summary?.time_series ?? []
    const isTotal = dimension === 'total'
    const groups = new Map(
        Object.entries(isTotal ? { total: totalPoints } : (summary?.[`time_series_by_${dimension}`] ?? {}))
    )
    const rows =
        !isTotal && selectedGroups
            ? selectedGroups.map(({ id, label, summaryKey }) => ({
                  id,
                  label,
                  summaryKey,
                  points: summaryKey === undefined ? [] : (groups.get(summaryKey) ?? []),
              }))
            : Array.from(groups, ([id, points]) => ({
                  id,
                  summaryKey: id,
                  points,
                  label: isTotal
                      ? totalLabel
                      : dimension === 'api_key'
                        ? formatKeyDisplay(id, aliases)
                        : dimension === 'credential'
                          ? formatSummaryCredentialLabel(id, summary?.by_credential?.[id], aliases)
                          : id,
              }))
    const times = new Set(totalPoints.map(point => point.time))
    for (const { points } of rows) {
        for (const point of points) {
            times.add(point.time)
        }
    }
    const sortedTimes = Array.from(times).sort()
    const labels = sortedTimes.map(time => formatSummaryBucketLabel(time, granularity, timeZone))
    const timeIndex = new Map(sortedTimes.map((time, index) => [time, index]))
    const style = METRIC_COLORS[metric]
    const emptySeries = () => new Array<number | null>(labels.length).fill(null)
    const unpriced = (stats?: Pick<SummaryTotals, 'requests' | 'cost_coverage'>) =>
        Boolean(stats?.requests && stats.cost_coverage?.unpriced?.requests === stats.requests)
    const grouped = dimension === 'model' || dimension === 'api_key' ? summary?.[`by_${dimension}`] : undefined
    const datasets = rows.map(({ id, points, label, summaryKey }) => {
        const hideCost =
            metric === 'cost' &&
            (unpriced(summary?.totals) || (summaryKey !== undefined && unpriced(grouped?.[summaryKey])))
        const data = emptySeries()
        const [borderColor, comparisonColor] = isTotal
            ? [style.border, metric === 'requests' ? '#345fb7' : '#a33c77']
            : trendGroupColors(id)
        const comparison =
            metric === 'cost' ? undefined : { data: emptySeries(), rates: emptySeries(), borderColor: comparisonColor }
        let sum = 0
        for (const point of points) {
            const index = timeIndex.get(point.time)
            if (index === undefined || !(point.requests > 0)) {
                continue
            }
            const value = hideCost ? null : getSummaryTrendValue(point, metric)
            data[index] = value
            sum += value ?? 0
            if (comparison && metric === 'requests') {
                const { success, failure } = point
                if (
                    Number.isFinite(success) &&
                    Number.isFinite(failure) &&
                    success >= 0 &&
                    failure >= 0 &&
                    success + failure > 0
                ) {
                    comparison.data[index] = success
                    comparison.rates[index] = success / (success + failure)
                }
            } else if (comparison) {
                const rate = getSummaryCacheHitRate(point.tokens)
                const read = point.tokens?.cache_read
                comparison.rates[index] = rate
                // 旧摘要也会把未上报的读取量返回为 0
                if (typeof read === 'number' && Number.isFinite(read) && (read > 0 || (read === 0 && rate === 0))) {
                    comparison.data[index] = read
                }
            }
        }

        return {
            sum,
            dataset: {
                id,
                label,
                data,
                comparison,
                unpriced: hideCost && points.some(point => point.requests > 0),
                borderColor,
                backgroundColor: isTotal
                    ? (context: ScriptableContext<'line'>) => buildAreaGradient(context, style.border, style.soft)
                    : borderColor,
                pointBackgroundColor: borderColor,
                pointBorderColor: borderColor,
                fill: isTotal,
                tension: 0.3,
            },
        }
    })
    if (!selectedGroups) {
        datasets.sort((a, b) => b.sum - a.sum)
    }
    return { labels, datasets: datasets.map(({ dataset }) => dataset) }
}

/**
 * 状态栏单个格子的状态
 */
export type StatusBlockState = 'success' | 'failure' | 'mixed' | 'idle'

/**
 * 状态栏单个格子的详细信息
 */
export interface StatusBlockDetail {
    success: number
    failure: number
    /** 该格子的成功率 (0–1)，无请求时为 -1 */
    rate: number
    /** 格子起始时间戳 (ms) */
    startTime: number
    /** 格子结束时间戳 (ms) */
    endTime: number
    /** 该格子内的 token 总量 */
    totalTokens: number
}

const RATE_COLOR_STOPS = [
    { r: 239, g: 68, b: 68 }, // #ef4444 red
    { r: 250, g: 204, b: 21 }, // #facc15 yellow
    { r: 16, g: 185, b: 129 }, // #10b981 green
] as const

/** Interpolate between red → yellow → green based on success rate (0–1). */
export function rateToColor(rate: number): string {
    const t = Math.max(0, Math.min(1, rate))
    const segment = t < 0.5 ? 0 : 1
    const localT = segment === 0 ? t * 2 : (t - 0.5) * 2
    const from = RATE_COLOR_STOPS[segment]
    const to = RATE_COLOR_STOPS[segment + 1]
    const r = Math.round(from.r + (to.r - from.r) * localT)
    const g = Math.round(from.g + (to.g - from.g) * localT)
    const b = Math.round(from.b + (to.b - from.b) * localT)
    return `rgb(${r}, ${g}, ${b})`
}

/**
 * 状态栏数据
 */
export interface StatusBarData {
    blocks: StatusBlockState[]
    blockDetails: StatusBlockDetail[]
    successRate: number
    totalSuccess: number
    totalFailure: number
}

function buildStatusBarData(blockDetails: StatusBlockDetail[]): StatusBarData {
    const blocks = blockDetails.map(detail => {
        if (detail.success === 0 && detail.failure === 0) {
            return 'idle' as const
        }
        if (detail.failure === 0) {
            return 'success' as const
        }
        if (detail.success === 0) {
            return 'failure' as const
        }
        return 'mixed' as const
    })
    const totalSuccess = blockDetails.reduce((sum, detail) => sum + detail.success, 0)
    const totalFailure = blockDetails.reduce((sum, detail) => sum + detail.failure, 0)
    const total = totalSuccess + totalFailure
    return {
        blocks,
        blockDetails,
        successRate: total > 0 ? (totalSuccess / total) * 100 : -1,
        totalSuccess,
        totalFailure,
    }
}

export function calculateStatusBarDataFromRecentRequests(recentRequests: RecentRequestBucket[]): StatusBarData {
    const blockDetails: StatusBlockDetail[] = recentRequests.map((bucket, index) => {
        const success = Number(bucket.success ?? 0)
        const failure = Number(bucket.failed ?? 0)
        const total = success + failure
        const now = Date.now()
        const fallbackEndTime = now - (recentRequests.length - 1 - index) * 10 * 60 * 1000
        const fallbackStartTime = fallbackEndTime - 10 * 60 * 1000
        const startTime = typeof bucket.startTimeMs === 'number' ? bucket.startTimeMs : fallbackStartTime
        const endTime = typeof bucket.endTimeMs === 'number' ? bucket.endTimeMs : fallbackEndTime
        return {
            success,
            failure,
            rate: total > 0 ? success / total : -1,
            startTime,
            endTime,
            totalTokens: 0,
        }
    })
    return buildStatusBarData(blockDetails)
}

export function calculateStatusBarDataFromSummaryPoints(
    points: SummaryTimePoint[],
    windowStartMs: number,
    bucketDurationMs: number,
    bucketCount: number
): StatusBarData {
    const count = Math.max(1, Math.trunc(bucketCount))
    const duration = Math.max(1, Math.trunc(bucketDurationMs))
    const blockDetails: StatusBlockDetail[] = Array.from({ length: count }, (_, index) => {
        const startTime = windowStartMs + index * duration
        return {
            success: 0,
            failure: 0,
            rate: -1,
            startTime,
            endTime: startTime + duration,
            totalTokens: 0,
        }
    })

    points.forEach(point => {
        const timestamp = parseTimestamp(point.time)
        if (!Number.isFinite(timestamp)) {
            return
        }
        const index = Math.floor((timestamp - windowStartMs) / duration)
        const detail = blockDetails[index]
        if (!detail) {
            return
        }
        detail.success += Number(point.success ?? 0)
        detail.failure += Number(point.failure ?? 0)
        detail.totalTokens += Number(point.tokens?.total ?? 0)
        const total = detail.success + detail.failure
        detail.rate = total > 0 ? detail.success / total : -1
    })

    return buildStatusBarData(blockDetails)
}

/**
 * 计算状态栏数据（最近240分钟，分为24个10分钟的时间块）
 * 每个时间块代表窗口内的一个等长区间，用于展示成功/失败趋势
 */
/**
 * 服务健康监测数据（8 行网格，每格对应一个时间桶）
 */
export interface ServiceHealthData {
    blocks: StatusBlockState[]
    blockDetails: StatusBlockDetail[]
    successRate: number
    totalSuccess: number
    totalFailure: number
    rows: number
    cols: number
}

/**
 * Extract unique credential source identifiers from usage data.
 */
export function getCredentialSourcesFromUsage(usageData: unknown): string[] {
    const details = collectUsageDetails(usageData)
    const sources = new Set<string>()
    details.forEach(d => {
        if (d.source) {
            // Strip common prefixes (e.g., "t:" from token-based auth)
            const clean = d.source.replace(/^[a-z]:/, '')
            sources.add(clean || d.source)
        }
    })
    return Array.from(sources).sort((a, b) => a.localeCompare(b))
}

/**
 * Filter usage data by selected models and credentials.
 * Empty arrays mean "all" (no filtering).
 */
export function filterUsageBySelections(
    usageData: unknown,
    selectedModels: string[],
    selectedCredentials: string[],
    selectedApiKeys: string[] = []
): unknown {
    if (selectedModels.length === 0 && selectedCredentials.length === 0 && selectedApiKeys.length === 0) {
        return usageData
    }
    if (!isRecord(usageData)) {
        return usageData
    }

    const apis = getApisRecord(usageData)
    if (!apis) {
        return usageData
    }

    const modelSet = selectedModels.length > 0 ? new Set(selectedModels) : null
    const credSet =
        selectedCredentials.length > 0
            ? new Set(selectedCredentials.map(normalizeCredentialFilterValue).filter(Boolean))
            : null
    const apiKeySet = selectedApiKeys.length > 0 ? new Set(selectedApiKeys) : null

    const filteredApis: Record<string, unknown> = {}
    let totalRequests = 0
    let totalTokens = 0
    let successCount = 0
    let failureCount = 0

    Object.entries(apis).forEach(([apiName, apiEntry]) => {
        if (!isRecord(apiEntry)) {
            return
        }
        const models = isRecord(apiEntry.models) ? apiEntry.models : null
        if (!models) {
            return
        }

        const filteredModels: Record<string, unknown> = {}
        let apiRequests = 0
        let apiTokens = 0

        Object.entries(models).forEach(([modelName, modelEntry]) => {
            if (modelSet && !modelSet.has(modelName)) {
                return
            }
            if (!isRecord(modelEntry)) {
                return
            }

            if (!credSet && !apiKeySet) {
                filteredModels[modelName] = modelEntry
                apiRequests += typeof modelEntry.total_requests === 'number' ? modelEntry.total_requests : 0
                apiTokens += typeof modelEntry.total_tokens === 'number' ? modelEntry.total_tokens : 0
                return
            }

            const details = Array.isArray(modelEntry.details) ? modelEntry.details : []
            const filteredDetails = details.filter((d: unknown) => {
                if (!isRecord(d)) {
                    return false
                }
                if (credSet) {
                    const sourceId = typeof d.source === 'string' ? d.source : ''
                    if (sourceId && !credSet.has(sourceId)) {
                        return false
                    }
                }
                if (apiKeySet) {
                    const key = typeof d.api_key === 'string' ? d.api_key : ''
                    if (key && !apiKeySet.has(key)) {
                        return false
                    }
                }
                return true
            })

            if (filteredDetails.length === 0) {
                return
            }

            let mTokens = 0
            let mSuccess = 0
            let mFailure = 0
            filteredDetails.forEach((d: Record<string, unknown>) => {
                const tok = isRecord(d.tokens) ? d.tokens : null
                mTokens += typeof tok?.total_tokens === 'number' ? tok.total_tokens : 0
                if (d.failed === true) {
                    mFailure++
                } else {
                    mSuccess++
                }
            })

            filteredModels[modelName] = {
                ...modelEntry,
                details: filteredDetails,
                total_requests: filteredDetails.length,
                total_tokens: mTokens,
                success_count: mSuccess,
                failure_count: mFailure,
            }
            apiRequests += filteredDetails.length
            apiTokens += mTokens
            successCount += mSuccess
            failureCount += mFailure
        })

        if (Object.keys(filteredModels).length > 0) {
            filteredApis[apiName] = {
                ...apiEntry,
                models: filteredModels,
                total_requests: apiRequests,
                total_tokens: apiTokens,
            }
            totalRequests += apiRequests
            totalTokens += apiTokens
        }
    })

    if (credSet) {
        return {
            ...usageData,
            apis: filteredApis,
            total_requests: totalRequests,
            total_tokens: totalTokens,
            success_count: successCount,
            failure_count: failureCount,
        }
    }

    return { ...usageData, apis: filteredApis }
}

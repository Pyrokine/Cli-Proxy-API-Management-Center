import type { ClaudeQuotaWindow, ClaudeUsageLimit, KimiQuotaRow } from '@/types'
import { DAY_MS, HOUR_MS, MINUTE_MS, SECOND_MS } from '@/utils/time/durations'
import { formatQuotaResetTime } from './formatters'
import { parseQuotaRecord as asRecord } from './parsers'
import { parseIsoToMs, parseOffsetSecondsToMs, resolveResetMs } from './resetInstants'

function numberValue(value: unknown): number | null {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value
    }
    if (typeof value === 'string' && value.trim()) {
        const parsed = Number(value.trim())
        return Number.isFinite(parsed) ? parsed : null
    }
    return null
}

function integerValue(value: unknown): number | null {
    const parsed = numberValue(value)
    return parsed === null ? null : Math.floor(parsed)
}

function stringValue(value: unknown): string | null {
    if (typeof value === 'string') {
        const trimmed = value.trim()
        return trimmed || null
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
        return String(value)
    }
    return null
}

function formatKimiResetDuration(totalSeconds: number): string {
    const totalMinutes = Math.floor(totalSeconds / SECONDS_PER_MINUTE)
    const days = Math.floor(totalMinutes / MINUTES_PER_DAY)
    const hours = Math.floor((totalMinutes % MINUTES_PER_DAY) / MINUTES_PER_HOUR)
    const minutes = totalMinutes % MINUTES_PER_HOUR

    if (days > 0) {
        return `${days}d ${hours}h`
    }
    if (hours > 0 && minutes > 0) {
        return `${hours}h ${minutes}m`
    }
    if (hours > 0) {
        return `${hours}h`
    }
    if (minutes > 0) {
        return `${minutes}m`
    }
    return '<1m'
}

const DAYS_PER_KIMI_MONTH = 30
const DAYS_PER_WEEK = 7
const HOURS_PER_DAY = DAY_MS / HOUR_MS
const MINUTES_PER_HOUR = HOUR_MS / MINUTE_MS
const MINUTES_PER_DAY = DAY_MS / MINUTE_MS
const SECONDS_PER_MINUTE = MINUTE_MS / SECOND_MS
type KimiTimeUnit = 'second' | 'minute' | 'hour' | 'day' | 'week'

function normalizeKimiTimeUnit(rawUnit: unknown): KimiTimeUnit | null {
    const unit =
        typeof rawUnit === 'string'
            ? rawUnit
                  .trim()
                  .toUpperCase()
                  .replace(/^TIME_UNIT_/, '')
            : ''
    if (unit === 'SECOND' || unit === 'SECONDS') {
        return 'second'
    }
    if (!unit || unit === 'MINUTE' || unit === 'MINUTES') {
        return 'minute'
    }
    if (unit === 'HOUR' || unit === 'HOURS') {
        return 'hour'
    }
    if (unit === 'DAY' || unit === 'DAYS') {
        return 'day'
    }
    if (unit === 'WEEK' || unit === 'WEEKS') {
        return 'week'
    }
    return null
}

function kimiDurationToken(duration: number, rawUnit: unknown): string {
    const unit = normalizeKimiTimeUnit(rawUnit)
    if (unit === 'second') {
        return `${duration}s`
    }
    if (unit === 'hour') {
        return `${duration}h`
    }
    if (unit === 'day') {
        return `${duration}d`
    }
    if (unit === 'week') {
        return `${duration}w`
    }
    if (unit === 'minute') {
        return duration % MINUTES_PER_HOUR === 0 ? `${duration / MINUTES_PER_HOUR}h` : `${duration}m`
    }
    const visibleUnit = stringValue(rawUnit)
    return visibleUnit ? `${duration} ${visibleUnit}` : `${duration}m`
}

function kimiPeriodHours(label: string | undefined, duration: number | null, rawUnit: unknown): number | null {
    if (duration !== null && duration > 0) {
        switch (normalizeKimiTimeUnit(rawUnit)) {
            case 'second':
                return duration / (HOUR_MS / SECOND_MS)
            case 'minute':
                return duration / MINUTES_PER_HOUR
            case 'hour':
                return duration
            case 'day':
                return duration * HOURS_PER_DAY
            case 'week':
                return duration * DAYS_PER_WEEK * HOURS_PER_DAY
            default:
                return null
        }
    }

    const normalized = (label ?? '').toLowerCase()
    if (normalized.includes('weekly') || normalized.includes('week')) {
        return DAYS_PER_WEEK * HOURS_PER_DAY
    }
    if (normalized.includes('daily') || normalized.includes('day')) {
        return HOURS_PER_DAY
    }
    if (normalized.includes('monthly') || normalized.includes('month')) {
        return DAYS_PER_KIMI_MONTH * HOURS_PER_DAY
    }
    if (normalized.includes('5h') || normalized.includes('five hour')) {
        return 5
    }
    return null
}

interface KimiResetInfo {
    resetHint?: string
    resetAtMs: number | null
}

function kimiResetInfo(data: Record<string, unknown>, nowMs: number | null): KimiResetInfo {
    let resetHint: string | null = null
    for (const key of ['reset_at', 'resetAt', 'reset_time', 'resetTime']) {
        const raw = stringValue(data[key])
        if (!raw) {
            continue
        }
        const resetAtMs = parseIsoToMs(raw)
        if (resetAtMs === null) {
            resetHint ??= raw
            continue
        }
        const deltaSeconds = nowMs === null ? 0 : Math.floor((resetAtMs - nowMs) / SECOND_MS)
        return {
            resetHint: deltaSeconds > 0 ? formatKimiResetDuration(deltaSeconds) : undefined,
            resetAtMs,
        }
    }

    if (nowMs !== null) {
        for (const key of ['reset_in', 'resetIn', 'ttl']) {
            const raw = data[key]
            const resetAtMs = parseOffsetSecondsToMs(raw, nowMs)
            if (resetAtMs !== null) {
                return {
                    resetHint: formatKimiResetDuration(Math.floor((resetAtMs - nowMs) / SECOND_MS)),
                    resetAtMs,
                }
            }
            resetHint ??= stringValue(raw)
        }
    }

    return { resetHint: resetHint ?? stringValue(data.reset_hint ?? data.resetHint) ?? undefined, resetAtMs: null }
}

interface KimiRowLabel {
    label?: string
    labelKey?: string
    labelParams?: Record<string, string | number>
}

function kimiLimitLabel(
    item: Record<string, unknown>,
    detail: Record<string, unknown>,
    window: Record<string, unknown>,
    index: number
): KimiRowLabel {
    for (const key of ['name', 'title', 'scope']) {
        const label = stringValue(item[key] ?? detail[key])
        if (label) {
            return { label }
        }
    }

    const duration = integerValue(window.duration ?? item.duration ?? detail.duration)
    const timeUnit =
        window.timeUnit ?? window.time_unit ?? item.timeUnit ?? item.time_unit ?? detail.timeUnit ?? detail.time_unit
    if (duration !== null && duration > 0) {
        return {
            labelKey: 'kimi_quota.limit_window',
            labelParams: { duration: kimiDurationToken(duration, timeUnit) },
        }
    }
    return {
        labelKey: 'kimi_quota.limit_index',
        labelParams: { index: index + 1 },
    }
}

function toKimiRow(
    data: Record<string, unknown>,
    fallbackLabel: KimiRowLabel,
    id: string,
    nowMs: number | null,
    duration: number | null = null,
    timeUnit?: unknown
): KimiQuotaRow | null {
    const limit = integerValue(data.limit)
    if (limit === null || limit <= 0) {
        return null
    }
    let used = integerValue(data.used)
    if (used === null || used < 0) {
        const remaining = integerValue(data.remaining)
        used = remaining === null ? null : limit - remaining
    }
    if (used === null || !Number.isFinite(used) || used < 0) {
        return null
    }

    const explicitLabel = stringValue(data.name ?? data.title ?? data.label)
    const reset = kimiResetInfo(data, nowMs)
    const label = explicitLabel ? { label: explicitLabel } : fallbackLabel
    return {
        id,
        ...label,
        used,
        limit,
        resetHint: reset.resetHint,
        resetAtMs: reset.resetAtMs,
        periodHours: kimiPeriodHours(
            explicitLabel ?? fallbackLabel.label ?? fallbackLabel.labelKey,
            duration,
            timeUnit
        ),
    }
}

export function buildKimiQuotaRows(payload: unknown, nowMs: number | null = Date.now()): KimiQuotaRow[] {
    const root = asRecord(payload)
    const rows: KimiQuotaRow[] = []
    const limits = root?.limits

    if (Array.isArray(limits)) {
        limits.forEach((rawItem, index) => {
            const item = asRecord(rawItem)
            if (!item) {
                return
            }
            const detail = asRecord(item.detail) ?? item
            const window = asRecord(item.window) ?? {}
            const duration = integerValue(window.duration ?? item.duration ?? detail.duration)
            const timeUnit =
                window.timeUnit ??
                window.time_unit ??
                item.timeUnit ??
                item.time_unit ??
                detail.timeUnit ??
                detail.time_unit
            const row = toKimiRow(
                detail,
                kimiLimitLabel(item, detail, window, index),
                `limit-${index}`,
                nowMs,
                duration,
                timeUnit
            )
            if (row) {
                rows.push(row)
            }
        })
    }

    const usage = asRecord(root?.usage)
    if (usage) {
        const summary = toKimiRow(usage, { labelKey: 'kimi_quota.weekly_limit' }, 'summary', nowMs)
        if (summary) {
            rows.push(summary)
        }
    }

    const monthly = asRecord(asRecord(root?.usages)?.limit_month_total)
    const monthlyRatio = numberValue(monthly?.used_ratio)
    if (monthly && monthlyRatio !== null && monthlyRatio >= 0) {
        const used = Math.round(monthlyRatio * 100)
        if (Number.isSafeInteger(used)) {
            const row = toKimiRow(
                { used, limit: 100, reset_time: monthly.reset_time },
                { labelKey: 'kimi_quota.monthly_limit' },
                'monthly',
                nowMs
            )
            if (row) {
                rows.push(row)
            }
        }
    }

    if (rows.length > 0) {
        return rows
    }

    const legacyRows = Array.isArray(payload) ? payload : Array.isArray(root?.usages) ? root.usages : []
    return legacyRows.flatMap((rawRow, index) => {
        const row = asRecord(rawRow)
        if (!row) {
            return []
        }
        const id = stringValue(row.id ?? row.name ?? row.label) ?? `row-${index}`
        const label = stringValue(row.label ?? row.name ?? row.id) ?? id
        const mapped = toKimiRow(row, { label }, id, nowMs)
        return mapped ? [mapped] : []
    })
}

const claudeWindowDefinitions = [
    { key: 'five_hour', id: 'five-hour', labelKey: 'credentials.quota_window_five_hour', periodHours: 5 },
    { key: 'seven_day', id: 'seven-day', labelKey: 'credentials.quota_window_seven_day', periodHours: 168 },
    {
        key: 'seven_day_oauth_apps',
        id: 'seven-day-oauth-apps',
        labelKey: 'credentials.quota_window_seven_day_oauth_apps',
        periodHours: 168,
    },
    {
        key: 'seven_day_opus',
        id: 'seven-day-opus',
        labelKey: 'credentials.quota_window_seven_day_opus',
        periodHours: 168,
    },
    {
        key: 'seven_day_sonnet',
        id: 'seven-day-sonnet',
        labelKey: 'credentials.quota_window_seven_day_sonnet',
        periodHours: 168,
    },
    {
        key: 'seven_day_cowork',
        id: 'seven-day-cowork',
        labelKey: 'credentials.quota_window_seven_day_cowork',
        periodHours: 168,
    },
    {
        key: 'iguana_necktie',
        id: 'seven-day-fable',
        labelKey: 'credentials.quota_window_seven_day_fable',
        periodHours: 168,
    },
] as const

function findFableLimit(usage: Record<string, unknown>): ClaudeUsageLimit | null {
    if (!Array.isArray(usage.limits)) {
        return null
    }
    const candidates = usage.limits.filter((rawLimit): rawLimit is ClaudeUsageLimit => {
        const limit = asRecord(rawLimit)
        if (!limit) {
            return false
        }
        const kind = stringValue(limit.kind)?.toLowerCase()
        const displayName = stringValue(asRecord(asRecord(limit.scope)?.model)?.display_name)?.toLowerCase()
        return (
            kind === 'weekly_scoped' &&
            (displayName === 'fable' || displayName === 'fable 5') &&
            numberValue(limit.percent) !== null
        )
    })
    return candidates.find(limit => limit.is_active === true) ?? candidates[0] ?? null
}

export function buildClaudeQuotaWindows(
    usage: Record<string, unknown>,
    translate: (key: string) => string
): ClaudeQuotaWindow[] {
    const windows: ClaudeQuotaWindow[] = []
    const fableLimit = findFableLimit(usage)
    const balanceKeys = new Set<string>()

    for (const [key, raw] of Object.entries(usage)) {
        const balance = asRecord(raw)
        if (
            !balance ||
            (key !== 'iguana_necktie' &&
                (claudeWindowDefinitions.some(definition => definition.key === key) ||
                    !['limit_dollars', 'used_dollars', 'remaining_dollars', 'utilization', 'resets_at'].every(field =>
                        Object.prototype.hasOwnProperty.call(balance, field)
                    )))
        ) {
            continue
        }
        const remaining = numberValue(balance.remaining_dollars)
        const used = numberValue(balance.used_dollars)
        const limit = numberValue(balance.limit_dollars)
        if ([remaining, used, limit].every(amount => amount === null)) {
            continue
        }
        const reset = stringValue(balance.resets_at)
        const labelKey = key === 'iguana_necktie' ? 'claude_quota.cloud_session_credits' : 'claude_quota.dollar_balance'
        balanceKeys.add(key)
        windows.push({
            id: key === 'iguana_necktie' ? 'cloud-session-credits' : `dollar-${key}`,
            label: translate(labelKey),
            labelKey,
            usedPercent: numberValue(balance.utilization),
            resetLabel: formatQuotaResetTime(reset ?? undefined),
            resetAtMs: resolveResetMs([reset]),
            periodHours: null,
            dollarAmounts: { remaining, used, limit },
        })
    }

    for (const definition of claudeWindowDefinitions) {
        if (balanceKeys.has(definition.key) || (definition.key === 'iguana_necktie' && fableLimit)) {
            continue
        }
        const window = asRecord(usage[definition.key])
        const usedPercent = numberValue(window?.utilization)
        if (!window || usedPercent === null) {
            continue
        }
        const reset = stringValue(window.resets_at)
        windows.push({
            id: definition.id,
            label: translate(definition.labelKey),
            labelKey: definition.labelKey,
            usedPercent,
            resetLabel: formatQuotaResetTime(reset ?? undefined),
            resetAtMs: resolveResetMs([reset]),
            periodHours: definition.periodHours,
        })
    }

    if (fableLimit) {
        const usedPercent = numberValue(fableLimit.percent)
        if (usedPercent !== null) {
            const reset = stringValue(fableLimit.resets_at)
            const labelKey = 'credentials.quota_window_seven_day_fable'
            windows.push({
                id: 'seven-day-fable',
                label: translate(labelKey),
                labelKey,
                usedPercent,
                resetLabel: formatQuotaResetTime(reset ?? undefined),
                resetAtMs: resolveResetMs([reset]),
                periodHours: 168,
            })
        }
    }

    return windows
}

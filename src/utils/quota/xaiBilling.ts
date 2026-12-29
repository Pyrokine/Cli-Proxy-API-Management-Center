import type { XaiAmountUnit, XaiBillingPeriodType, XaiBillingSummary, XaiQuotaAuxiliaryError } from '@/types'
import {
    normalizeStringValue as stringValue,
    parseQuotaRecord as asRecord,
    parseQuotaScalarNumber,
} from '@/utils/quota/parsers'
import { resolveResetMs } from '@/utils/quota/resetInstants'
import { HOUR_MS } from '@/utils/time/durations'

interface ParsedXaiQuota {
    billing: XaiBillingSummary
    planType: string | null
    planCode: string | null
    planName: string | null
    planTier: string | null
}

export function parseXaiQuotaPayload(data: unknown): ParsedXaiQuota | null {
    const root = asRecord(data)
    if (!root) {
        return null
    }
    if (hasOwn(root, 'schema_version')) {
        return parseStandardPayload(root)
    }
    return parseLegacyPayload(root)
}

function periodTimes(periodStart: string | null, periodEnd: string | null) {
    const periodStartMs = resolveResetMs([periodStart])
    const resetAtMs = resolveResetMs([periodEnd])
    const periodHours =
        periodStartMs !== null && resetAtMs !== null && resetAtMs > periodStartMs
            ? (resetAtMs - periodStartMs) / HOUR_MS
            : null
    return { periodStart, periodEnd, resetAtMs, periodHours }
}

function standardPeriods(normalized: Record<string, unknown>, unified: boolean) {
    const weekly = asRecord(normalized.weekly)
    const monthly = unified ? null : asRecord(normalized.monthly)
    const hasSplitPeriods = unified || weekly !== null || monthly !== null
    const weeklyRecord = normalizePeriodType(stringValue(weekly?.period_type)) === 'weekly' ? weekly : null
    const monthlyRecord = normalizePeriodType(stringValue(monthly?.period_type)) === 'monthly' ? monthly : null
    const activePeriod = weeklyRecord ?? monthlyRecord
    const usagePeriod = asRecord(normalized.usage_period)
    const billingPeriod = asRecord(normalized.billing_period)
    const periodType = hasSplitPeriods
        ? normalizePeriodType(stringValue(activePeriod?.period_type))
        : normalizePeriodType(stringValue(usagePeriod?.type))
    const periodStart = hasSplitPeriods ? stringValue(activePeriod?.period_start) : stringValue(usagePeriod?.start)
    const periodEnd = hasSplitPeriods ? stringValue(activePeriod?.period_end) : stringValue(usagePeriod?.end)
    const billingPeriodStart = hasSplitPeriods ? stringValue(monthly?.period_start) : stringValue(billingPeriod?.start)
    const billingPeriodEnd = hasSplitPeriods ? stringValue(monthly?.period_end) : stringValue(billingPeriod?.end)
    return {
        periodType,
        activePeriod,
        monthlyRecord,
        hasSplitPeriods,
        periodStart,
        periodEnd,
        billingPeriodStart,
        billingPeriodEnd,
    }
}

function parseStandardPayload(root: Record<string, unknown>): ParsedXaiQuota | null {
    const schemaVersion = numberValue(root.schema_version)
    const normalized = asRecord(root.normalized)
    if (schemaVersion !== 1 || !normalized || !hasRecognizedStandardField(normalized)) {
        return null
    }

    const billing = asRecord(root.billing)
    const unified = [normalized, billing, asRecord(billing?.config)].some(
        source =>
            source?.unified_billing === true ||
            source?.isUnifiedBillingUser === true ||
            source?.is_unified_billing_user === true
    )
    const planCode = stringValue(normalized.plan_code)
    const planName = stringValue(normalized.plan_name)
    const planTier = stringValue(normalized.plan_tier)
    const {
        periodType,
        activePeriod,
        monthlyRecord,
        hasSplitPeriods,
        periodStart,
        periodEnd,
        billingPeriodStart,
        billingPeriodEnd,
    } = standardPeriods(normalized, unified)
    const monthlyLimit = unified ? null : numberValue(normalized.monthly_limit)
    const includedUsed = unified ? null : numberValue(normalized.included_used)
    const remaining = unified ? null : numberValue(normalized.remaining)
    const onDemandCap = numberValue(normalized.on_demand_cap)
    const onDemandUsed = numberValue(normalized.on_demand_used)
    const usageSource = stringValue(asRecord(root.value_source)?.usage_percent)
    const monthlyDerived =
        usageSource === 'derived:included_used/monthly_limit' || usageSource === 'derived:on_demand_used/on_demand_cap'
    const monthlyUsedPercent = periodType === 'weekly' && monthlyDerived ? null : numberValue(normalized.usage_percent)
    const usagePercent = hasSplitPeriods ? numberValue(activePeriod?.usage_percent) : monthlyUsedPercent
    const periodUsedPercent = periodType === 'monthly' ? usagePercent : null
    const usedPercent = hasSplitPeriods
        ? numberValue(monthlyRecord?.usage_percent)
        : (percentage(includedUsed, monthlyLimit) ?? periodUsedPercent)
    const onDemandPercent = percentage(onDemandUsed, onDemandCap)
    const amountUnit = normalizeAmountUnit(stringValue(normalized.amount_unit))

    return {
        billing: {
            periodType,
            usagePercent,
            ...periodTimes(periodStart, periodEnd),
            productUsage: parseProductUsage(normalized.product_usage),
            used: unified ? null : numberValue(normalized.used),
            includedUsed,
            monthlyLimit,
            remaining: remaining ?? amountRemaining(monthlyLimit, includedUsed),
            onDemandEnabled: booleanValue(normalized.on_demand_enabled),
            onDemandCap,
            onDemandUsed,
            onDemandUsedPercent: onDemandPercent,
            usedPercent,
            prepaidBalance: numberValue(normalized.prepaid_balance),
            billingPeriodStart,
            billingPeriodEnd,
            amountUnit,
            currency: normalizeCurrency(stringValue(normalized.currency)),
            source: stringValue(root.source),
            valueSource: parseValueSource(root.value_source),
            auxiliaryErrors: parseAuxiliaryErrors(root.auxiliary_errors),
        },
        planType: planTier ?? planName ?? planCode ?? inferXaiPlanType(monthlyLimit, amountUnit),
        planCode,
        planName,
        planTier,
    }
}

function legacyAmounts(
    usageRecord: Record<string, unknown>,
    configRecord: Record<string, unknown>,
    root: Record<string, unknown>
) {
    const sources = [usageRecord, configRecord, root]
    const genericUsed = pickNumber(sources, [
        'used_cents',
        'usedCents',
        'usage_cents',
        'usageCents',
        'current_usage_cents',
        'currentUsageCents',
        'spent_cents',
        'spentCents',
        'used',
        'currentUsage',
    ])
    const totalUsed = pickNumber(sources, [
        'total_used',
        'totalUsed',
        'total_usage_cents',
        'totalUsageCents',
        'totalUsage',
    ])
    const explicitIncludedUsed = pickNumber(sources, [
        'included_used',
        'includedUsed',
        'included_used_cents',
        'includedUsedCents',
    ])
    const onDemandUsed = pickNumber(sources, [
        'on_demand_used',
        'onDemandUsed',
        'on_demand_used_cents',
        'onDemandUsedCents',
    ])
    const includedUsed = explicitIncludedUsed ?? genericUsed ?? subtractAmounts(totalUsed, onDemandUsed)
    const used = totalUsed ?? addAmounts(includedUsed, onDemandUsed) ?? genericUsed
    const monthlyLimit = pickNumber(
        [configRecord, root],
        [
            'monthly_limit_cents',
            'monthlyLimitCents',
            'monthly_limit',
            'monthlyLimit',
            'spending_limit_cents',
            'spendingLimitCents',
            'hard_limit_cents',
            'hardLimitCents',
            'credit_limit_cents',
            'creditLimitCents',
            'limit_cents',
            'limitCents',
            'limit',
        ]
    )
    const remaining =
        pickNumber(sources, ['remaining', 'remaining_credits', 'remainingCredits']) ??
        amountRemaining(monthlyLimit, includedUsed)
    const onDemandCap = pickNumber(
        [configRecord, root],
        [
            'on_demand_cap_cents',
            'onDemandCapCents',
            'on_demand_cap',
            'onDemandCap',
            'on_demand_spend_limit_cents',
            'onDemandSpendLimitCents',
            'on_demand_limit_cents',
            'onDemandLimitCents',
        ]
    )
    const usedPercentRaw = pickNumber(sources, [
        'used_percent',
        'usedPercent',
        'usage_percent',
        'usagePercent',
        'utilization',
    ])
    const remainingPercentRaw = pickNumber(sources, ['remaining_percent', 'remainingPercent'])
    const usedFromRemaining = remainingPercentRaw === null ? null : 100 - remainingPercentRaw
    const usedPercent = usedPercentRaw ?? usedFromRemaining ?? percentage(includedUsed, monthlyLimit)
    const onDemandUsedPercent = percentage(onDemandUsed, onDemandCap)
    return { monthlyLimit, includedUsed, used, remaining, onDemandCap, onDemandUsed, usedPercent, onDemandUsedPercent }
}

function parseLegacyPayload(root: Record<string, unknown>): ParsedXaiQuota | null {
    const usageRecord = pickRecord([root], ['usage', 'current_usage', 'billing', 'billing_summary']) ?? root
    const configRecord = pickRecord([root], ['config', 'billing_config', 'limits', 'subscription']) ?? root
    const sources = [usageRecord, configRecord, root]
    const unified = sources.some(
        source => source.isUnifiedBillingUser === true || source.is_unified_billing_user === true
    )
    const currentPeriod = pickRecord([configRecord, usageRecord, root], ['currentPeriod', 'current_period'])
    const explicitPeriodType = normalizePeriodType(stringValue(currentPeriod?.type))
    const productUsage = parseProductUsage(configRecord.productUsage ?? configRecord.product_usage)
    const creditUsagePercent = pickNumber(sources, ['creditUsagePercent', 'credit_usage_percent'])
    const periodStart = stringValue(currentPeriod?.start) ?? pickString(sources, ['period_start', 'periodStart'])
    const periodEnd = stringValue(currentPeriod?.end) ?? pickString(sources, ['period_end', 'periodEnd'])

    const { monthlyLimit, includedUsed, used, remaining, onDemandCap, onDemandUsed, usedPercent, onDemandUsedPercent } =
        legacyAmounts(usageRecord, configRecord, root)
    const billingPeriodStart = pickString(sources, [
        'billing_period_start',
        'billingPeriodStart',
        'start_time',
        'startTime',
    ])
    const billingPeriodEnd = pickString(sources, [
        'billing_period_end',
        'billingPeriodEnd',
        'end_time',
        'endTime',
        'next_reset',
        'nextReset',
        'reset_at',
        'resetAt',
    ])
    const planCode = pickPlanValue([root, configRecord, usageRecord], 'code')
    const planName = pickPlanValue([root, configRecord, usageRecord], 'name')
    const planTier = pickString([root, configRecord, usageRecord], ['subscriptionTier', 'subscription_tier'])
    const prepaidBalance = pickNumber(sources, ['prepaidBalance', 'prepaid_balance'])
    const hasPeriodMeasurements = creditUsagePercent !== null || productUsage.length > 0
    const hasActivePeriod = explicitPeriodType !== 'unknown' || hasPeriodMeasurements
    const hasBillingAmounts = [monthlyLimit, includedUsed, used, remaining, onDemandCap, onDemandUsed].some(
        value => value !== null
    )
    const hasPeriodEnd = Boolean(periodEnd || billingPeriodEnd)
    const hasMeasurements = hasBillingAmounts || usedPercent !== null
    const hasUsage = hasActivePeriod || hasMeasurements || hasPeriodEnd
    const hasPlan = Boolean(planCode || planName || planTier)
    if (!hasUsage && !hasPlan && prepaidBalance === null) {
        return null
    }

    const activePeriodStart = hasActivePeriod || unified ? periodStart : billingPeriodStart
    const activePeriodEnd = hasActivePeriod || unified ? periodEnd : billingPeriodEnd
    let periodType = explicitPeriodType
    if (unified) {
        periodType = explicitPeriodType === 'weekly' ? 'weekly' : 'unknown'
    } else if (explicitPeriodType === 'unknown' && hasUsage) {
        periodType = hasPeriodMeasurements ? 'weekly' : 'monthly'
    }
    const monthly = unified
        ? {
              used: null,
              includedUsed: null,
              monthlyLimit: null,
              remaining: null,
              usedPercent: null,
              billingPeriodStart: null,
              billingPeriodEnd: null,
          }
        : { used, includedUsed, monthlyLimit, remaining, usedPercent, billingPeriodStart, billingPeriodEnd }
    const amountUnit = legacyAmountUnit(sources)

    return {
        billing: {
            periodType,
            usagePercent: periodType === 'weekly' ? creditUsagePercent : monthly.usedPercent,
            ...periodTimes(activePeriodStart, activePeriodEnd),
            productUsage,
            ...monthly,
            onDemandEnabled: pickBoolean(sources, ['onDemandEnabled', 'on_demand_enabled']),
            onDemandCap,
            onDemandUsed,
            onDemandUsedPercent,
            prepaidBalance,
            amountUnit,
            currency: normalizeCurrency(pickString(sources, ['currency', 'currency_code', 'currencyCode'])),
            source: stringValue(root.source) ?? 'legacy',
            valueSource: {},
            auxiliaryErrors: [],
        },
        planType: planTier ?? planName ?? planCode ?? inferXaiPlanType(monthly.monthlyLimit, amountUnit),
        planCode,
        planName,
        planTier,
    }
}

function hasRecognizedStandardField(record: Record<string, unknown>): boolean {
    return [
        'plan_code',
        'plan_name',
        'plan_tier',
        'monthly_limit',
        'used',
        'included_used',
        'remaining',
        'on_demand_enabled',
        'on_demand_cap',
        'on_demand_used',
        'prepaid_balance',
        'usage_percent',
        'usage_period',
        'billing_period',
        'weekly',
        'monthly',
        'product_usage',
    ].some(key => hasOwn(record, key))
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
    return Object.prototype.hasOwnProperty.call(record, key)
}

function numberValue(value: unknown): number | null {
    if (typeof value === 'number' || typeof value === 'string') {
        return parseQuotaScalarNumber(value)
    }
    const record = asRecord(value)
    return record && hasOwn(record, 'val') ? numberValue(record.val) : null
}

function booleanValue(value: unknown): boolean | null {
    if (typeof value === 'boolean') {
        return value
    }
    return null
}

function pickRecord(sources: Array<Record<string, unknown> | null>, keys: string[]): Record<string, unknown> | null {
    return pickOwnValue(sources, keys, asRecord)
}

function pickOwnValue<T>(
    sources: Array<Record<string, unknown> | null>,
    keys: string[],
    parse: (value: unknown) => T | null
): T | null {
    for (const source of sources) {
        for (const key of keys) {
            if (source && hasOwn(source, key)) {
                const parsed = parse(source[key])
                if (parsed !== null) {
                    return parsed
                }
            }
        }
    }
    return null
}

function pickNumber(sources: Array<Record<string, unknown> | null>, keys: string[]): number | null {
    return pickOwnValue(sources, keys, numberValue)
}

function pickString(sources: Array<Record<string, unknown> | null>, keys: string[]): string | null {
    return pickOwnValue(sources, keys, stringValue)
}

function pickBoolean(sources: Array<Record<string, unknown> | null>, keys: string[]): boolean | null {
    return pickOwnValue(sources, keys, booleanValue)
}

function pickPlanValue(sources: Array<Record<string, unknown> | null>, kind: 'code' | 'name'): string | null {
    const directKeys =
        kind === 'code' ? ['planCode', 'plan_code'] : ['planName', 'plan_name', 'subscriptionName', 'subscription_name']
    const direct = pickString(sources, directKeys)
    if (direct) {
        return direct
    }
    const nested = kind === 'code' ? ['code', 'id', 'tier', 'slug'] : ['name', 'displayName', 'display_name', 'label']
    return pickOwnValue(sources, ['plan', 'subscription', 'membership'], value => pickString([asRecord(value)], nested))
}

function parseProductUsage(value: unknown): Array<{ product: string; usagePercent: number | null }> {
    if (!Array.isArray(value)) {
        return []
    }
    return value.flatMap((item, index) => {
        const record = asRecord(item)
        if (!record) {
            return []
        }
        return [
            {
                product: stringValue(record.product) ?? `Product ${index + 1}`,
                usagePercent: numberValue(record.usage_percent ?? record.usagePercent),
            },
        ]
    })
}

function parseValueSource(value: unknown): Record<string, string> {
    const record = asRecord(value)
    if (!record) {
        return {}
    }
    return Object.fromEntries(
        Object.entries(record).flatMap(([key, item]) => {
            const source = stringValue(item)
            return source ? [[key, source]] : []
        })
    )
}

function parseAuxiliaryErrors(value: unknown): XaiQuotaAuxiliaryError[] {
    if (!Array.isArray(value)) {
        return []
    }
    return value.flatMap(item => {
        const record = asRecord(item)
        const source = stringValue(record?.source)
        const code = stringValue(record?.code)
        if (!source || !code) {
            return []
        }
        return [{ source, code, status: numberValue(record?.status) }]
    })
}

function normalizePeriodType(value: string | null): XaiBillingPeriodType {
    const normalized = value?.toLowerCase() ?? ''
    if (normalized.includes('weekly')) {
        return 'weekly'
    }
    if (normalized.includes('monthly')) {
        return 'monthly'
    }
    return 'unknown'
}

function normalizeAmountUnit(value: string | null): XaiAmountUnit {
    switch (value?.trim().toLowerCase()) {
        case 'credit':
        case 'credits':
            return 'credits'
        case 'cent':
        case 'cents':
        case 'currency_minor':
            return 'currency_minor'
        case 'currency':
        case 'currency_major':
        case 'dollar':
        case 'dollars':
            return 'currency_major'
        default:
            return 'unknown'
    }
}

function legacyAmountUnit(sources: Array<Record<string, unknown> | null>): XaiAmountUnit {
    const explicit = normalizeAmountUnit(pickString(sources, ['amount_unit', 'amountUnit', 'unit']))
    if (explicit !== 'unknown') {
        return explicit
    }
    return sources.some(source => Object.keys(source ?? {}).some(key => key.toLowerCase().endsWith('cents')))
        ? 'currency_minor'
        : 'unknown'
}

function normalizeCurrency(value: string | null): string | null {
    const normalized = value?.trim().toUpperCase() ?? ''
    return /^[A-Z]{3}$/.test(normalized) ? normalized : null
}

function percentage(value: number | null, limit: number | null): number | null {
    return value !== null && limit !== null && limit > 0 ? (value / limit) * 100 : null
}

function amountRemaining(limit: number | null, used: number | null): number | null {
    return limit !== null && used !== null ? Math.max(0, limit - used) : null
}

function addAmounts(left: number | null, right: number | null): number | null {
    return left !== null && right !== null ? left + right : null
}

function subtractAmounts(total: number | null, part: number | null): number | null {
    return total !== null && part !== null ? Math.max(0, total - part) : null
}

const XAI_PLAN_BY_MONTHLY_MINOR_UNITS = new Map([
    [150_000, 'supergrokheavy'],
    [15_000, 'supergrok'],
])

function inferXaiPlanType(monthlyLimit: number | null, amountUnit: XaiAmountUnit): string | null {
    if (amountUnit !== 'currency_minor') {
        return null
    }
    return monthlyLimit === null ? null : (XAI_PLAN_BY_MONTHLY_MINOR_UNITS.get(monthlyLimit) ?? null)
}

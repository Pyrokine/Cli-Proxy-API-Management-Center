import { type ApiKeyModelRule, type ApiKeyPolicyLimit, EMPTY_API_KEY_MODEL_RULE } from '@/types/visualConfig'
import { normalizeExcludedModelRules } from './excludedModels'

const MAX_POLICY_LIMIT = 9223372036854775807n
const MAX_POLICY_LIMIT_DIGITS = MAX_POLICY_LIMIT.toString().length
const MAX_NEGATIVE_DURATION_MAGNITUDE = MAX_POLICY_LIMIT + 1n

// noinspection JSNonASCIINames
const GO_DURATION_PART = /(?<number>\d+(?:\.\d*)?|\.\d+)(?<unit>ns|us|µs|μs|ms|s|m|h)/gy

const GO_DURATION_FACTORS: Record<string, bigint> = {
    ns: 1n,
    us: 1_000n,
    ms: 1_000_000n,
    s: 1_000_000_000n,
    m: 60_000_000_000n,
    h: 3_600_000_000_000n,
}

export type ApiKeyPolicyValidationErrorCode =
    'profile' | 'duration' | 'mapping' | 'mapping_duplicate' | 'window' | 'window_duplicate' | 'integer' | 'empty_limit'

type ApiKeyPolicyValidationResult =
    { rule: ApiKeyModelRule; error?: never } | { rule?: never; error: ApiKeyPolicyValidationErrorCode }

export function cloneApiKeyModelRule(rule?: ApiKeyModelRule): ApiKeyModelRule {
    const source = rule ?? EMPTY_API_KEY_MODEL_RULE
    return {
        blockedModels: [...source.blockedModels],
        providers: [...source.providers],
        canonicalModels: [...source.canonicalModels],
        modelMappings: { ...source.modelMappings },
        policyProfile: source.policyProfile,
        reservationTtl: source.reservationTtl,
        limits: source.limits.map(limit => ({ ...limit })),
    }
}

export function isApiKeyPolicyConfigured(rule?: ApiKeyModelRule): boolean {
    if (!rule) {
        return false
    }
    const hasModels = rule.providers.length || rule.canonicalModels.length || Object.keys(rule.modelMappings).length
    const hasLimits = rule.policyProfile.trim() || rule.reservationTtl.trim() || rule.limits.length
    return Boolean(hasModels || hasLimits)
}

function durationFraction(digits: string, factor: bigint): bigint {
    const radix = 10n
    let fractionDigits = 0n
    let fractionScale = 1
    for (const digit of digits) {
        const next = fractionDigits * radix + BigInt(digit)
        if (next > MAX_NEGATIVE_DURATION_MAGNITUDE) {
            break
        }
        fractionDigits = next
        fractionScale *= Number(radix)
    }
    // 按 Go time.ParseDuration 的有效分数位和 float64 舍入计算
    return BigInt(Math.trunc(Number(fractionDigits) * (Number(factor) / fractionScale)))
}

export function parseGoDuration(value: string): bigint | null {
    let duration = value.trim()
    if (!duration) {
        return null
    }
    const negative = duration.startsWith('-')
    const maximum = negative ? MAX_NEGATIVE_DURATION_MAGNITUDE : MAX_POLICY_LIMIT
    if (negative || duration.startsWith('+')) {
        duration = duration.slice(1)
    }
    if (duration === '0') {
        return 0n
    }
    let total = 0n
    let index = 0
    for (const match of duration.matchAll(GO_DURATION_PART)) {
        if (match.index !== index) {
            return null
        }
        const [wholeRaw = '', fractionRaw = ''] = (match.groups?.number ?? '').split('.')
        const unit = match.groups?.unit ?? ''
        const factor = GO_DURATION_FACTORS[unit === 'µs' || unit === 'μs' ? 'us' : unit]
        if (factor === undefined) {
            return null
        }
        const whole = BigInt(wholeRaw || '0')
        total += whole * factor + durationFraction(fractionRaw, factor)
        if (total > maximum) {
            return null
        }
        index += match[0].length
    }
    if (index !== duration.length || index === 0) {
        return null
    }
    return negative ? -total : total
}

export function parsePositiveGoDuration(value: string): bigint | null {
    const duration = parseGoDuration(value)
    return duration !== null && duration > 0n ? duration : null
}

function parsePolicyLimitInteger(value: string): bigint | null {
    const trimmed = value.trim()
    if (!trimmed) {
        return 0n
    }
    if (trimmed.length > MAX_POLICY_LIMIT_DIGITS || !/^\d+$/.test(trimmed)) {
        return null
    }
    const parsed = BigInt(trimmed)
    return parsed <= MAX_POLICY_LIMIT ? parsed : null
}

function readPolicyLimits(limitDrafts: ApiKeyPolicyLimit[]): ApiKeyPolicyLimit[] | ApiKeyPolicyValidationErrorCode {
    const limits: ApiKeyPolicyLimit[] = []
    const windows = new Set<bigint>()
    for (const limit of limitDrafts) {
        const window = limit.window.trim()
        const requestsRaw = limit.requests.trim()
        const tokensRaw = limit.tokens.trim()
        const costMicroRaw = limit.costMicro.trim()
        if (![window, requestsRaw, tokensRaw, costMicroRaw].some(Boolean)) {
            continue
        }
        const requests = parsePolicyLimitInteger(requestsRaw)
        const tokens = parsePolicyLimitInteger(tokensRaw)
        const costMicro = parsePolicyLimitInteger(costMicroRaw)
        if (requests === null || tokens === null || costMicro === null) {
            return 'integer'
        }
        const windowValue = parsePositiveGoDuration(window)
        if (windowValue === null) {
            return 'window'
        }
        if (windows.has(windowValue)) {
            return 'window_duplicate'
        }
        windows.add(windowValue)
        if (!(requests || tokens || costMicro)) {
            return 'empty_limit'
        }
        limits.push({
            window,
            requests: requestsRaw,
            tokens: tokensRaw,
            costMicro: costMicroRaw,
        })
    }
    return limits
}

export function validateApiKeyPolicyDraft(
    draftRule: ApiKeyModelRule,
    mappings: Array<{ source: string; target: string }>,
    limitDrafts: ApiKeyPolicyLimit[]
): ApiKeyPolicyValidationResult {
    const profile = draftRule.policyProfile.trim()
    if (profile && !/^[A-Za-z0-9._-]{1,128}$/.test(profile)) {
        return { error: 'profile' }
    }
    const ttl = draftRule.reservationTtl.trim()
    if (ttl && parsePositiveGoDuration(ttl) === null) {
        return { error: 'duration' }
    }

    const modelMappings: Record<string, string> = {}
    const mappingSources = new Set<string>()
    for (const mapping of mappings) {
        const source = mapping.source.trim()
        const target = mapping.target.trim()
        if (!source && !target) {
            continue
        }
        if (!source || !target) {
            return { error: 'mapping' }
        }
        const normalizedSource = source.toLowerCase().replace(/^models\//, '')
        if (mappingSources.has(normalizedSource)) {
            return { error: 'mapping_duplicate' }
        }
        mappingSources.add(normalizedSource)
        modelMappings[source] = target
    }

    const limits = readPolicyLimits(limitDrafts)
    if (typeof limits === 'string') {
        return { error: limits }
    }

    return {
        rule: {
            ...cloneApiKeyModelRule(draftRule),
            providers: normalizeExcludedModelRules(draftRule.providers),
            canonicalModels: normalizeExcludedModelRules(draftRule.canonicalModels),
            modelMappings,
            policyProfile: profile,
            reservationTtl: ttl,
            limits,
        },
    }
}

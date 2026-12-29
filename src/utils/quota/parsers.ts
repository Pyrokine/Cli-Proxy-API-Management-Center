/**
 * Normalization and parsing functions for quota data.
 */

export function parseQuotaRecord(value: unknown): Record<string, unknown> | null {
    let decoded = value
    while (typeof decoded === 'string' && decoded.trim()) {
        try {
            decoded = JSON.parse(decoded)
        } catch {
            return null
        }
    }
    return decoded !== null && typeof decoded === 'object' && !Array.isArray(decoded)
        ? (decoded as Record<string, unknown>)
        : null
}

export function parseQuotaScalarNumber(value: number | string): number | null {
    const normalized = typeof value === 'string' ? value.trim().replace(/[$,%\s]/g, '') : value
    if (normalized === '') {
        return null
    }
    const number = Number(normalized)
    return Number.isFinite(number) ? number : null
}

export function normalizeStringValue(value: unknown): string | null {
    if (typeof value === 'string') {
        const trimmed = value.trim()
        return trimmed ? trimmed : null
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value.toString()
    }
    return null
}

const PLAN_ALIASES = new Map([
    ['chatgptplus', 'plus'],
    ['chatgptpromax', 'promax'],
    ['pro500', 'promax'],
    ['chatgptpro', 'pro'],
    ['chatgptprolite', 'prolite'],
    ['selfservebusinessprolite', 'business_premium'],
    ['businesspremium', 'business_premium'],
    ['chatgptteam', 'team'],
    ['chatgptfree', 'free'],
    ['freetier', 'free'],
    ['g1protier', 'pro'],
    ['g1ultratier', 'ultra'],
    ['g1ultralitetier', 'ultralite'],
])

export function normalizePlanType(value: unknown): string | null {
    const normalized = normalizeStringValue(value)
    if (!normalized) {
        return null
    }
    if (/^x[\s_-]*premium\s*\+$/i.test(normalized)) {
        return 'xpremiumplus'
    }
    const compact = normalized.toLowerCase().replace(/[^a-z0-9]+/g, '')
    return PLAN_ALIASES.get(compact) ?? (compact || null)
}

export function normalizeCodexAccountCredits(value: unknown): { balance: string | null; unlimited: boolean } {
    const credits =
        value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
    const raw = credits?.balance
    const amount = normalizeStringValue(raw)
    return {
        balance: amount && /^\d+(?:\.\d+)?$/.test(amount) && Number.isFinite(Number(amount)) ? amount : null,
        unlimited: credits?.unlimited === true,
    }
}

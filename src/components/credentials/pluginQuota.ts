import { authFileQuotaProvider, normalizeAuthFileProvider } from '@/features/authFiles/constants'
import type { AuthFileItem } from '@/types/authFile'
import { resolveResetMs } from '@/utils/quota/resetInstants'
import type { CredentialField, QuotaItem } from './CredentialCard'

export interface PluginQuotaView {
    plan: string | null
    summary: CredentialField[]
    items: QuotaItem[]
}

export interface PluginQuotaResult {
    identity: string
    payload?: unknown
    lastRefresh?: Date
    loading: boolean
    error?: string
}

const builtInQuotaProviders = new Set([
    'antigravity',
    'anthropic',
    'claude',
    'codex',
    'devin',
    'gemini',
    'gemini-cli',
    'google-ultra',
    'kimi',
    'kimi-ai',
    'kimi.ai',
    'kimi.com',
    'meta',
    'xai',
])

export function supportsUncachedQuota(file: AuthFileItem, googleUltraAvailable: boolean): boolean {
    const provider = normalizeAuthFileProvider(authFileQuotaProvider(file))
    if (provider === 'google-ultra') {
        return googleUltraAvailable && !file.disabled && file.status?.trim().toLowerCase() !== 'disabled'
    }
    if (provider === 'copilot') {
        return !file.quotaPluginId
    }
    return builtInQuotaProviders.has(provider) && !['meta', 'kimi-ai', 'kimi.ai'].includes(provider)
}

export function isPluginQuotaFile(file: AuthFileItem): boolean {
    if (file.disabled || file.status?.trim().toLowerCase() === 'disabled') {
        return false
    }
    const provider = normalizeAuthFileProvider(authFileQuotaProvider(file))
    if (provider === 'copilot') {
        return Boolean(file.quotaPluginId)
    }
    return !builtInQuotaProviders.has(provider) && (Boolean(file.quotaPluginId) || file.supportsQuota === true)
}

export function buildPluginQuotaIdentity(file: AuthFileItem, authGeneration: number, quotaGeneration: string): string {
    return JSON.stringify([
        authGeneration,
        quotaGeneration,
        file.name,
        String(file.authIndex ?? file['auth_index'] ?? '').trim(),
        file.updatedAt,
        file.modified,
        file.type,
        file.provider,
        file.quotaProvider,
        file.quotaPluginId,
        isPluginQuotaFile(file),
    ])
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

function parseMetric(raw: unknown, index: number, language: string): CredentialField {
    const metric = asRecord(raw)
    const key = text(metric?.key)
    const label = text(metric?.label)
    if (!metric || !key || !label) {
        throw new Error('invalid plugin quota metric')
    }
    const amount = metric.value
    if (typeof amount !== 'number' || !Number.isFinite(amount)) {
        throw new Error('invalid plugin quota metric')
    }
    const unit = text(metric.unit)
    const currency = text(metric.currency)
    if (metric.format !== undefined && metric.format !== 'number' && metric.format !== 'currency') {
        throw new Error('invalid plugin quota metric format')
    }
    if (metric.format === 'currency' && !/^[A-Z]{3}$/.test(currency)) {
        throw new Error('invalid plugin quota currency')
    }
    const formatted =
        metric.format === 'currency'
            ? new Intl.NumberFormat(language, { style: 'currency', currency }).format(amount)
            : new Intl.NumberFormat(language, { maximumFractionDigits: 2 }).format(amount)
    return { id: `plugin-metric-${key}-${index}`, label, value: unit ? `${formatted} ${unit}` : formatted }
}

function parseGroup(rawGroup: unknown, groupIndex: number): QuotaItem[] {
    const group = asRecord(rawGroup)
    if (!group || (group.buckets != null && !Array.isArray(group.buckets))) {
        throw new Error('invalid plugin quota group')
    }
    const groupName = text(group.displayName)
    return (group.buckets ?? []).map((rawBucket: unknown, bucketIndex: number) => {
        const bucket = asRecord(rawBucket)
        const fraction = bucket?.remainingFraction
        if (typeof fraction !== 'number' || !(fraction >= 0 && fraction <= 1)) {
            throw new Error('invalid plugin quota bucket')
        }
        const bucketName = text(bucket?.description) || text(bucket?.window) || text(bucket?.displayName)
        const reset = text(bucket?.resetTime)
        return {
            id: `plugin-${groupIndex}-${bucketIndex}`,
            model: [groupName, bucketName].filter(Boolean).join(' · ') || 'Quota',
            percent: Math.round(fraction * 100),
            resetAtMs: reset ? resolveResetMs([reset]) : null,
        }
    })
}

export function parsePluginQuota(value: unknown, language: string): PluginQuotaView {
    const payload = asRecord(value)
    if (!payload) {
        throw new Error('invalid plugin quota response')
    }

    const subscription = asRecord(payload.subscription)
    if (payload.subscription != null && !subscription) {
        throw new Error('invalid plugin quota subscription')
    }
    const tier = text(subscription?.tierName) || text(subscription?.plan)
    const plan = tier || text(subscription?.tierId) || null
    if (payload.summary != null && !Array.isArray(payload.summary)) {
        throw new Error('invalid plugin quota summary')
    }
    if (payload.groups != null && !Array.isArray(payload.groups)) {
        throw new Error('invalid plugin quota groups')
    }
    const summary = Array.from(payload.summary ?? [], (metric, index) => parseMetric(metric, index, language))
    const items = (payload.groups ?? []).flatMap(parseGroup)
    if (!plan && summary.length === 0 && items.length === 0) {
        throw new Error('empty plugin quota response')
    }
    return { plan, summary, items }
}

import {
    authFileQuotaProvider,
    fileNeedsRecoverySignIn,
    formatAuthFileDisplayName,
} from '@/features/authFiles/constants'
import { authFileIdentitySearchTokens, deriveAuthFileIdentity } from '@/features/authFiles/identity'
import type { useQuotaStore } from '@/stores/useQuotaStore'
import type { AuthFileItem } from '@/types/authFile'
import type { QuotaCacheMetadata } from '@/types/quota'
import { quotaCredentialKey } from '@/utils/quota/credentialKey'
import {
    hasLowQuota,
    isQuotaStale,
    quotaNeedsRefresh,
    quotaSnapshotExpired,
    quotaWindowTrend,
} from '@/utils/quota/history'
import { resolveResetMs } from '@/utils/quota/resetInstants'
import { buildPluginQuotaIdentity, isPluginQuotaFile, parsePluginQuota, supportsUncachedQuota } from './pluginQuota'

export const buildAuthFileWildcardSearch = (term: string): RegExp | null => {
    const normalized = term.trim()
    if (!normalized.includes('*') && !normalized.includes('?')) {
        return null
    }
    const escaped = normalized
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*')
        .replace(/\?/g, '.')
    return new RegExp(escaped, 'i')
}

export function matchesAuthFileSearch(
    file: AuthFileItem,
    term: string,
    wildcard = buildAuthFileWildcardSearch(term),
    query = term.trim().toLowerCase()
): boolean {
    return (
        !query ||
        authFileIdentitySearchTokens(file).some(token =>
            wildcard ? wildcard.test(token) : token.toLowerCase().includes(query)
        )
    )
}

export type QuotaFilter = 'all' | 'missing' | 'stale' | 'failed' | 'low' | 'relogin' | 'due'

export function matchesQuotaFilter(
    file: AuthFileItem,
    filter: QuotaFilter,
    metadata: Record<string, QuotaCacheMetadata>,
    now: number,
    quotaReadFailed = false,
    googleUltraAvailable = false
): boolean {
    if (filter === 'all') {
        return true
    }
    if (filter === 'relogin') {
        return !file.disabled && file.status?.trim().toLowerCase() !== 'disabled' && fileNeedsRecoverySignIn(file)
    }
    const key = quotaCredentialKey(authFileQuotaProvider(file), file.name, file.authIndex)
    const meta = metadata[key]
    if (!meta) {
        if (!supportsUncachedQuota(file, googleUltraAvailable)) {
            return false
        }
        return filter === 'due' || (quotaReadFailed ? filter === 'failed' : filter === 'missing')
    }
    if (meta.type === 'meta' || isPluginQuotaFile(file)) {
        return false
    }
    switch (filter) {
        case 'missing':
            return !meta.lastRefreshAt && !meta.lastSuccessAt && meta.status === 'idle'
        case 'stale':
            return isQuotaStale(meta, now)
        case 'failed':
            return meta.status === 'error' || Boolean(meta.queryIssue) || meta.freshness === 'partial'
        case 'low':
            return hasLowQuota(meta, now)
        case 'due':
            return quotaNeedsRefresh(meta, now)
    }
}

export interface ActiveQuotaFilter {
    value: Exclude<QuotaFilter, 'all'>
    metadata: Record<string, QuotaCacheMetadata>
    now: number
    quotaReadFailed?: boolean
    googleUltraAvailable?: boolean
}

export function filterAuthFiles(
    files: AuthFileItem[],
    options: {
        searchQuery: string
        statusFilter: string
        typeFilter: string
        quotaStatusMap: Record<string, string>
        quota?: ActiveQuotaFilter
        vendorId: string
        vendorLabel: string
        t: (key: string) => string
    }
): AuthFileItem[] {
    if (options.typeFilter === 'api-key') {
        return []
    }
    const query = options.searchQuery.trim().toLowerCase()
    const wildcard = buildAuthFileWildcardSearch(query)
    const { quota } = options
    return files.filter(file => {
        if (
            quota &&
            !matchesQuotaFilter(
                file,
                quota.value,
                quota.metadata,
                quota.now,
                quota.quotaReadFailed,
                quota.googleUltraAvailable
            )
        ) {
            return false
        }
        const quotaProvider = authFileQuotaProvider(file)
        const quotaStatus = options.quotaStatusMap[quotaCredentialKey(quotaProvider, file.name, file.authIndex)]
        if (!matchesAuthFileSearch(file, options.searchQuery, wildcard, query)) {
            const provider = file.provider ? String(file.provider).trim() : quotaProvider
            const searchable = [
                options.vendorLabel,
                options.vendorId,
                formatAuthFileDisplayName(file.name),
                provider,
                file.priority,
                options.t(file.disabled ? 'credentials.filter_disabled' : 'credentials.filter_available'),
                quotaStatus || file.status,
            ]
                .flatMap(value => String(value ?? '').split(/\s+/))
                .filter(Boolean)
                .join(' ')
            const matches = wildcard ? wildcard.test(searchable) : searchable.toLowerCase().includes(query)
            if (!matches) {
                return false
            }
        }
        const status = String(file.status ?? '')
            .trim()
            .toLowerCase()
        const disabled = file.disabled === true || status === 'disabled'
        if (options.statusFilter === 'problem' || options.statusFilter === 'disabled-problem') {
            const message = String(file.statusMessage ?? file['status_message'] ?? '').trim()
            const hasProblem = fileNeedsRecoverySignIn(file) || Boolean(message)
            return hasProblem && (options.statusFilter === 'problem' || disabled)
        }
        if (options.statusFilter === 'disabled') {
            return disabled
        }
        if (options.statusFilter === 'all') {
            return true
        }
        if (disabled) {
            return false
        }
        const unavailable = file.unavailable === true || status === 'error' || status === 'unavailable'
        const exhausted = status === 'quota_exceeded' || quotaStatus === 'quota_exceeded'
        switch (options.statusFilter) {
            case 'available':
                return !unavailable && !exhausted
            case 'error':
                return unavailable
            case 'exhausted':
                return exhausted
            default:
                return true
        }
    })
}

export function sortAuthFilesByRecovery(
    files: readonly AuthFileItem[],
    state: ReturnType<typeof useQuotaStore.getState>,
    nowMs: number,
    authGeneration: number
): AuthFileItem[] {
    return files
        .map((file, index) => {
            const provider = authFileQuotaProvider(file)
            const key = quotaCredentialKey(provider, file.name, file.authIndex)
            const isPluginQuota = isPluginQuotaFile(file)
            let atMs: number | null = null
            const observe = (value: number | null | undefined, offset = 0) => {
                if (typeof value !== 'number' || !Number.isFinite(value)) {
                    return
                }
                const instant = value - offset
                if (instant > nowMs && (atMs === null || instant < atMs)) {
                    atMs = instant
                }
            }
            const quota = isPluginQuota
                ? undefined
                : [
                      state.antigravityQuota[key],
                      state.claudeQuota[key],
                      state.codexQuota[key],
                      state.devinQuota[key],
                      state.geminiCliQuota[key],
                      state.googleUltraQuota[key],
                      state.kimiQuota[key],
                      state.xaiQuota[key],
                  ].find(value => value != null)
            const meta = state.quotaMetadata[key]
            const observeWindow = (id: string, at: number | null | undefined, offset = 0) => {
                if (!quotaWindowTrend(meta, id, nowMs)?.idle) {
                    observe(at, offset)
                }
            }
            if (quota?.status === 'success' && !quotaSnapshotExpired(meta, nowMs)) {
                if ('resetAtMs' in quota && !file.disabled && file.status?.trim().toLowerCase() !== 'disabled') {
                    observe(quota.resetAtMs)
                }
                if ('windows' in quota) {
                    quota.windows.forEach(window => observeWindow(window.id, window.resetAtMs))
                }
                if ('groups' in quota) {
                    quota.groups.forEach(group =>
                        observeWindow(group.id, group.resetAtMs, quota.serverTimeOffsetMs ?? 0)
                    )
                }
                if ('buckets' in quota) {
                    quota.buckets.forEach(bucket => observeWindow(bucket.id, bucket.resetAtMs))
                }
                if ('rows' in quota) {
                    quota.rows.forEach(row => observeWindow(row.id, row.resetAtMs))
                }
                if ('rateLimitResetCredits' in quota) {
                    quota.rateLimitResetCredits?.forEach(credit => {
                        if (credit.status === 'available' && credit.expiryState === 'valid') {
                            observe(resolveResetMs([credit.expiresAt]))
                        }
                    })
                }
                if ('billing' in quota && quota.billing?.periodType === 'weekly') {
                    observe(quota.billing.resetAtMs ?? resolveResetMs([quota.billing.periodEnd]))
                }
            }
            const authIndex = String(file.authIndex ?? file['auth_index'] ?? '').trim()
            const plugin = isPluginQuota ? state.pluginQuota[key]?.[authIndex] : undefined
            if (plugin?.payload !== undefined && !plugin.error && !plugin.loading) {
                const generation = JSON.stringify([
                    state.cacheGeneration,
                    state.subjectVersions[key]?.localGeneration ?? 0,
                    state.subjectVersions[key]?.backendGeneration ?? 0,
                ])
                if (plugin.identity === buildPluginQuotaIdentity(file, authGeneration, generation)) {
                    parsePluginQuota(plugin.payload, 'en').items.forEach(item => observe(item.resetAtMs))
                }
            }
            return { file, index, atMs }
        })
        .sort((left, right) => {
            if (left.atMs === null && right.atMs === null) {
                return left.index - right.index
            }
            if (left.atMs === null) {
                return 1
            }
            if (right.atMs === null) {
                return -1
            }
            return left.atMs - right.atMs || left.index - right.index
        })
        .map(({ file }) => file)
}

export function compareAuthFilesBySafeIdentity(
    left: AuthFileItem,
    right: AuthFileItem,
    names?: ReadonlyMap<AuthFileItem, string>
): number {
    const a = names?.get(left) ?? deriveAuthFileIdentity(left).primary
    const b = names?.get(right) ?? deriveAuthFileIdentity(right).primary
    return a.localeCompare(b, undefined, { sensitivity: 'base' }) || left.name.localeCompare(right.name)
}

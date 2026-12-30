import { type AuthFileMutation, authFileSelectionKey } from '@/components/credentials/credentialsDataLifecycle'
import { Button } from '@/components/ui/Button'
import { IconChevronDown, IconChevronUp, IconKey, IconLogIn, IconPlus, IconUpload } from '@/components/ui/icons'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { MultiSelect } from '@/components/ui/MultiSelect'
import { Pagination } from '@/components/ui/Pagination'
import { Select } from '@/components/ui/Select'
import { AuthFileModelsModal } from '@/features/authFiles/components/AuthFileModelsModal'
import {
    authFileQuotaProvider,
    fileNeedsRecoverySignIn,
    formatAuthFileDisplayName,
    formatModified,
    inferProviderFromAuthFileName,
    normalizeAuthFileProvider,
} from '@/features/authFiles/constants'
import { isRuntimeOnlyAuthFile } from '@/features/authFiles/hooks/useAuthFilesPrefixProxyEditor'
import { deriveAuthFileIdentity } from '@/features/authFiles/identity'
import { useCredentialQuota } from '@/hooks/useCredentialQuota'
import { useLocalStorage } from '@/hooks/useLocalStorage'
import { usePageViewport } from '@/hooks/usePagination'
import { createProviderEditModalState, providerEditTriggerId } from '@/hooks/useProviderEditPresentation'
import type { AccountInspectionResult } from '@/services/api/accountInspection'
import { authFilesApi } from '@/services/api/authFiles'
import { apiClient } from '@/services/api/client'
import { findOAuthCredential, type OAuthProvider } from '@/services/api/oauth'
import { quotaApi } from '@/services/api/quota'
import type { SummaryApiKeyStats, SummaryTimePoint } from '@/services/api/usage'
import { useAuthFileRefreshStore } from '@/stores/useAuthFileRefreshStore'
import { authFileStatusRequestKey, useAuthFileStatusStore } from '@/stores/useAuthFileStatusStore'
import { useAuthStore } from '@/stores/useAuthStore'
import { useNotificationStore } from '@/stores/useNotificationStore'
import { areQuotaSubjectsCurrent, captureQuotaRequestClaim, useQuotaStore } from '@/stores/useQuotaStore'
import { useTimezoneStore } from '@/stores/useTimezoneStore'
import type {
    ClaudeResetGrants,
    CodexRateLimitResetCredit,
    CodexResetCreditCountState,
    CodexResetCreditDetailsState,
    GeminiKeyConfig,
    OpenAIProviderConfig,
    ProviderKeyConfig,
} from '@/types'
import type { AuthFileItem } from '@/types/authFile'
import { formatDateTime, maskApiKey } from '@/utils/format'
import { generateId } from '@/utils/helpers'
import { isModelScopedProviderError, parseProviderError } from '@/utils/providerError'
import {
    type CodexResetCreditAvailability,
    type CodexResetCreditProbe,
    parseCodexResetCreditProbe,
    runCodexResetCreditAction,
    selectableCodexResetCredits,
} from '@/utils/quota/codexResetCredits'
import { quotaCredentialKey } from '@/utils/quota/credentialKey'
import { normalizePlanType } from '@/utils/quota/parsers'
import { resolveCodexPlanType, resolveCodexSubscriptionActiveUntil } from '@/utils/quota/resolvers'
import { calculateStatusBarDataFromRecentRequests, calculateStatusBarDataFromSummaryPoints } from '@/utils/usage'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'
import { apiKeyMatchesStatus, buildManualKeyCardItems, type ManualKeyCardItem } from './apiKeyStatus'
import { type ActiveQuotaFilter, compareAuthFilesBySafeIdentity, filterAuthFiles } from './authFileListLogic'
import { CookieAuthFlow } from './CookieAuthFlow'
import { CredentialCard, type CredentialField, type CredentialRuntimeState } from './CredentialCard'
import credentialCardStyles from './CredentialCard.module.scss'
import type { VendorData } from './hooks/useCredentialsData'
import { useVendorActions } from './hooks/useVendorActions'
import type { VendorDefinition } from './hooks/useVendorRegistry'
import { OAuthLoginAction } from './OAuthLoginAction'
import { buildPluginQuotaIdentity, isPluginQuotaFile, parsePluginQuota, type PluginQuotaResult } from './pluginQuota'
import styles from './VendorSection.module.scss'
import { VertexImportFlow } from './VertexImportFlow'

interface QuotaSchedulerLike {
    googleUltraAvailable?: boolean
    getLastRefreshTime: (name: string) => Date | null
    getNextRefreshTime: (name: string) => Date | null
    getStatus: (name: string) => string
    isRefreshing: (name: string) => boolean
    isAutoRefreshEnabled: () => boolean | undefined
    quotaReadFailed?: boolean
    refreshNow: (name: string) => void | Promise<void>
    refreshMany: (names: string[]) => void | Promise<void>
}

interface VendorSectionProps {
    vendor: VendorDefinition
    data: VendorData
    aliases?: Record<string, string>
    onAliasChange?: (reference: string, alias: string) => Promise<boolean>
    disableControls: boolean
    onRefresh: () => Promise<void>
    onAuthFileMutation: (mutation: AuthFileMutation | AuthFileMutation[]) => Promise<void>
    onAuthFileEdit: (file: AuthFileItem) => void
    searchQuery?: string
    statusFilter?: 'all' | 'available' | 'exhausted' | 'error' | 'disabled' | 'problem' | 'disabled-problem'
    initialListPreferences?: { pageSize?: number; sortMode?: 'default' | 'az' | 'priority' }
    typeFilter?: 'all' | 'api-key' | 'auth-file'
    selectedItems?: Set<string>
    onToggleSelect?: (id: string) => void
    onSelectVendorFiles?: (fileKeys: string[], selected: boolean) => void
    onVisibleAuthFilesChange?: (vendorId: string, fileKeys: string[]) => void
    quotaStatusMap?: Record<string, string>
    quota?: ActiveQuotaFilter
    authIndexUsageStats?: Record<string, SummaryApiKeyStats>
    authIndexTimeSeries?: Record<string, SummaryTimePoint[]>
    authIndexUsageWindow?: {
        startMs: number
        bucketDurationMs: number
        bucketCount: number
    }
    authIndexUsageLoadFailed?: boolean
    usageStatisticsEnabled?: boolean
    accountHealthByAuthIndex?: Record<string, AccountInspectionResult>
    accountHealthLoadFailed?: boolean
    scheduler: QuotaSchedulerLike
}

type ActiveFlow = { type: 'oauth'; provider: OAuthProvider } | { type: 'cookie' } | { type: 'json-import' } | null

const wildcardToRegExp = (pattern: string): RegExp | null => {
    const normalized = pattern.trim()
    if (!normalized) {
        return null
    }
    const escaped = normalized
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*')
        .replace(/\?/g, '.')
    return new RegExp(escaped, 'i')
}

const matchesSearchQuery = (value: string, query: string, wildcard: RegExp | null): boolean => {
    if (!query) {
        return true
    }
    return wildcard ? wildcard.test(value) : value.toLowerCase().includes(query)
}

const joinSearchTokens = (items: Array<string | number | null | undefined | false>): string =>
    items
        .flatMap(item => String(item ?? '').split(/\s+/))
        .map(item => item.trim())
        .filter(Boolean)
        .join(' ')

const authFileProviderLabel = (file: AuthFileItem): string =>
    String(file.provider || file.type || inferProviderFromAuthFileName(file.name) || '').trim()

const authFileQuotaKey = (file: AuthFileItem): string =>
    quotaCredentialKey(authFileQuotaProvider(file), file.name, file.authIndex)

const modelSearchTokens = (models?: GeminiKeyConfig['models']): string[] =>
    Array.isArray(models)
        ? models
              .flatMap(model => [model.name, model.alias, model.testModel])
              .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
        : []

const backendMaskedApiKey = (key: string): string => {
    if (key.length > 8) {
        return `${key.slice(0, 4)}...${key.slice(-4)}`
    }
    if (key.length > 4) {
        return `${key.slice(0, 2)}...${key.slice(-2)}`
    }
    if (key.length > 2) {
        return `${key.slice(0, 1)}...${key.slice(-1)}`
    }
    return key
}

const apiKeySearchTokens = (apiKey: string | undefined): string[] => {
    const key = apiKey?.trim()
    return key ? [key, maskApiKey(key), backendMaskedApiKey(key)] : []
}

const formatSize = (bytes: number): string => {
    if (bytes < 1024) {
        return `${bytes}B`
    }
    if (bytes < 1024 * 1024) {
        return `${(bytes / 1024).toFixed(1)}KB`
    }
    return `${(bytes / (1024 * 1024)).toFixed(1)}MB`
}

function parseDateLike(value: string | number | null | undefined): Date | null {
    if (value === null || value === undefined || value === '') {
        return null
    }
    const date =
        typeof value === 'number'
            ? new Date(value > 1_000_000_000_000 ? value : value * 1000)
            : new Date(value.replace(/(?<fraction>\.\d{3})\d+/, '$1'))
    return Number.isNaN(date.getTime()) ? null : date
}

function formatDateLike(value: string | number | null | undefined, language: string): string | null {
    const date = parseDateLike(value)
    return date ? formatDateTime(date, language) : null
}

function dateLikeToISOString(value: string | number | null | undefined): string | undefined {
    return parseDateLike(value)?.toISOString()
}

const PREMIUM_CODEX_PLAN_TYPES = new Set(['pro', 'prolite', 'business_premium', 'supergrokheavy'])

function formatPlanLabel(plan: string, t: ReturnType<typeof useTranslation>['t'], provider?: string): string {
    const normalized = normalizePlanType(plan)
    if (!normalized) {
        return plan
    }

    if (provider === 'meta') {
        return plan.trim()
    }
    if (provider === 'codex') {
        const translated = t(`codex_quota.plan_${normalized}`, { defaultValue: '' })
        return translated || plan
    }
    if (provider === 'claude') {
        const tier = normalized === 'max5x' ? 'max5' : normalized === 'max20x' ? 'max20' : normalized
        return t(`claude_quota.plan_${tier}`, { defaultValue: plan })
    }
    if (provider === 'xai') {
        if (normalized === 'xpremiumplus') {
            return 'X Premium+'
        }
        const translated = t(`xai_quota.plan_${normalized}`, { defaultValue: '' })
        if (translated) {
            return translated
        }
    }
    if (provider === 'antigravity') {
        const translated =
            t(`antigravity_quota.plan_${normalized}`, { defaultValue: '' }) ||
            t(`antigravity_quota.plan_${normalized.replace(/lite$/, '_lite')}`, { defaultValue: '' })
        if (translated) {
            return translated
        }
    }

    const translated = t(`gemini_cli_quota.tier_${normalized}`, { defaultValue: '' })
    return translated || normalized.charAt(0).toUpperCase() + normalized.slice(1)
}

function comparePlanRank(current: string, next: string): 'upgrade' | 'downgrade' | null {
    const ranks: Record<string, number> = {
        free: 0,
        standard: 1,
        plus: 2,
        prolite: 3,
        business_premium: 3,
        pro: 4,
        promax: 5,
        team: 5,
        max: 6,
        ultra: 7,
    }
    const currentRank = ranks[current]
    const nextRank = ranks[next]
    if (currentRank === undefined || nextRank === undefined || currentRank === nextRank) {
        return null
    }
    return nextRank > currentRank ? 'upgrade' : 'downgrade'
}

function formatCodexResetCreditCount(
    count: CodexResetCreditCountState | undefined,
    t: ReturnType<typeof useTranslation>['t']
): string {
    switch (count?.state) {
        case 'known':
            return String(count.value)
        case 'invalid':
            return t('codex_quota.reset_credits_count_invalid', { defaultValue: 'Invalid value' })
        case 'conflict': {
            const values = count.evidence.map(item => `${item.source}: ${item.value}`).join(', ')
            return t('codex_quota.reset_credits_count_conflict', {
                values,
                defaultValue: 'Conflicting values ({{values}})',
            })
        }
        default:
            return t('codex_quota.reset_credits_count_missing', { defaultValue: 'Not returned' })
    }
}

function formatCodexResetCreditExpiry(
    credit: CodexRateLimitResetCredit,
    language: string,
    t: ReturnType<typeof useTranslation>['t']
): string {
    const formatted = credit.expiresAt ? (formatDateLike(credit.expiresAt, language) ?? '') : ''
    switch (credit.expiryState) {
        case 'valid':
            return formatted
        case 'expired':
            return t('codex_quota.reset_credit_expiry_expired', {
                value: formatted,
                defaultValue: 'Expired on {{value}}',
            })
        case 'invalid':
            return t('codex_quota.reset_credit_expiry_invalid', { defaultValue: 'Invalid expiry time' })
        default:
            return t('codex_quota.reset_credit_expiry_missing', { defaultValue: 'Expiry time not returned' })
    }
}

function codexResetCreditAvailabilityMessage(
    availability: CodexResetCreditAvailability,
    t: ReturnType<typeof useTranslation>['t']
): string | null {
    switch (availability) {
        case 'none':
            return t('auth_files.quota_reset_codex_unavailable_zero')
        case 'missing':
            return t('auth_files.quota_reset_codex_unavailable_missing')
        case 'invalid':
            return t('auth_files.quota_reset_codex_unavailable_invalid')
        case 'conflict':
            return t('auth_files.quota_reset_codex_unavailable_conflict')
        default:
            return null
    }
}

function codexResetCreditDetailsMessage(
    state: CodexResetCreditDetailsState | undefined,
    error: string | undefined,
    t: ReturnType<typeof useTranslation>['t']
): string | null {
    switch (state) {
        case 'error':
            return t('codex_quota.reset_credits_expiry_failed', {
                message: error || t('common.unknown_error'),
                defaultValue: 'Failed to load manual reset expiry: {{message}}',
            })
        case 'invalid':
            return t('codex_quota.reset_credits_invalid_payload', {
                defaultValue: 'Invalid manual reset expiry response',
            })
        case 'missing':
            return t('codex_quota.reset_credits_details_missing', {
                defaultValue: 'Manual reset details were not returned',
            })
        case 'empty':
            return t('codex_quota.reset_credits_details_empty', {
                defaultValue: 'No manual reset details are currently available',
            })
        default:
            return null
    }
}

function buildClaudeResetGrantFields(
    status: ClaudeResetGrants | undefined,
    language: string,
    t: ReturnType<typeof useTranslation>['t'],
    now: number = Date.now()
): CredentialField[] {
    const countLabel = t('claude_quota.reset_grants_remaining')
    if (!status || status.state !== 'present') {
        return [
            {
                id: 'claude-reset-grants',
                label: countLabel,
                value: t(
                    status?.state === 'invalid'
                        ? 'codex_quota.reset_credits_count_invalid'
                        : 'codex_quota.reset_credits_count_missing'
                ),
            },
        ]
    }
    const fields: CredentialField[] = [
        {
            id: 'claude-reset-grants',
            label: countLabel,
            value: String(status.grants.reduce((sum, grant) => sum + grant.resetsLeft, 0)),
        },
    ]
    if (!status.eligible) {
        fields.push({
            id: 'claude-reset-eligibility',
            label: t('common.status'),
            value: t('claude_quota.reset_grants_ineligible'),
        })
    }
    const grants = [...status.grants].sort(
        (left, right) =>
            (left.endsAt ? Date.parse(left.endsAt) : Infinity) - (right.endsAt ? Date.parse(right.endsAt) : Infinity)
    )
    for (const [index, grant] of grants.entries()) {
        const endsAt = formatDateLike(grant.endsAt, language)
        const endsAtMs = grant.endsAt ? Date.parse(grant.endsAt) : null
        const expiry =
            endsAtMs !== null && endsAtMs <= now
                ? t('codex_quota.reset_credit_expiry_expired', { value: endsAt })
                : (endsAt ?? t('codex_quota.reset_credit_expiry_missing'))
        const startsAt = formatDateLike(grant.startsAt, language)
        const state = grant.paused
            ? t('claude_quota.reset_grant_paused')
            : !grant.usableNow
              ? t('claude_quota.reset_grant_unavailable')
              : null
        fields.push({
            id: `claude-reset-grant-${grant.id}`,
            label: grant.label || t('claude_quota.reset_grant_number', { index: index + 1 }),
            expiresAtMs: endsAtMs,
            value: [
                t('claude_quota.reset_grant_count', { left: grant.resetsLeft, total: grant.resetsTotal }),
                startsAt ? t('claude_quota.reset_grant_starts', { value: startsAt }) : null,
                expiry,
                state,
            ]
                .filter(Boolean)
                .join(' · '),
            wrap: true,
        })
    }
    for (const [id, instant, label] of [
        ['weekly', status.weeklyResetsAt, 'claude_quota.reset_grant_weekly'],
        ['cooldown', status.cooldownUntil, 'claude_quota.reset_grant_cooldown'],
    ] as const) {
        const value = formatDateLike(instant, language)
        if (value) {
            fields.push({ id: `claude-reset-${id}`, label: t(label), value, wrap: true })
        }
    }
    return fields
}

export function VendorSection({
    vendor,
    data,
    aliases = {},
    onAliasChange,
    disableControls,
    onRefresh,
    onAuthFileMutation,
    onAuthFileEdit,
    searchQuery = '',
    statusFilter = 'all',
    initialListPreferences,
    typeFilter = 'all',
    selectedItems,
    onToggleSelect,
    onSelectVendorFiles,
    onVisibleAuthFilesChange,
    quotaStatusMap = {},
    quota,
    authIndexUsageStats = {},
    authIndexTimeSeries = {},
    authIndexUsageWindow,
    authIndexUsageLoadFailed = false,
    usageStatisticsEnabled = true,
    accountHealthByAuthIndex = {},
    accountHealthLoadFailed = false,
    scheduler,
}: VendorSectionProps) {
    const { t } = useTranslation()
    const navigate = useNavigate()
    const location = useLocation()
    const [expanded, setExpanded] = useState(data.apiKeys.length > 0 || data.authFiles.length > 0)
    const [userToggled, setUserToggled] = useState(false)
    const allowSessionProxy = useAuthStore(state => state.serverFeatures.oauth_session_proxy === true)
    const authGeneration = useAuthStore(() => apiClient.getAuthGeneration())
    const [activeFlow, setActiveFlow] = useState<ActiveFlow>(null)
    const loginFocus = useRef<AuthFileItem | null>(null)
    const fileInputRef = useRef<HTMLInputElement>(null)
    const [modelsFileKey, setModelsFileKey] = useState<string | null>(null)

    type SortField = 'default' | 'name' | 'type' | 'status' | 'requests' | 'priority'
    type SortDir = 'asc' | 'desc'
    const [sortField, setSortField] = useLocalStorage<SortField>(
        `cpa-credentials-${vendor.id}-sort`,
        initialListPreferences?.sortMode === 'priority'
            ? 'priority'
            : initialListPreferences?.sortMode === 'default'
              ? 'default'
              : 'name'
    )
    const [sortDir, setSortDir] = useLocalStorage<SortDir>(`cpa-credentials-${vendor.id}-direction`, 'asc')
    const [resourceQuery, setResourceQuery] = useLocalStorage<string>(
        `cpa-credentials-${vendor.id}-resource-filter`,
        ''
    )
    const [resourceSort, setResourceSort] = useLocalStorage<string>(
        `cpa-credentials-${vendor.id}-resource-sort`,
        'priority'
    )
    const [resourceDirection, setResourceDirection] = useLocalStorage<SortDir>(
        `cpa-credentials-${vendor.id}-resource-direction`,
        'asc'
    )
    const [storedModels, setSelectedModels] = useLocalStorage<unknown>(
        `cpa-credentials-${vendor.id}-resource-models`,
        []
    )
    const selectedModels = useMemo(() => {
        if (!Array.isArray(storedModels)) {
            console.warn('Invalid credential model filter preferences')
            return []
        }
        return [
            ...new Set(
                storedModels
                    .filter((model): model is string => typeof model === 'string')
                    .map(model => model.trim())
                    .filter(Boolean)
            ),
        ]
    }, [storedModels])
    const modelFilterOptions = useMemo(
        () =>
            [...new Set(data.apiKeys.flatMap(config => modelSearchTokens(config.models)))]
                .sort()
                .map(model => ({ value: model, label: model })),
        [data.apiKeys]
    )

    const {
        deleteApiKey,
        toggleApiKey,
        toggleAuthFile,
        deleteAuthFile,
        downloadAuthFile,
        uploadAuthFile,
        uploadInFlight,
    } = useVendorActions(vendor.id, onRefresh, onAuthFileMutation)

    const VendorIcon = vendor.icon
    const manualKeyItems = useMemo(() => buildManualKeyCardItems(vendor.id, data.apiKeys), [data.apiKeys, vendor.id])
    const aliasFor = useCallback(
        (item: ManualKeyCardItem) => (item.aliasRef ? aliases[item.aliasRef] : undefined),
        [aliases]
    )
    const apiKeyCount = manualKeyItems.length
    const showResourceControls =
        typeFilter !== 'auth-file' && (apiKeyCount > 0 || selectedModels.length > 0 || resourceQuery.length > 0)
    const authFileCount = data.authFiles.length
    const totalCount = apiKeyCount + authFileCount

    // Search filtering
    const rawQuery = searchQuery.trim()
    const query = rawQuery.toLowerCase()
    const wildcardQuery = useMemo(() => wildcardToRegExp(rawQuery), [rawQuery])
    const filteredApiKeys = useMemo(() => {
        if (typeFilter === 'auth-file') {
            return []
        }
        return manualKeyItems
            .filter(item => {
                const runtimeStatus = item.authIndex ? accountHealthByAuthIndex[item.authIndex] : undefined
                if (!apiKeyMatchesStatus(item, statusFilter, runtimeStatus)) {
                    return false
                }
                if (
                    selectedModels.length &&
                    !selectedModels.some(model => modelSearchTokens(item.config.models).includes(model))
                ) {
                    return false
                }
                if (!query && !resourceQuery.trim()) {
                    return true
                }

                const config = item.config
                const entry =
                    vendor.id === 'openai' && item.entryIndex !== undefined
                        ? (config as OpenAIProviderConfig).apiKeyEntries[item.entryIndex]
                        : undefined
                const searchable = joinSearchTokens([
                    vendor.label,
                    vendor.id,
                    'name' in config ? config.name : undefined,
                    config.baseUrl,
                    config.prefix,
                    entry?.proxyUrl,
                    item.entryIndex !== undefined ? item.entryIndex + 1 : undefined,
                    aliasFor(item),
                    ...apiKeySearchTokens(item.apiKey),
                    ...modelSearchTokens(config.models),
                    runtimeStatus?.status,
                    runtimeStatus?.reason,
                ])
                return (
                    matchesSearchQuery(searchable, query, wildcardQuery) &&
                    searchable.toLowerCase().includes(resourceQuery.trim().toLowerCase())
                )
            })
            .sort((left, right) => {
                const direction = resourceDirection === 'asc' ? 1 : -1
                const leftName = aliasFor(left) || (left.config as OpenAIProviderConfig).name || maskApiKey(left.apiKey)
                const rightName =
                    aliasFor(right) || (right.config as OpenAIProviderConfig).name || maskApiKey(right.apiKey)
                const order =
                    resourceSort === 'priority'
                        ? (left.config.priority ?? Number.MAX_SAFE_INTEGER) -
                          (right.config.priority ?? Number.MAX_SAFE_INTEGER)
                        : resourceSort === 'recent-success'
                          ? (authIndexUsageStats[left.authIndex ?? '']?.success ?? 0) -
                            (authIndexUsageStats[right.authIndex ?? '']?.success ?? 0)
                          : leftName.localeCompare(rightName)
                return (
                    direction * order ||
                    leftName.localeCompare(rightName) ||
                    left.configIndex - right.configIndex ||
                    (left.entryIndex ?? 0) - (right.entryIndex ?? 0)
                )
            })
    }, [
        accountHealthByAuthIndex,
        authIndexUsageStats,
        selectedModels,
        resourceQuery,
        resourceSort,
        resourceDirection,
        aliasFor,
        manualKeyItems,
        query,
        statusFilter,
        typeFilter,
        vendor.id,
        vendor.label,
        wildcardQuery,
    ])

    const filteredAuthFiles = useMemo(
        () =>
            filterAuthFiles(data.authFiles, {
                searchQuery: rawQuery,
                statusFilter,
                typeFilter,
                quotaStatusMap,
                quota,
                vendorId: vendor.id,
                vendorLabel: vendor.label,
                t,
            }),
        [data.authFiles, rawQuery, statusFilter, typeFilter, quotaStatusMap, quota, t, vendor.id, vendor.label]
    )

    const filteredTotal = filteredApiKeys.length + filteredAuthFiles.length
    const showEmptyState = expanded && (typeFilter !== 'api-key' || apiKeyCount > 0)

    // Sort auth files
    const sortedAuthFiles = useMemo(() => {
        if (sortField === 'default') {
            return filteredAuthFiles
        }
        const files = [...filteredAuthFiles]
        const dir = sortDir === 'asc' ? 1 : -1
        if (sortField === 'name') {
            const names = new Map(files.map(file => [file, deriveAuthFileIdentity(file).primary]))
            return files.sort((a, b) => dir * compareAuthFilesBySafeIdentity(a, b, names))
        }
        files.sort((a, b) => {
            switch (sortField) {
                case 'type':
                    return dir * (a.type ?? '').localeCompare(b.type ?? '')
                case 'status': {
                    const sa = a.disabled ? 1 : 0
                    const sb = b.disabled ? 1 : 0
                    return dir * (sa - sb)
                }
                case 'requests': {
                    const ra = Number(a.success ?? 0) + Number(a.failed ?? 0)
                    const rb = Number(b.success ?? 0) + Number(b.failed ?? 0)
                    return dir * (ra - rb)
                }
                case 'priority':
                    return dir * (Number(a.priority ?? 0) - Number(b.priority ?? 0))
                default:
                    return 0
            }
        })
        return files
    }, [filteredAuthFiles, sortField, sortDir])

    // Independent pagination for each credential group
    const PAGE_SIZE_OPTIONS = [...new Set([initialListPreferences?.pageSize ?? 24, 24, 48, 96])].sort((a, b) => a - b)
    const [authFilePage, setAuthFilePage] = useState(1)
    const [authFilePageSize, setAuthFilePageSize] = useLocalStorage<number>(
        `cpa-credentials-${vendor.id}-file-page-size`,
        initialListPreferences?.pageSize ?? 24
    )
    const [apiKeyPage, setApiKeyPage] = useState(1)
    const [apiKeyPageSize, setApiKeyPageSize] = useLocalStorage<number>(
        `cpa-credentials-${vendor.id}-key-page-size`,
        initialListPreferences?.pageSize ?? 24
    )

    // Reset pagination when a list filter changes
    const filterSignature = JSON.stringify([
        authGeneration,
        query,
        statusFilter,
        typeFilter,
        quota?.value,
        selectedModels,
        resourceQuery,
        resourceSort,
        resourceDirection,
    ])
    const [previousFilterSignature, setPreviousFilterSignature] = useState(filterSignature)
    if (previousFilterSignature !== filterSignature) {
        setPreviousFilterSignature(filterSignature)
        setAuthFilePage(1)
        setApiKeyPage(1)
    }

    const authFilePageCount = Math.max(1, Math.ceil(sortedAuthFiles.length / authFilePageSize))
    const apiKeyPageCount = Math.max(1, Math.ceil(filteredApiKeys.length / apiKeyPageSize))
    const safeAuthFilePage = Math.min(authFilePage, authFilePageCount)
    const safeApiKeyPage = Math.min(apiKeyPage, apiKeyPageCount)
    const authFileViewport = usePageViewport(
        safeAuthFilePage,
        authFilePageSize,
        authFilePageCount > 1,
        JSON.stringify([filterSignature, sortField, sortDir]),
        expanded
    )
    const apiKeyViewport = usePageViewport(
        safeApiKeyPage,
        apiKeyPageSize,
        apiKeyPageCount > 1,
        filterSignature,
        expanded
    )

    const paginatedAuthFiles = useMemo(() => {
        const start = (safeAuthFilePage - 1) * authFilePageSize
        return sortedAuthFiles.slice(start, start + authFilePageSize)
    }, [sortedAuthFiles, safeAuthFilePage, authFilePageSize])

    const filteredAuthFileKeys = useMemo(() => sortedAuthFiles.map(authFileSelectionKey), [sortedAuthFiles])

    useEffect(() => {
        onVisibleAuthFilesChange?.(vendor.id, filteredAuthFileKeys)
        return () => onVisibleAuthFilesChange?.(vendor.id, [])
    }, [onVisibleAuthFilesChange, vendor.id, filteredAuthFileKeys])

    const vendorAllSelected = useMemo(() => {
        if (!selectedItems || filteredAuthFileKeys.length === 0) {
            return false
        }
        return filteredAuthFileKeys.every(key => selectedItems.has(key))
    }, [selectedItems, filteredAuthFileKeys])

    const handleVendorSelectToggle = useCallback(() => {
        if (!onSelectVendorFiles) {
            return
        }
        onSelectVendorFiles(filteredAuthFileKeys, !vendorAllSelected)
    }, [onSelectVendorFiles, filteredAuthFileKeys, vendorAllSelected])

    const paginatedApiKeys = useMemo(() => {
        const start = (safeApiKeyPage - 1) * apiKeyPageSize
        return filteredApiKeys.slice(start, start + apiKeyPageSize)
    }, [filteredApiKeys, safeApiKeyPage, apiKeyPageSize])

    const showAuthFilePagination = sortedAuthFiles.length > PAGE_SIZE_OPTIONS[0]
    const showApiKeyPagination = filteredApiKeys.length > PAGE_SIZE_OPTIONS[0]

    // Auto-expand vendors with credentials, collapse empty ones (until user manually toggles)
    const [prevTotalCount, setPrevTotalCount] = useState(totalCount)
    if (prevTotalCount !== totalCount) {
        setPrevTotalCount(totalCount)
        if (!userToggled) {
            setExpanded(totalCount > 0)
        }
    }

    const hasAnyAction =
        Boolean(vendor.editRoute) ||
        vendor.oauthProviders.length > 0 ||
        vendor.supportsFileUpload ||
        vendor.supportsJsonImport ||
        vendor.supportsCookieAuth
    const createButtonId = providerEditTriggerId(vendor.id, 'new')

    const toggleFlow = useCallback(
        (flow: ActiveFlow) => {
            if (activeFlow?.type === flow?.type) {
                if (flow?.type === 'oauth' && activeFlow?.type === 'oauth' && flow.provider === activeFlow.provider) {
                    setActiveFlow(null)
                    return
                }
                if (flow?.type !== 'oauth') {
                    setActiveFlow(null)
                    return
                }
            }
            setActiveFlow(flow)
        },
        [activeFlow]
    )

    const handleOAuthSuccess = useCallback(() => {
        void onAuthFileMutation({ kind: 'reload' })
    }, [onAuthFileMutation])

    const handleFlowSuccess = useCallback(async () => {
        setActiveFlow(null)
        await onAuthFileMutation({ kind: 'reload' })
    }, [onAuthFileMutation])

    const handleFlowCancel = useCallback(() => setActiveFlow(null), [])

    // --- Highlight matching text ---

    const highlightMatch = useCallback(
        (text: string): React.ReactNode => {
            if (!query || !text || wildcardQuery) {
                return text
            }
            const idx = text.toLowerCase().indexOf(query)
            if (idx === -1) {
                return text
            }
            return (
                <>
                    {text.slice(0, idx)}
                    <mark>{text.slice(idx, idx + query.length)}</mark>
                    {text.slice(idx + query.length)}
                </>
            )
        },
        [query, wildcardQuery]
    )

    const openProviderEditor = useCallback(
        (route: string, returnFocusId: string) => {
            navigate(route, {
                state: createProviderEditModalState(location, returnFocusId),
            })
        },
        [location, navigate]
    )

    const resolveRuntimeState = useCallback(
        (item: ManualKeyCardItem): CredentialRuntimeState => {
            const authIndex = item.authIndex?.trim()
            const health = authIndex ? accountHealthByAuthIndex[authIndex] : undefined
            const warning = accountHealthLoadFailed
                ? t(health ? 'credentials.inspection_data_stale' : 'credentials.inspection_load_failed', {
                      defaultValue: health ? '巡检数据刷新失败，正在显示上次结果' : '巡检数据加载失败',
                  })
                : undefined

            if (vendor.id === 'openai' && item.disabled) {
                return {
                    status: 'disabled',
                    reason: 'disabled',
                    checkedAt: health?.checked_at,
                    warning,
                }
            }
            if (!authIndex) {
                return {
                    status: 'unknown',
                    reason: 'unknown',
                    message: t('credentials.auth_index_unavailable', {
                        defaultValue: '当前配置未返回可关联的运行身份',
                    }),
                    warning,
                }
            }
            if (!health) {
                return {
                    status: 'unknown',
                    reason: 'pending',
                    message: t('credentials.inspection_result_unavailable', {
                        defaultValue: '暂无该凭证的巡检结果',
                    }),
                    warning,
                }
            }

            const advice = health.advice?.trim()
            return {
                status: health.status,
                reason: health.reason || undefined,
                checkedAt: health.checked_at,
                message: advice ? t(`credentials.inspection_advice_${advice}`, { defaultValue: advice }) : undefined,
                warning,
            }
        },
        [accountHealthByAuthIndex, accountHealthLoadFailed, t, vendor.id]
    )

    const resolveUsageError = useCallback(
        (item: ManualKeyCardItem): string | undefined => {
            const authIndex = item.authIndex?.trim()
            if (!authIndex) {
                return t('credentials.usage_auth_index_unavailable', {
                    defaultValue: '当前配置未返回可关联的请求统计身份',
                })
            }
            if (!usageStatisticsEnabled) {
                return t('credentials.usage_collection_disabled', {
                    defaultValue: '使用统计已停用，近期请求数据可能不完整',
                })
            }
            if (!authIndexUsageLoadFailed) {
                return undefined
            }
            const hasPreviousData = Boolean(authIndexUsageStats[authIndex] || authIndexTimeSeries[authIndex]?.length)
            return t(hasPreviousData ? 'credentials.usage_data_stale' : 'credentials.usage_load_failed', {
                defaultValue: hasPreviousData ? '请求统计刷新失败，正在显示上次结果' : '请求统计加载失败',
            })
        },
        [authIndexTimeSeries, authIndexUsageLoadFailed, authIndexUsageStats, t, usageStatisticsEnabled]
    )

    // --- Render API key card ---

    const manualStatusRequests = useAuthFileStatusStore(state => state.requests)

    const renderApiKeyCard = (item: ManualKeyCardItem) => {
        const authIndex = item.authIndex?.trim()
        const statusChanging = Boolean(
            authIndex &&
            manualStatusRequests.has(authFileStatusRequestKey(apiClient.getAuthGeneration(), '', authIndex))
        )
        const onToggle =
            authIndex && (vendor.id !== 'openai' || item.entryIndex !== undefined)
                ? (enabled: boolean) => void toggleApiKey(authIndex, !enabled)
                : undefined
        const stats = authIndex ? authIndexUsageStats[authIndex] : undefined
        const series = authIndex ? authIndexTimeSeries[authIndex] : undefined
        const statusBar =
            authIndex &&
            authIndexUsageWindow &&
            ((usageStatisticsEnabled && !authIndexUsageLoadFailed) || series !== undefined)
                ? calculateStatusBarDataFromSummaryPoints(
                      series ?? [],
                      authIndexUsageWindow.startMs,
                      authIndexUsageWindow.bucketDurationMs,
                      authIndexUsageWindow.bucketCount
                  )
                : undefined
        const runtimeState = resolveRuntimeState(item)
        const statsError = resolveUsageError(item)
        const cardIdentity = [item.configIndex, item.entryIndex ?? 'root'].join('-')
        const controlLabel = `${vendor.label} ${authIndex || cardIdentity}`
        const editButtonId = providerEditTriggerId(vendor.id, cardIdentity)
        const onEdit = vendor.editRoute
            ? () => openProviderEditor(`${vendor.editRoute}/${item.configIndex}`, editButtonId)
            : undefined
        const { aliasRef } = item
        const alias = aliasFor(item)
        const changeAlias = onAliasChange && aliasRef ? (next: string) => onAliasChange(aliasRef, next) : undefined
        const keyTitle = alias || maskApiKey(item.apiKey)

        if (vendor.id === 'openai') {
            const provider = item.config as OpenAIProviderConfig
            const entry = item.entryIndex !== undefined ? provider.apiKeyEntries[item.entryIndex] : undefined
            const title =
                keyTitle ||
                provider.name ||
                t('credentials.api_key_not_configured', {
                    defaultValue: '未配置 API Key',
                })
            const tags: string[] = [
                `${provider.models?.length ?? 0} ${t('credentials.models')}`,
                `${provider.apiKeyEntries.length} ${t('credentials.api_keys')}`,
                `${Object.keys(provider.headers ?? {}).length} ${t('common.custom_headers_label')}`,
            ]
            if (provider.disabled) {
                tags.push(t('credentials.provider_group_disabled'))
            }
            return (
                <CredentialCard
                    key={`api-${vendor.id}-${cardIdentity}-${authIndex ?? ''}-${aliasRef ?? ''}`}
                    category="api-key"
                    title={title}
                    controlLabel={controlLabel}
                    highlightTitle={highlightMatch(title)}
                    alias={alias}
                    onAliasChange={changeAlias}
                    badge={{ label: 'API', color: 'var(--text-secondary)', bgColor: 'var(--bg-tertiary)' }}
                    fields={[
                        ...(provider.name
                            ? [
                                  {
                                      id: 'provider-name',
                                      label: t('credentials.inspection_provider'),
                                      value: provider.name,
                                  },
                              ]
                            : []),
                        ...(provider.baseUrl
                            ? [{ id: 'base-url', label: t('common.base_url'), value: provider.baseUrl }]
                            : []),
                        ...(provider.prefix
                            ? [{ id: 'prefix', label: t('common.prefix'), value: provider.prefix }]
                            : []),
                        ...(entry?.proxyUrl
                            ? [{ id: 'proxy-url', label: t('common.proxy_url'), value: entry.proxyUrl }]
                            : []),
                        ...(entry?.weight !== undefined
                            ? [{ id: 'weight', label: t('ai_providers.weight_label'), value: String(entry.weight) }]
                            : []),
                        ...(provider.priority !== undefined
                            ? [{ id: 'priority', label: t('common.priority'), value: String(provider.priority) }]
                            : []),
                    ]}
                    tags={tags.length ? tags : undefined}
                    disabled={entry ? Boolean(entry.disabled) : runtimeState.status === 'disabled'}
                    runtimeState={runtimeState}
                    quotaCapability="unsupported"
                    stats={stats}
                    statsError={statsError}
                    statusBar={statusBar}
                    disableControls={disableControls || statusChanging}
                    onToggle={onToggle}
                    editButtonId={editButtonId}
                    onEdit={onEdit}
                    onDelete={() => void deleteApiKey(provider.name, provider.baseUrl, item)}
                />
            )
        }

        const key = item.config as GeminiKeyConfig & ProviderKeyConfig
        const tags: string[] = [
            `${key.models?.length ?? 0} ${t('credentials.models')}`,
            `${Object.keys(key.headers ?? {}).length} ${t('common.custom_headers_label')}`,
        ]
        const cloakMode = key.cloak?.mode?.trim()
        if (vendor.id === 'claude' && cloakMode) {
            tags.push(
                t('credentials.cloak', {
                    mode: ['auto', 'always', 'never'].includes(cloakMode)
                        ? t(`ai_providers.claude_cloak_mode_${cloakMode}`)
                        : cloakMode,
                })
            )
        }
        if (key.websockets) {
            tags.push('WebSocket')
        }
        if (vendor.id === 'xai' && key.disableCooling) {
            tags.push(t('ai_providers.xai_disable_cooling_label'))
        }
        const title =
            keyTitle ||
            t('credentials.api_key_not_configured', {
                defaultValue: '未配置 API Key',
            })

        return (
            <CredentialCard
                key={`api-${vendor.id}-${cardIdentity}-${authIndex ?? ''}-${aliasRef ?? ''}`}
                category="api-key"
                title={title}
                controlLabel={controlLabel}
                highlightTitle={highlightMatch(title)}
                alias={alias}
                onAliasChange={changeAlias}
                badge={{ label: 'API', color: 'var(--text-secondary)', bgColor: 'var(--bg-tertiary)' }}
                fields={[
                    ...(key.priority !== undefined
                        ? [{ id: 'priority', label: t('common.priority'), value: String(key.priority) }]
                        : []),
                    ...(key.weight !== undefined
                        ? [{ id: 'weight', label: t('ai_providers.weight_label'), value: String(key.weight) }]
                        : []),
                    ...(key.prefix ? [{ id: 'prefix', label: t('common.prefix'), value: key.prefix }] : []),
                    ...(key.baseUrl ? [{ id: 'base-url', label: t('common.base_url'), value: key.baseUrl }] : []),
                    ...(key.proxyUrl ? [{ id: 'proxy-url', label: t('common.proxy_url'), value: key.proxyUrl }] : []),
                ]}
                tags={tags.length ? tags : undefined}
                disabled={item.disabled}
                runtimeState={{ ...runtimeState, label: t('credentials.latest_inspection_status') }}
                quotaCapability="unsupported"
                stats={stats}
                statsError={statsError}
                statusBar={statusBar}
                disableControls={disableControls || statusChanging}
                onToggle={onToggle}
                editButtonId={editButtonId}
                onEdit={onEdit}
                onDelete={() => void deleteApiKey(item.apiKey, key.baseUrl, item)}
            />
        )
    }

    return (
        <div className={`${styles.section} ${expanded ? styles.expanded : ''}`}>
            {/* Header */}
            <div
                className={styles.header}
                onClick={() => {
                    setUserToggled(true)
                    setExpanded(prev => !prev)
                }}
            >
                <div className={styles.headerLeft}>
                    <span className={styles.expandIcon}>
                        {expanded ? <IconChevronUp size={12} /> : <IconChevronDown size={12} />}
                    </span>
                    <VendorIcon size={16} />
                    <span className={styles.vendorName}>{vendor.label}</span>
                    {totalCount > 0 && (
                        <span className={styles.countBadge}>
                            {filteredTotal !== totalCount ? `${filteredTotal}/${totalCount}` : totalCount}
                        </span>
                    )}
                </div>

                {hasAnyAction && (
                    <div className={styles.headerActions} onClick={e => e.stopPropagation()}>
                        {onSelectVendorFiles && filteredAuthFileKeys.length > 0 && (
                            <label className={styles.vendorSelectAll} title={t('credentials.batch_select_vendor')}>
                                <input
                                    type="checkbox"
                                    checked={vendorAllSelected}
                                    onChange={handleVendorSelectToggle}
                                />
                                <span>
                                    {vendorAllSelected
                                        ? t('credentials.batch_deselect_all')
                                        : t('credentials.batch_select_all')}
                                </span>
                            </label>
                        )}
                        {vendor.createRoute && (
                            <Button
                                id={createButtonId}
                                variant="secondary"
                                size="xs"
                                onClick={() => openProviderEditor(vendor.createRoute!, createButtonId)}
                                disabled={disableControls}
                            >
                                <IconPlus size={11} />
                                <span>{t('credentials.manual_config')}</span>
                            </Button>
                        )}
                        {vendor.oauthProviders.map(provider => {
                            const open = activeFlow?.type === 'oauth' && activeFlow.provider === provider
                            return (
                                <Button
                                    key={provider}
                                    variant="secondary"
                                    size="xs"
                                    onClick={() => toggleFlow({ type: 'oauth', provider })}
                                    disabled={disableControls}
                                    aria-expanded={open}
                                >
                                    {!open && <IconLogIn size={11} />}
                                    <span>
                                        {open
                                            ? t('common.close')
                                            : t(`auth_login.${provider.replace('-', '_')}_oauth_title`, {
                                                  defaultValue: `OAuth (${provider})`,
                                              })}
                                    </span>
                                </Button>
                            )
                        })}
                        {vendor.supportsFileUpload && (
                            <Button
                                variant="secondary"
                                size="xs"
                                onClick={() => fileInputRef.current?.click()}
                                disabled={disableControls || uploadInFlight}
                            >
                                <IconUpload size={11} />
                                <span>{t('credentials.upload_file')}</span>
                            </Button>
                        )}
                        {vendor.supportsJsonImport && (
                            <Button
                                variant="secondary"
                                size="xs"
                                onClick={() => toggleFlow({ type: 'json-import' })}
                                disabled={disableControls}
                            >
                                <IconUpload size={11} />
                                <span>{t('credentials.import_json')}</span>
                            </Button>
                        )}
                        {vendor.supportsCookieAuth && (
                            <Button
                                variant="secondary"
                                size="xs"
                                onClick={() => toggleFlow({ type: 'cookie' })}
                                disabled={disableControls}
                            >
                                <IconKey size={11} />
                                <span>{t('credentials.cookie_auth')}</span>
                            </Button>
                        )}
                    </div>
                )}
            </div>

            {/* Flow area */}
            {activeFlow?.type === 'oauth' && (
                <div className={styles.flowArea}>
                    <OAuthLoginAction
                        key={activeFlow.provider}
                        provider={activeFlow.provider}
                        allowSessionProxy={allowSessionProxy && activeFlow.provider !== 'copilot'}
                        disableControls={disableControls}
                        onSuccess={handleOAuthSuccess}
                        onLocate={receipt => {
                            const file = findOAuthCredential(data.authFiles, receipt)
                            if (!file || authGeneration !== apiClient.getAuthGeneration()) {
                                return 'changed'
                            }
                            const index = sortedAuthFiles.indexOf(file)
                            if (index < 0) {
                                return 'hidden'
                            }
                            loginFocus.current = file
                            setExpanded(true)
                            setAuthFilePage(Math.floor(index / authFilePageSize) + 1)
                            setActiveFlow(null)
                            return 'located'
                        }}
                        onCancel={handleFlowCancel}
                    />
                </div>
            )}

            {activeFlow?.type === 'cookie' && (
                <CookieAuthFlow
                    key={apiClient.getAuthGeneration()}
                    disableControls={disableControls}
                    onSuccess={handleFlowSuccess}
                    onCancel={handleFlowCancel}
                />
            )}

            {activeFlow?.type === 'json-import' && (
                <VertexImportFlow
                    disableControls={disableControls}
                    onSuccess={handleFlowSuccess}
                    onCancel={handleFlowCancel}
                />
            )}

            {/* Hidden file input */}
            {vendor.supportsFileUpload && (
                <input
                    ref={fileInputRef}
                    type="file"
                    hidden
                    onChange={e => {
                        const file = e.target.files?.[0]
                        if (file) {
                            void uploadAuthFile(file)
                        }
                        e.target.value = ''
                    }}
                />
            )}

            {/* Empty state */}
            {showEmptyState && totalCount === 0 && (
                <div className={styles.emptyBody}>{t('credentials.no_credentials')}</div>
            )}

            {/* No search results */}
            {showEmptyState &&
                totalCount > 0 &&
                filteredTotal === 0 &&
                (query || statusFilter !== 'all' || typeFilter !== 'all') && (
                    <div className={styles.emptyBody}>
                        {query
                            ? t('credentials.no_search_results', { query: searchQuery })
                            : t('credentials.no_filter_results')}
                    </div>
                )}

            <AuthFileModelsModal
                file={data.authFiles.find(file => authFileSelectionKey(file) === modelsFileKey) ?? null}
                onClose={() => setModelsFileKey(null)}
            />
            {/* Credential cards */}
            {expanded && (filteredTotal > 0 || showResourceControls) && (
                <div className={styles.body}>
                    {showResourceControls && (
                        <div className={styles.resourceToolbar}>
                            <Input
                                value={resourceQuery}
                                onChange={event => setResourceQuery(event.target.value)}
                                placeholder={t('common.search')}
                                aria-label={`${vendor.label} ${t('common.search')}`}
                                disabled={disableControls}
                            />
                            <MultiSelect
                                options={modelFilterOptions}
                                values={selectedModels}
                                onChange={setSelectedModels}
                                placeholder={t('credentials.filter_models')}
                                disabled={disableControls}
                            />
                            <Select
                                value={resourceSort}
                                onChange={setResourceSort}
                                options={['name', 'priority', 'recent-success'].map(value => ({
                                    value,
                                    label: t(`ai_providers.sort_by_${value.replace('-', '_')}`),
                                }))}
                                disabled={disableControls}
                                ariaLabel={t('auth_files.sort_label')}
                            />
                            <Button
                                variant="secondary"
                                size="sm"
                                disabled={disableControls}
                                onClick={() => setResourceDirection(value => (value === 'asc' ? 'desc' : 'asc'))}
                                aria-label={t('credentials.sort_direction')}
                            >
                                {resourceDirection === 'asc' ? '↑' : '↓'}
                            </Button>
                        </div>
                    )}
                    {showResourceControls && resourceSort === 'recent-success' && (
                        <div className="hint" role="status">
                            {authIndexUsageWindow
                                ? t('credentials.recent_success_window', {
                                      from: formatDateTime(new Date(authIndexUsageWindow.startMs)),
                                  })
                                : t('credentials.recent_success_window_unavailable')}
                        </div>
                    )}
                    {filteredApiKeys.length > 0 && (
                        <div className={styles.group}>
                            <div className={styles.groupTitle}>
                                {t('credentials.api_keys')}
                                <span className={styles.groupCount}>{filteredApiKeys.length}</span>
                            </div>
                            <div className={styles.grid} {...apiKeyViewport.viewportProps}>
                                {paginatedApiKeys.map(renderApiKeyCard)}
                            </div>
                            {showApiKeyPagination && (
                                <Pagination
                                    total={filteredApiKeys.length}
                                    page={safeApiKeyPage}
                                    pageSize={apiKeyPageSize}
                                    pageSizeOptions={PAGE_SIZE_OPTIONS}
                                    onPageChange={page => {
                                        apiKeyViewport.rememberPage()
                                        setApiKeyPage(page)
                                    }}
                                    onPageSizeChange={size => {
                                        setApiKeyPageSize(size)
                                        setApiKeyPage(1)
                                    }}
                                />
                            )}
                        </div>
                    )}

                    {filteredAuthFiles.length > 0 && (
                        <div className={styles.group}>
                            <div className={styles.groupTitle}>
                                {t('credentials.auth_files')}
                                <span className={styles.groupCount}>{filteredAuthFiles.length}</span>
                                <div className={styles.sortControls}>
                                    {(['default', 'name', 'type', 'status', 'requests', 'priority'] as SortField[]).map(
                                        field => (
                                            <button
                                                key={field}
                                                type="button"
                                                className={`${styles.sortButton} ${
                                                    sortField === field ? styles.sortActive : ''
                                                }`}
                                                onClick={() => {
                                                    if (sortField === field) {
                                                        setSortDir(d => (d === 'asc' ? 'desc' : 'asc'))
                                                    } else {
                                                        setSortField(field)
                                                        setSortDir(field === 'requests' ? 'desc' : 'asc')
                                                    }
                                                    setAuthFilePage(1)
                                                }}
                                            >
                                                {t(`credentials.sort_${field}`, { defaultValue: field })}
                                                {sortField === field && (sortDir === 'asc' ? ' \u2191' : ' \u2193')}
                                            </button>
                                        )
                                    )}
                                </div>
                            </div>
                            <div className={styles.grid} {...authFileViewport.viewportProps}>
                                {paginatedAuthFiles.map((file, index) => (
                                    <div
                                        key={`af-${file.name}-${String(file.authIndex ?? index)}`}
                                        tabIndex={-1}
                                        ref={node => {
                                            if (node && loginFocus.current === file) {
                                                loginFocus.current = null
                                                queueMicrotask(() => {
                                                    if (
                                                        node.isConnected &&
                                                        authGeneration === apiClient.getAuthGeneration()
                                                    ) {
                                                        node.focus({ preventScroll: true })
                                                        node.scrollIntoView({ block: 'center' })
                                                    }
                                                })
                                            }
                                        }}
                                    >
                                        <AuthFileCardWithQuota
                                            file={file}
                                            persistedStatusBar={
                                                authIndexUsageWindow &&
                                                ((usageStatisticsEnabled && !authIndexUsageLoadFailed) ||
                                                    authIndexTimeSeries[
                                                        String(file.authIndex ?? file['auth_index'] ?? '').trim()
                                                    ] !== undefined)
                                                    ? calculateStatusBarDataFromSummaryPoints(
                                                          authIndexTimeSeries[
                                                              String(file.authIndex ?? file['auth_index'] ?? '').trim()
                                                          ] ?? [],
                                                          authIndexUsageWindow.startMs,
                                                          authIndexUsageWindow.bucketDurationMs,
                                                          authIndexUsageWindow.bucketCount
                                                      )
                                                    : undefined
                                            }
                                            position={(safeAuthFilePage - 1) * authFilePageSize + index + 1}
                                            scheduler={scheduler}
                                            disableControls={disableControls}
                                            onToggle={toggleAuthFile}
                                            onRefresh={onRefresh}
                                            selected={selectedItems?.has(authFileSelectionKey(file))}
                                            onSelect={
                                                onToggleSelect
                                                    ? () => onToggleSelect(authFileSelectionKey(file))
                                                    : undefined
                                            }
                                            onEdit={onAuthFileEdit}
                                            onDelete={deleteAuthFile}
                                            onDownload={downloadAuthFile}
                                            onModels={() => setModelsFileKey(authFileSelectionKey(file))}
                                        />
                                    </div>
                                ))}
                            </div>
                            {showAuthFilePagination && (
                                <Pagination
                                    total={filteredAuthFiles.length}
                                    page={safeAuthFilePage}
                                    pageSize={authFilePageSize}
                                    pageSizeOptions={PAGE_SIZE_OPTIONS}
                                    onPageChange={page => {
                                        authFileViewport.rememberPage()
                                        setAuthFilePage(page)
                                    }}
                                    onPageSizeChange={size => {
                                        setAuthFilePageSize(size)
                                        setAuthFilePage(1)
                                    }}
                                />
                            )}
                        </div>
                    )}
                </div>
            )}
        </div>
    )
}

// --- Wrapper component to inject quota data per auth file (hooks require component boundary) ---

interface AuthFileCardWithQuotaProps {
    persistedStatusBar?: ReturnType<typeof calculateStatusBarDataFromSummaryPoints>
    file: AuthFileItem
    position: number
    scheduler: QuotaSchedulerLike
    disableControls: boolean
    onToggle: (file: AuthFileItem, disabled: boolean) => Promise<void>
    onRefresh: () => Promise<void>
    onEdit: (file: AuthFileItem) => void | Promise<void>
    onDelete: (name: string) => void
    onDownload: (name: string) => Promise<void>
    onModels?: () => void
    selected?: boolean
    onSelect?: () => void
}

export function AuthFileCardWithQuota({
    file,
    persistedStatusBar,
    position,
    scheduler,
    disableControls,
    onToggle,
    onRefresh,
    onEdit,
    onDelete,
    onDownload,
    onModels,
    selected,
    onSelect,
}: AuthFileCardWithQuotaProps) {
    const { t, i18n } = useTranslation()
    const timezoneLabel = useTimezoneStore(state => state.timezone) || Intl.DateTimeFormat().resolvedOptions().timeZone
    const resetCreditExpiryLabel = `${t('codex_quota.reset_credits_expiry_label', {
        defaultValue: 'Manual reset expiry',
    })} (${timezoneLabel})`
    const showNotification = useNotificationStore(s => s.showNotification)
    const showConfirmation = useNotificationStore(s => s.showConfirmation)
    const [quotaResetGeneration, setQuotaResetGeneration] = useState<number | null>(null)
    const codexResetController = useRef<AbortController | null>(null)
    const [codexResetProbe, setCodexResetProbe] = useState<{
        identity: string
        probe: CodexResetCreditProbe
    } | null>(null)
    const [codexCleanupIdentity, setCodexCleanupIdentity] = useState<string | null>(null)
    const resetControlsDisabledRef = useRef(false)
    const tokenRefreshRequest = useAuthFileRefreshStore(state => state.request)
    const [pluginQuota, setPluginQuota] = useState<PluginQuotaResult | null>(null)
    const pluginQuotaController = useRef<AbortController | null>(null)
    const quotaProvider = authFileQuotaProvider(file)
    const authIndex = String(file.authIndex ?? file['auth_index'] ?? '').trim()
    const quotaKey = authFileQuotaKey(file)
    const quotaMetadata = useQuotaStore(state => state.quotaMetadata[quotaKey])
    const cachedPluginQuota = useQuotaStore(state => state.pluginQuota[quotaKey]?.[authIndex])
    const pluginQuotaGeneration = useQuotaStore(state =>
        JSON.stringify([
            state.cacheGeneration,
            state.subjectVersions[quotaKey]?.localGeneration ?? 0,
            state.subjectVersions[quotaKey]?.backendGeneration ?? 0,
        ])
    )
    const isPluginQuota = isPluginQuotaFile(file)
    const authGeneration = apiClient.getAuthGeneration()
    const serverFeatures = useAuthStore(state => state.serverFeatures)
    const [oauthAction, setOAuthAction] = useState<{
        mode: 'relogin' | 'siwc'
        generation: number
        identity: string
    }>()
    const rawProvider = normalizeAuthFileProvider(file.type ?? file.provider)
    const reloginProvider =
        file.oauthProvider ||
        (rawProvider === 'anthropic' ? 'claude' : rawProvider === 'gemini' ? 'gemini-cli' : rawProvider)
    const requiresSignIn = fileNeedsRecoverySignIn(file)
    const fileTarget = Boolean(
        authIndex &&
        !isRuntimeOnlyAuthFile(file) &&
        /\.json$/i.test(file.name) &&
        !/[/\\]/.test(file.name) &&
        !['api_key', 'api-key', 'apikey'].includes(String(file.account_type ?? ''))
    )
    const runtimeStatus = file.status?.trim().toLowerCase()
    const accountDisabled = file.disabled === true || runtimeStatus === 'disabled'
    const ultraUnavailable =
        normalizeAuthFileProvider(quotaProvider) === 'google-ultra' &&
        (!scheduler.googleUltraAvailable || accountDisabled)
    const canRelogin =
        fileTarget &&
        !ultraUnavailable &&
        serverFeatures.oauth_targeted_relogin === true &&
        Array.isArray(serverFeatures.oauth_targeted_relogin_providers) &&
        serverFeatures.oauth_targeted_relogin_providers.includes(reloginProvider)
    const canBindSiwc = fileTarget && rawProvider === 'codex' && serverFeatures.codex_siwc === true
    const oauthMode =
        oauthAction?.generation === authGeneration &&
        oauthAction.identity === quotaKey &&
        (oauthAction.mode === 'siwc' ? canBindSiwc : canRelogin)
            ? oauthAction.mode
            : undefined
    const statusChanging = useAuthFileStatusStore(state =>
        state.requests.has(authFileStatusRequestKey(authGeneration, file.name, authIndex))
    )
    const tokenRefreshBusy = tokenRefreshRequest?.generation === authGeneration
    const quotaResetting = quotaResetGeneration === authGeneration
    const pluginQuotaIdentity = buildPluginQuotaIdentity(file, authGeneration, pluginQuotaGeneration)
    const pluginQuotaIdentityRef = useRef(pluginQuotaIdentity)
    pluginQuotaIdentityRef.current = pluginQuotaIdentity
    const currentPluginQuota = useMemo(() => {
        const result =
            pluginQuota?.identity === pluginQuotaIdentity
                ? pluginQuota
                : cachedPluginQuota?.identity === pluginQuotaIdentity
                  ? cachedPluginQuota
                  : null
        return result
            ? {
                  ...result,
                  data: result.payload === undefined ? undefined : parsePluginQuota(result.payload, i18n.language),
              }
            : null
    }, [cachedPluginQuota, i18n.language, pluginQuota, pluginQuotaIdentity])
    useEffect(() => () => pluginQuotaController.current?.abort(), [pluginQuotaIdentity])
    useEffect(
        () => () => codexResetController.current?.abort(),
        [pluginQuotaIdentity, disableControls, accountDisabled, tokenRefreshBusy, statusChanging]
    )
    resetControlsDisabledRef.current = disableControls || accountDisabled || tokenRefreshBusy || statusChanging
    const {
        items: quotaItems,
        lastError: quotaError,
        antigravityVerification,
        loading: quotaLoading,
        freshness: quotaFreshness,
        observedAt: quotaObservedAt,
        successfulEmpty: quotaSuccessfulEmpty,
        planType: quotaPlanType,
        prepaidBalance: quotaPrepaidBalance,
        metaSubscriptionActive,
        premium: quotaPremium,
        subscriptionActiveUntil: quotaSubscriptionActiveUntil,
        subscriptionError: quotaSubscriptionError,
        creditBalance: quotaCreditBalance,
        creditsUnlimited: quotaCreditsUnlimited,
        claudeResetGrants: quotaClaudeResetGrants,
        manualResetCount: cachedQuotaManualResetCount,
        resetCreditExpiries: cachedQuotaResetCreditExpiries,
        resetCreditDetailsState: cachedQuotaResetCreditDetailsState,
        resetCreditExpiriesError: cachedQuotaResetCreditExpiriesError,
    } = useCredentialQuota(quotaProvider, file.name, authIndex)
    const recentStatusBar = useMemo(
        () => calculateStatusBarDataFromRecentRequests(file.recentRequests ?? []),
        [file.recentRequests]
    )
    const success = Number(file.success ?? 0)
    const failure = Number(file.failed ?? 0)
    const stats = success > 0 || failure > 0 ? { success, failure } : undefined
    const statusBar = persistedStatusBar ?? recentStatusBar

    const lastRefreshTime = scheduler.getLastRefreshTime(quotaKey)
    const nextRefreshTime = scheduler.getNextRefreshTime(quotaKey)
    const isRefreshing = scheduler.isRefreshing(quotaKey)
    const schedulerStatus = scheduler.getStatus(quotaKey)
    const providerLabel = authFileProviderLabel(file)
    const controlLabel = `${providerLabel || t('credentials.auth_files')} ${authIndex || `#${position}`}`
    const isCodexProvider = quotaProvider.toLowerCase().includes('codex')
    const isMetaProvider = ['meta', 'muse'].includes(quotaProvider.toLowerCase())
    const kimiQuotaUnavailable =
        ['kimi-ai', 'kimi.ai'].includes(normalizeAuthFileProvider(quotaProvider)) && !quotaItems?.length
    const isDevinProvider = ['devin', 'cognition'].includes(quotaProvider.toLowerCase())
    const providerError = parseProviderError(file.runtimeError ?? file.statusMessage)
    const runtimeObservedAt = providerError?.observedAt ?? dateLikeToISOString(file.updatedAt)
    const runtimeObservedAtMs = parseDateLike(runtimeObservedAt)?.getTime()
    const quotaObservedAtMs = parseDateLike(quotaObservedAt)?.getTime()
    const currentCodexResetProbe =
        codexResetProbe?.identity === pluginQuotaIdentity &&
        Date.parse(codexResetProbe.probe.checkedAt) >= (quotaObservedAtMs ?? -Infinity)
            ? codexResetProbe.probe
            : null
    const quotaManualResetCount = currentCodexResetProbe?.availableCount ?? cachedQuotaManualResetCount
    const quotaResetCreditExpiries = currentCodexResetProbe?.credits ?? cachedQuotaResetCreditExpiries
    const quotaResetCreditDetailsState = currentCodexResetProbe?.detailsState ?? cachedQuotaResetCreditDetailsState
    const quotaResetCreditExpiriesError = currentCodexResetProbe ? undefined : cachedQuotaResetCreditExpiriesError
    const quotaPredatesRuntimeError =
        isModelScopedProviderError(providerError) &&
        runtimeObservedAtMs !== undefined &&
        quotaObservedAtMs !== undefined &&
        quotaObservedAtMs < runtimeObservedAtMs
    const effectiveQuotaFreshness = quotaPredatesRuntimeError
        ? quotaItems?.length || quotaSuccessfulEmpty
            ? 'stale'
            : 'outdated'
        : quotaFreshness
    const quotaObservationWarning = quotaPredatesRuntimeError
        ? t('credentials.quota_older_than_runtime_error', {
              defaultValue: 'This quota snapshot predates the latest model error',
          })
        : undefined
    const runtimeState: CredentialRuntimeState = {
        status: accountDisabled
            ? 'disabled'
            : file.unavailable || runtimeStatus === 'error' || runtimeStatus === 'unavailable'
              ? 'unavailable'
              : runtimeStatus === 'active'
                ? 'normal'
                : 'unknown',
        reason:
            !accountDisabled &&
            !providerError &&
            (file.unavailable || runtimeStatus === 'error' || runtimeStatus === 'unavailable')
                ? 'provider_error'
                : undefined,
        checkedAt: file.cooldownSnapshot?.observedAt ?? dateLikeToISOString(file.updatedAt),
        nextRetryAfter: providerError?.nextRetryAfter ?? dateLikeToISOString(file.nextRetryAfter),
        warning: requiresSignIn
            ? t(
                  file.renewalState === 'expired_sign_in_required'
                      ? 'auth_login.expired_sign_in_required'
                      : 'auth_login.sign_in_required'
              )
            : undefined,
        message: providerError?.message ?? (file.statusMessage?.trim() || undefined),
        providerError: providerError ?? undefined,
    }

    const handleQuotaRefresh = useCallback(async () => {
        const isCurrent = () => apiClient.getAuthGeneration() === authGeneration
        if (!isCurrent()) {
            return
        }
        try {
            if (quotaProvider === 'copilot') {
                await scheduler.refreshMany([quotaKey])
            } else {
                await scheduler.refreshNow(quotaKey)
            }
            if (isCurrent()) {
                await onRefresh()
            }
        } catch (error) {
            if (isCurrent()) {
                const message = error instanceof Error ? error.message : String(error)
                showNotification(`${t('notification.refresh_failed')}: ${message}`, 'error')
            }
        }
    }, [authGeneration, onRefresh, quotaKey, quotaProvider, scheduler, showNotification, t])

    const handlePluginQuotaRefresh = useCallback(async () => {
        if (
            !isPluginQuota ||
            apiClient.getAuthGeneration() !== authGeneration ||
            pluginQuotaIdentityRef.current !== pluginQuotaIdentity
        ) {
            return
        }
        if (!authIndex) {
            setPluginQuota({
                identity: pluginQuotaIdentity,
                loading: false,
                error: t('plugin_quota.missing_auth_index'),
            })
            return
        }
        const claim = captureQuotaRequestClaim(authGeneration)
        const backendGeneration = useQuotaStore.getState().subjectVersions[quotaKey]?.backendGeneration ?? 0
        pluginQuotaController.current?.abort()
        const controller = new AbortController()
        pluginQuotaController.current = controller
        const isCurrent = () =>
            !controller.signal.aborted &&
            pluginQuotaController.current === controller &&
            pluginQuotaIdentityRef.current === pluginQuotaIdentity &&
            (useQuotaStore.getState().subjectVersions[quotaKey]?.backendGeneration ?? 0) === backendGeneration &&
            areQuotaSubjectsCurrent(claim, apiClient.getAuthGeneration(), [quotaKey])
        const commit = (result: PluginQuotaResult) => {
            if (isCurrent()) {
                useQuotaStore.setState(state => ({
                    pluginQuota: {
                        ...state.pluginQuota,
                        [quotaKey]: { ...state.pluginQuota[quotaKey], [authIndex]: result },
                    },
                }))
                setPluginQuota(null)
            }
        }
        setPluginQuota({
            identity: pluginQuotaIdentity,
            payload: currentPluginQuota?.payload,
            lastRefresh: currentPluginQuota?.lastRefresh,
            loading: true,
        })
        try {
            const payload = await quotaApi.fetchCredential(authIndex, file.quotaProvider, {
                signal: controller.signal,
                pluginId: file.quotaPluginId,
            })
            try {
                parsePluginQuota(payload, i18n.language)
            } catch (error) {
                // noinspection ExceptionCaughtLocallyJS
                throw new Error(t('plugin_quota.invalid_data'), { cause: error })
            }
            commit({ identity: pluginQuotaIdentity, payload, lastRefresh: new Date(), loading: false })
        } catch (error) {
            commit({
                identity: pluginQuotaIdentity,
                payload: currentPluginQuota?.payload,
                lastRefresh: currentPluginQuota?.lastRefresh,
                loading: false,
                error: error instanceof Error ? error.message : t('plugin_quota.fetch_failed'),
            })
        } finally {
            if (pluginQuotaController.current === controller) {
                pluginQuotaController.current = null
            }
        }
    }, [
        authGeneration,
        authIndex,
        currentPluginQuota,
        file.quotaPluginId,
        file.quotaProvider,
        i18n.language,
        isPluginQuota,
        pluginQuotaIdentity,
        quotaKey,
        t,
    ])

    const handleResetQuota = useCallback(
        async (recovering = false) => {
            if (
                !isCodexProvider ||
                isPluginQuota ||
                resetControlsDisabledRef.current ||
                quotaResetting ||
                codexResetController.current
            ) {
                return
            }
            if (!authIndex) {
                showNotification(t('auth_files.quota_reset_manual_missing_auth_index'), 'error')
                return
            }
            const claim = captureQuotaRequestClaim(authGeneration)
            const backendGeneration = useQuotaStore.getState().subjectVersions[quotaKey]?.backendGeneration ?? 0
            const controller = new AbortController()
            codexResetController.current = controller
            const confirmationBeforeCheck = useNotificationStore.getState().confirmation.options
            let confirmAction: (() => Promise<void>) | undefined
            const isCurrent = () =>
                !controller.signal.aborted &&
                codexResetController.current === controller &&
                (confirmAction !== undefined ||
                    useNotificationStore.getState().confirmation.options === confirmationBeforeCheck) &&
                !resetControlsDisabledRef.current &&
                pluginQuotaIdentityRef.current === pluginQuotaIdentity &&
                useAuthFileRefreshStore.getState().request?.generation !== authGeneration &&
                !useAuthFileStatusStore
                    .getState()
                    .requests.has(authFileStatusRequestKey(authGeneration, file.name, authIndex)) &&
                (useQuotaStore.getState().subjectVersions[quotaKey]?.backendGeneration ?? 0) === backendGeneration &&
                areQuotaSubjectsCurrent(claim, apiClient.getAuthGeneration(), [quotaKey])
            let checkedGeneration: number | undefined
            let selectCredit = serverFeatures.codex_quota_reset_credit_selection === true
            let checkedProbe: CodexResetCreditProbe | undefined
            let choices: CodexRateLimitResetCredit[] = []
            let selectedCreditId = ''
            let confirming = false
            let submitted = false
            let unsubscribe: (() => void) | undefined
            const finish = () => {
                unsubscribe?.()
                unsubscribe = undefined
                if (
                    controller.signal.aborted &&
                    confirmAction &&
                    useNotificationStore.getState().confirmation.options?.onConfirm === confirmAction
                ) {
                    useNotificationStore.getState().hideConfirmation()
                }
                if (codexResetController.current === controller) {
                    codexResetController.current = null
                    setQuotaResetGeneration(previous => (previous === authGeneration ? null : previous))
                }
            }
            controller.signal.addEventListener('abort', finish, { once: true })
            const readAvailableCount = async () => {
                if (!isCurrent()) {
                    throw new Error(t('common.connection_changed'))
                }
                const payload = await quotaApi.fetchCredential(authIndex, 'codex', {
                    purpose: 'codex_reset_credit',
                    signal: controller.signal,
                })
                if (!isCurrent()) {
                    throw new Error(t('common.connection_changed'))
                }
                const probe = parseCodexResetCreditProbe(payload, authIndex)
                if (!probe) {
                    throw new Error(t('auth_files.quota_reset_codex_check_invalid'))
                }
                if (
                    (backendGeneration > 0 && probe.generation !== backendGeneration) ||
                    (checkedGeneration !== undefined && probe.generation !== checkedGeneration)
                ) {
                    throw new Error(t('common.connection_changed'))
                }
                checkedGeneration = probe.generation
                checkedProbe = probe
                setCodexResetProbe({ identity: pluginQuotaIdentity, probe })
                const reason = codexResetCreditAvailabilityMessage(probe.availability, t)
                if (reason) {
                    throw new Error(reason)
                }
                return probe.availableCount
            }
            const clearResetCreditSnapshot = () => {
                setCodexResetProbe(null)
                useQuotaStore.setState(state => {
                    const current = state.codexQuota[quotaKey]
                    return current
                        ? {
                              codexQuota: {
                                  ...state.codexQuota,
                                  [quotaKey]: {
                                      ...current,
                                      rateLimitResetCreditsAvailableCount: undefined,
                                      rateLimitResetCreditsApplicableAvailableCount: undefined,
                                      rateLimitResetCredits: undefined,
                                      rateLimitResetCreditDetailsState: 'missing',
                                      rateLimitResetCreditsError: undefined,
                                  },
                              },
                          }
                        : {}
                })
            }
            const name = formatAuthFileDisplayName(file.name)
            const renderMessage = (): React.ReactNode =>
                selectCredit && !recovering ? (
                    <div className={styles.resetCreditSelection}>
                        <p>{t('auth_files.quota_reset_codex_confirm', { name })}</p>
                        <Select
                            ariaLabel={t('auth_files.quota_reset_codex_credit_label')}
                            value={selectedCreditId}
                            disabled={confirming || submitted}
                            options={choices.map(credit => ({
                                value: credit.providerId!,
                                label: t('auth_files.quota_reset_codex_credit_option', {
                                    id: credit.id,
                                    expiry: formatCodexResetCreditExpiry(credit, i18n.language, t),
                                }),
                            }))}
                            onChange={value => {
                                if (
                                    confirming ||
                                    submitted ||
                                    !isCurrent() ||
                                    !choices.some(credit => credit.providerId === value)
                                ) {
                                    return
                                }
                                selectedCreditId = value
                                updateMessage()
                            }}
                        />
                        <span>{t('auth_files.quota_reset_codex_credit_hint')}</span>
                    </div>
                ) : (
                    t(
                        recovering
                            ? 'auth_files.quota_reset_codex_cleanup_confirm'
                            : 'auth_files.quota_reset_codex_confirm',
                        { name }
                    )
                )
            const updateMessage = () => {
                const confirmation = useNotificationStore.getState().confirmation
                if (confirmation.options && confirmation.options.onConfirm === confirmAction) {
                    useNotificationStore.setState({
                        confirmation: {
                            ...confirmation,
                            options: { ...confirmation.options, message: renderMessage() },
                        },
                    })
                }
            }
            setQuotaResetGeneration(authGeneration)
            try {
                if (!recovering) {
                    await readAvailableCount()
                    if (selectCredit) {
                        choices = selectableCodexResetCredits(checkedProbe?.credits ?? [])
                        selectCredit = choices.length > 0
                        selectedCreditId = choices[0]?.providerId ?? ''
                    }
                }
                if (!isCurrent()) {
                    finish()
                    return
                }
                setQuotaResetGeneration(null)
                confirmAction = async () => {
                    if (submitted || confirming) {
                        throw new Error(t('auth_files.quota_reset_codex_already_submitted'))
                    }
                    if (!isCurrent()) {
                        throw new Error(t('common.connection_changed'))
                    }
                    confirming = true
                    if (selectCredit && !recovering) {
                        updateMessage()
                    }
                    setQuotaResetGeneration(authGeneration)
                    try {
                        if (recovering) {
                            submitted = true
                            await authFilesApi.clearLocalCooldown(authIndex)
                        } else {
                            const availability = await runCodexResetCreditAction(readAvailableCount, async () => {
                                if (!isCurrent()) {
                                    throw new Error(t('common.connection_changed'))
                                }
                                if (
                                    selectCredit &&
                                    !selectableCodexResetCredits(checkedProbe?.credits ?? []).some(
                                        credit => credit.providerId === selectedCreditId
                                    )
                                ) {
                                    throw new Error(t('auth_files.quota_reset_codex_selection_changed'))
                                }
                                submitted = true
                                await quotaApi.reset(authIndex, {
                                    signal: controller.signal,
                                    ...(selectCredit && { creditId: selectedCreditId, redeemRequestId: generateId() }),
                                })
                            })
                            const reason = codexResetCreditAvailabilityMessage(availability, t)
                            if (reason) {
                                // noinspection ExceptionCaughtLocallyJS
                                throw new Error(reason)
                            }
                        }
                        if (!isCurrent()) {
                            // noinspection ExceptionCaughtLocallyJS
                            throw new Error(t('common.connection_changed'))
                        }
                        clearResetCreditSnapshot()
                        if (recovering) {
                            setCodexCleanupIdentity(null)
                        }
                    } catch (error) {
                        if (isCurrent()) {
                            const data = (
                                error as {
                                    data?: {
                                        consumed?: unknown
                                        phase?: unknown
                                        auth_index?: unknown
                                    }
                                } | null
                            )?.data
                            const consumed =
                                submitted &&
                                data?.consumed === true &&
                                data.phase === 'local_cleanup' &&
                                data.auth_index === authIndex
                            if (consumed) {
                                setCodexCleanupIdentity(pluginQuotaIdentity)
                                clearResetCreditSnapshot()
                            }
                            const message = error instanceof Error ? error.message : String(error)
                            showNotification(
                                t(
                                    consumed || recovering
                                        ? 'auth_files.quota_reset_codex_cleanup_failed'
                                        : submitted
                                          ? 'auth_files.quota_reset_codex_failed'
                                          : 'auth_files.quota_reset_codex_check_failed',
                                    { name, message }
                                ),
                                'error'
                            )
                            if (useNotificationStore.getState().confirmation.options?.onConfirm === confirmAction) {
                                useNotificationStore.setState(state => ({
                                    confirmation: {
                                        ...state.confirmation,
                                        options: { ...state.confirmation.options!, confirmDisabled: true },
                                    },
                                }))
                            }
                        }
                        finish()
                        throw error
                    } finally {
                        confirming = false
                    }
                    try {
                        showNotification(
                            t(
                                recovering
                                    ? 'auth_files.quota_reset_codex_cleanup_success'
                                    : 'auth_files.quota_reset_codex_success',
                                { name }
                            ),
                            'success'
                        )
                        await scheduler.refreshNow(quotaKey)
                        if (isCurrent()) {
                            await onRefresh()
                        }
                    } catch (error) {
                        if (isCurrent()) {
                            const message = error instanceof Error ? error.message : String(error)
                            showNotification(t('auth_files.quota_reset_codex_refresh_failed', { message }), 'warning')
                        }
                    } finally {
                        finish()
                    }
                    const currentConfirmation = useNotificationStore.getState().confirmation
                    if (currentConfirmation.isOpen && currentConfirmation.options?.onConfirm !== confirmAction) {
                        throw new Error(t('common.connection_changed'))
                    }
                }
                showConfirmation({
                    title: t(
                        recovering ? 'auth_files.quota_reset_codex_cleanup_only' : 'auth_files.quota_reset_codex_title'
                    ),
                    message: renderMessage(),
                    confirmText: t(
                        recovering
                            ? 'auth_files.quota_reset_codex_cleanup_only'
                            : 'auth_files.quota_reset_codex_confirm_button'
                    ),
                    cancelText: t('common.cancel'),
                    onConfirm: confirmAction,
                    onCancel: () => controller.abort(),
                })
                unsubscribe = useNotificationStore.subscribe(state => {
                    if (state.confirmation.options?.onConfirm !== confirmAction) {
                        controller.abort()
                    }
                })
            } catch (error) {
                if (isCurrent()) {
                    const message = error instanceof Error ? error.message : String(error)
                    showNotification(t('auth_files.quota_reset_codex_check_failed', { name, message }), 'error')
                }
                finish()
            }
        },
        [
            authGeneration,
            authIndex,
            file.name,
            isCodexProvider,
            isPluginQuota,
            onRefresh,
            pluginQuotaIdentity,
            quotaKey,
            quotaResetting,
            serverFeatures.codex_quota_reset_credit_selection,
            i18n.language,
            scheduler,
            showConfirmation,
            showNotification,
            t,
        ]
    )

    const handleClearCooldown = useCallback(() => {
        const isCurrent = () => apiClient.getAuthGeneration() === authGeneration
        if (!authIndex || !isCurrent()) {
            return
        }
        const name = formatAuthFileDisplayName(file.name)
        showConfirmation({
            title: t('credentials.cooldown_clear'),
            message: t('credentials.cooldown_clear_confirm', { name }),
            confirmText: t('credentials.cooldown_clear'),
            cancelText: t('common.cancel'),
            onConfirm: async () => {
                if (!isCurrent()) {
                    throw new Error(t('common.connection_changed'))
                }
                try {
                    await authFilesApi.clearLocalCooldown(authIndex)
                    if (!isCurrent()) {
                        // noinspection ExceptionCaughtLocallyJS
                        throw new Error(t('common.connection_changed'))
                    }
                    await onRefresh()
                    if (!isCurrent()) {
                        // noinspection ExceptionCaughtLocallyJS
                        throw new Error(t('common.connection_changed'))
                    }
                    showNotification(t('credentials.cooldown_clear_success', { name }), 'success')
                } catch (error) {
                    if (!isCurrent()) {
                        throw new Error(t('common.connection_changed'), { cause: error })
                    }
                    const message = error instanceof Error ? error.message : String(error)
                    showNotification(t('credentials.cooldown_clear_failed', { name, message }), 'error')
                    throw error
                }
            },
        })
    }, [authGeneration, authIndex, file.name, onRefresh, showConfirmation, showNotification, t])

    const refreshState = {
        lastRefreshTime,
        nextRefreshTime,
        isRefreshing,
        autoRefreshEnabled: scheduler.isAutoRefreshEnabled(),
        statusReadFailed: scheduler.quotaReadFailed,
        status: schedulerStatus,
        onRefresh: () => void handleQuotaRefresh(),
    }
    const pluginRefreshState = {
        lastRefreshTime: currentPluginQuota?.lastRefresh ?? null,
        nextRefreshTime: null,
        isRefreshing: currentPluginQuota?.loading ?? false,
        autoRefreshEnabled: false,
        disabled: file.disabled === true,
        status: currentPluginQuota?.error ? 'error' : currentPluginQuota?.data ? 'success' : 'idle',
        onRefresh: () => void handlePluginQuotaRefresh(),
    }
    const pluginQuotaSummary = currentPluginQuota?.data
        ? [
              ...(currentPluginQuota.data.plan
                  ? [
                        {
                            id: 'plugin-plan',
                            label: t('plugin_quota.plan_label'),
                            value: currentPluginQuota.data.plan,
                        },
                    ]
                  : []),
              ...currentPluginQuota.data.summary,
          ]
        : undefined
    const displayedQuotaPlanType = isPluginQuota ? (currentPluginQuota?.data?.plan ?? null) : quotaPlanType
    const cleanupPending = codexCleanupIdentity === pluginQuotaIdentity
    // noinspection JSUnusedGlobalSymbols
    const quotaResetState = {
        isResetting: quotaResetting,
        // noinspection JSUnusedGlobalSymbols
        onReset: () => void handleResetQuota(cleanupPending),
        label: cleanupPending ? t('auth_files.quota_reset_codex_cleanup_only') : undefined,
        disabled: !authIndex || accountDisabled || tokenRefreshBusy || statusChanging || quotaResetting,
        title: !authIndex
            ? t('auth_files.quota_reset_manual_missing_auth_index')
            : cleanupPending
              ? t('auth_files.quota_reset_codex_cleanup_confirm', {
                    name: formatAuthFileDisplayName(file.name),
                })
              : t('auth_files.quota_reset_codex_hint'),
    }

    const identity = deriveAuthFileIdentity(file)
    const modifiedStr = formatModified(file)
    const fields: CredentialField[] = []
    const planLabelProvider = isMetaProvider
        ? 'meta'
        : providerLabel.toLowerCase().includes('codex')
          ? 'codex'
          : providerLabel.toLowerCase().includes('xai') || providerLabel.toLowerCase().includes('grok')
            ? 'xai'
            : providerLabel.toLowerCase().includes('antigravity')
              ? 'antigravity'
              : quotaProvider.toLowerCase() === 'claude'
                ? 'claude'
                : undefined
    if (identity.secondary) {
        fields.push({
            id: 'file-name',
            label: t('auth_files.file_name', { defaultValue: 'File' }),
            value: identity.secondary,
        })
    }
    if (providerLabel) {
        fields.push({
            id: 'provider',
            label: t('credentials.inspection_provider', { defaultValue: '供应商' }),
            value: providerLabel,
        })
    }
    if (rawProvider === 'codex' && serverFeatures.codex_siwc === true && file.siwcStatus) {
        fields.push({
            id: 'siwc-status',
            label: t('auth_login.siwc_card_title'),
            value: t(`auth_login.siwc_card_${file.siwcStatus}`),
        })
        const expiry = formatDateLike(file.siwcExpiresAt, i18n.language)
        if (expiry) {
            fields.push({ id: 'siwc-expiry', label: t('auth_login.siwc_card_expiry'), value: expiry })
        }
    }
    if (file.weight !== undefined) {
        fields.push({
            id: 'weight',
            label: t('ai_providers.weight_label'),
            value: String(file.weight),
            description: t('ai_providers.weight_hint'),
        })
    }
    if (file.priority !== undefined) {
        fields.push({ id: 'priority', label: t('auth_files.priority_display'), value: String(file.priority) })
    }
    if (file.note) {
        fields.push({ id: 'note', label: t('auth_files.note_display'), value: file.note })
    }
    if (file.size) {
        fields.push({ id: 'size', label: t('common.size'), value: formatSize(file.size) })
    }
    if (modifiedStr !== '-') {
        fields.push({ id: 'modified', label: t('auth_files.file_modified'), value: modifiedStr })
    }
    if (isCodexProvider && !isPluginQuota) {
        const liveSubscriptionLabel = formatDateLike(quotaSubscriptionActiveUntil, i18n.language)
        const recordedSubscriptionLabel = liveSubscriptionLabel
            ? null
            : formatDateLike(resolveCodexSubscriptionActiveUntil(file), i18n.language)
        if (liveSubscriptionLabel || recordedSubscriptionLabel) {
            fields.push({
                id: 'subscription-active-until',
                label: liveSubscriptionLabel
                    ? t('credentials.subscription_active_until')
                    : t('credentials.subscription_recorded_until'),
                value: liveSubscriptionLabel ?? recordedSubscriptionLabel ?? '',
            })
        }
        if (quotaCreditsUnlimited === true || (quotaCreditBalance !== null && quotaCreditBalance !== undefined)) {
            fields.push({
                id: 'codex-credit-balance',
                label: t('codex_quota.credit_balance_label'),
                value: quotaCreditsUnlimited ? t('codex_quota.credit_unlimited') : (quotaCreditBalance ?? ''),
            })
        }
        fields.push({
            id: 'reset-credits-available',
            label: t('codex_quota.reset_credits_label'),
            value: formatCodexResetCreditCount(quotaManualResetCount, t),
        })
        if (
            quotaManualResetCount?.state === 'known' &&
            quotaManualResetCount.value > 0 &&
            effectiveQuotaFreshness !== 'fresh'
        ) {
            fields.push({
                id: 'reset-credits-status',
                label: t('codex_quota.reset_action_label'),
                value: t('codex_quota.reset_credits_refresh_required'),
                wrap: true,
            })
        }
        quotaResetCreditExpiries?.forEach((credit, index) => {
            const creditLabel = t('codex_quota.reset_credit_number', {
                index: index + 1,
                defaultValue: 'Reset {{index}}',
            })
            const creditIdentity = credit.id.trim() || 'credit'
            fields.push({
                id: `reset-credit-expiry-${creditIdentity}-${index}`,
                label: resetCreditExpiryLabel,
                value: `${creditLabel} ${formatCodexResetCreditExpiry(credit, i18n.language, t)}`,
                expiresAtMs:
                    credit.expiryState === 'valid' || credit.expiryState === 'expired'
                        ? (parseDateLike(credit.expiresAt)?.getTime() ?? null)
                        : null,
                wrap: true,
            })
        })
        const resetCreditDetailsMessage = codexResetCreditDetailsMessage(
            quotaResetCreditDetailsState,
            quotaResetCreditExpiriesError,
            t
        )
        if (resetCreditDetailsMessage) {
            fields.push({
                id: 'reset-credit-expiry-details',
                label: resetCreditExpiryLabel,
                value: resetCreditDetailsMessage,
                wrap: true,
            })
        }
    }
    if (!isPluginQuota && quotaProvider.toLowerCase() === 'claude') {
        fields.push(...buildClaudeResetGrantFields(quotaClaudeResetGrants, i18n.language, t))
    }
    if (!isPluginQuota && quotaKey.startsWith('xai::') && quotaPrepaidBalance) {
        fields.push({
            id: 'xai-prepaid-balance',
            label: t('xai_quota.prepaid'),
            value: quotaPrepaidBalance,
        })
    }
    if (isMetaProvider && !isPluginQuota && quotaPlanType) {
        fields.push({
            id: 'meta-plan-source',
            label: t('meta_quota.plan_source'),
            value: t('meta_quota.saved_account'),
        })
    }
    if (isDevinProvider && !isPluginQuota) {
        const planEndLabel = formatDateLike(quotaSubscriptionActiveUntil, i18n.language)
        if (planEndLabel) {
            fields.push({
                id: 'plan-end',
                label: t('credentials.subscription_active_until', { defaultValue: 'Plan until' }),
                value: planEndLabel,
            })
        }
    }

    const providerKey = providerLabel.toLowerCase()
    const allowAuthFilePlan = !isPluginQuota && providerKey.includes('codex')
    const resolvedPlan = allowAuthFilePlan ? resolveCodexPlanType(file) : null
    const normalizedResolvedPlan = resolvedPlan ? normalizePlanType(resolvedPlan) : null
    const normalizedQuotaPlan = displayedQuotaPlanType ? normalizePlanType(displayedQuotaPlanType) : null
    const planChangeDirection =
        normalizedResolvedPlan && normalizedQuotaPlan
            ? comparePlanRank(normalizedResolvedPlan, normalizedQuotaPlan)
            : null
    const planComparison =
        resolvedPlan && displayedQuotaPlanType && planChangeDirection
            ? {
                  direction: t(`version_history.${planChangeDirection}`),
                  configured: formatPlanLabel(resolvedPlan, t, planLabelProvider),
                  quota: formatPlanLabel(displayedQuotaPlanType, t, planLabelProvider),
              }
            : null

    return (
        <CredentialCard
            category="auth-file"
            runtimeOnly={isRuntimeOnlyAuthFile(file)}
            title={identity.primary || formatAuthFileDisplayName(file.name)}
            controlLabel={controlLabel}
            badge={(() => {
                const tierColors: Record<string, { color: string; bg: string }> = {
                    pro: { color: '#a855f7', bg: 'rgba(168, 85, 247, 0.15)' },
                    plus: { color: '#3b82f6', bg: 'rgba(59, 130, 246, 0.15)' },
                    team: { color: '#06b6d4', bg: 'rgba(6, 182, 212, 0.15)' },
                    max: { color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.15)' },
                    supergrok: { color: '#16a34a', bg: 'rgba(22, 163, 74, 0.15)' },
                    supergrokheavy: { color: '#a855f7', bg: 'rgba(168, 85, 247, 0.15)' },
                    ultra: { color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.15)' },
                    ultralite: { color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.15)' },
                    free: { color: 'var(--text-tertiary)', bg: 'var(--bg-tertiary)' },
                }
                if (isMetaProvider && metaSubscriptionActive === false) {
                    return {
                        label: t('meta_quota.inactive'),
                        color: 'var(--text-tertiary)',
                        bgColor: 'var(--bg-tertiary)',
                    }
                }
                // Priority 0: use plan/tier from the backend credential snapshot
                if (displayedQuotaPlanType) {
                    const key = normalizePlanType(displayedQuotaPlanType) ?? displayedQuotaPlanType.toLowerCase()
                    const colors = tierColors[key] ?? { color: 'var(--text-secondary)', bg: 'var(--bg-tertiary)' }
                    const isPremiumPlan =
                        quotaPremium === true ||
                        PREMIUM_CODEX_PLAN_TYPES.has(key) ||
                        key === 'ultra' ||
                        key === 'ultralite' ||
                        (planLabelProvider === 'xai' && key === 'xpremiumplus')
                    return {
                        label: isPluginQuota
                            ? displayedQuotaPlanType
                            : formatPlanLabel(displayedQuotaPlanType, t, planLabelProvider),
                        color: colors.color,
                        bgColor: colors.bg,
                        ...(isPremiumPlan
                            ? { color: '#a855f7', bgColor: 'rgba(168, 85, 247, 0.15)', premium: true }
                            : {}),
                    }
                }
                // Priority 1: resolve from auth file content (JWT token)
                if (resolvedPlan) {
                    const key = normalizePlanType(resolvedPlan) ?? resolvedPlan.toLowerCase()
                    const colors = tierColors[key] ?? { color: 'var(--text-secondary)', bg: 'var(--bg-tertiary)' }
                    const isPremiumCodexPlan = PREMIUM_CODEX_PLAN_TYPES.has(key)
                    return {
                        label: formatPlanLabel(resolvedPlan, t, planLabelProvider),
                        color: colors.color,
                        bgColor: colors.bg,
                        ...(isPremiumCodexPlan
                            ? { color: '#a855f7', bgColor: 'rgba(168, 85, 247, 0.15)', premium: true }
                            : {}),
                    }
                }
                // Priority 2: unknown plan — show a readable unavailable state instead of a symbolic placeholder
                return {
                    label: t('credentials.plan_unknown', { defaultValue: '上游接口未返回套餐' }),
                    color: 'var(--text-tertiary)',
                    bgColor: 'var(--bg-tertiary)',
                }
            })()}
            fields={fields.length ? fields : undefined}
            planComparison={planComparison ?? undefined}
            disabled={accountDisabled}
            disableControls={disableControls || statusChanging || quotaResetting}
            quotaCapability={
                isPluginQuota
                    ? undefined
                    : isMetaProvider
                      ? 'meta_unavailable'
                      : kimiQuotaUnavailable
                        ? 'kimi_ai_unavailable'
                        : ultraUnavailable
                          ? 'unsupported'
                          : undefined
            }
            quotaItems={isPluginQuota ? currentPluginQuota?.data?.items : quotaItems}
            quotaSummary={isPluginQuota ? pluginQuotaSummary : undefined}
            quotaMetadata={isPluginQuota ? undefined : quotaMetadata}
            quotaError={isPluginQuota ? currentPluginQuota?.error : quotaError}
            antigravityVerification={isPluginQuota ? undefined : antigravityVerification}
            quotaSubscriptionError={isPluginQuota ? undefined : quotaSubscriptionError}
            quotaLoading={isPluginQuota ? currentPluginQuota?.loading : quotaLoading}
            quotaFreshness={
                isPluginQuota
                    ? currentPluginQuota?.error && currentPluginQuota.data
                        ? 'stale'
                        : undefined
                    : effectiveQuotaFreshness
            }
            quotaObservationWarning={isPluginQuota ? undefined : quotaObservationWarning}
            quotaSuccessfulEmpty={isPluginQuota ? false : quotaSuccessfulEmpty}
            stats={stats}
            statusBar={statusBar}
            runtimeState={runtimeState}
            cooldownSnapshot={file.cooldownSnapshot}
            onClearCooldown={authIndex ? handleClearCooldown : undefined}
            refreshState={
                isPluginQuota
                    ? pluginRefreshState
                    : isMetaProvider || kimiQuotaUnavailable || ultraUnavailable
                      ? undefined
                      : refreshState
            }
            quotaResetState={isCodexProvider && !isPluginQuota ? quotaResetState : undefined}
            onToggle={enabled => void onToggle(file, !enabled)}
            onEdit={() => void onEdit(file)}
            onDelete={() => void onDelete(file.name)}
            onDownload={() => void onDownload(file.name)}
            onModels={onModels}
            credentialActions={
                <>
                    {canRelogin && (
                        <Button
                            variant="secondary"
                            size="sm"
                            className={credentialCardStyles.iconButton}
                            disabled={disableControls || statusChanging || tokenRefreshBusy}
                            title={t('auth_login.relogin_button')}
                            aria-label={t('auth_login.relogin_title', { name: identity.primary || file.name })}
                            onClick={() =>
                                setOAuthAction({
                                    mode: 'relogin',
                                    generation: authGeneration,
                                    identity: quotaKey,
                                })
                            }
                        >
                            <IconLogIn size={14} />
                        </Button>
                    )}
                    {canBindSiwc && (
                        <Button
                            variant="secondary"
                            size="sm"
                            className={credentialCardStyles.iconButton}
                            disabled={disableControls || statusChanging || tokenRefreshBusy}
                            title={t('auth_login.siwc_button')}
                            aria-label={t('auth_login.siwc_title', { name: identity.primary || file.name })}
                            onClick={() =>
                                setOAuthAction({
                                    mode: 'siwc',
                                    generation: authGeneration,
                                    identity: quotaKey,
                                })
                            }
                        >
                            <span className={styles.siwcIcon} aria-hidden="true" />
                        </Button>
                    )}
                    {oauthMode && (
                        <Modal
                            open
                            closeDisabled
                            onClose={() => setOAuthAction(undefined)}
                            closeOnEscape={false}
                            closeOnOverlay={false}
                            title={t(oauthMode === 'siwc' ? 'auth_login.siwc_title' : 'auth_login.relogin_title', {
                                name: identity.primary || file.name,
                            })}
                        >
                            <OAuthLoginAction
                                key={JSON.stringify([authGeneration, quotaKey, oauthMode])}
                                provider={oauthMode === 'siwc' ? 'codex' : reloginProvider}
                                target={{ name: file.name, authIndex }}
                                siwc={oauthMode === 'siwc'}
                                allowSessionProxy={serverFeatures.oauth_session_proxy === true}
                                disableControls={disableControls || statusChanging || tokenRefreshBusy}
                                onSuccess={() => {
                                    void onRefresh().catch(() => {
                                        if (apiClient.getAuthGeneration() === authGeneration) {
                                            showNotification(t('notification.refresh_failed'), 'error')
                                        }
                                    })
                                }}
                                onFailure={() => {
                                    void onRefresh().catch(() => {
                                        if (apiClient.getAuthGeneration() === authGeneration) {
                                            showNotification(t('notification.refresh_failed'), 'error')
                                        }
                                    })
                                }}
                                onCancel={() => setOAuthAction(undefined)}
                            />
                        </Modal>
                    )}
                </>
            }
            selected={selected}
            onSelect={onSelect}
        />
    )
}

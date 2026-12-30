import { Button } from '@/components/ui/Button'
import { IconBot, IconDownload, IconPencil, IconRefreshCw, IconTimer, IconTrash2 } from '@/components/ui/icons'
import { SelectionCheckbox } from '@/components/ui/SelectionCheckbox'
import { ToggleSwitch } from '@/components/ui/ToggleSwitch'
import type { QuotaCacheMetadata, QuotaFreshness } from '@/types'
import type { AuthFileCooldownSnapshot } from '@/types/authFile'
import { ANTIGRAVITY_VERIFICATION_URL, type AntigravityVerification } from '@/types/quota'
import { formatDateTime } from '@/utils/format'
import type { ParsedProviderError } from '@/utils/providerError'
import { getNextAntigravityCountdownUpdateDelay, resolveAntigravityNowMs } from '@/utils/quota/antigravityCountdown'
import { quotaSnapshotExpired, quotaWindowTrend } from '@/utils/quota/history'
import { projectQuotaProgress } from '@/utils/quota/projection'
import { buildResetDisplay } from '@/utils/quota/relativeTime'
import { pickUrgentRecoveryRowId } from '@/utils/quota/resetSchedule'
import { getCooldownRemainingSeconds } from '@/utils/time/durations'
import { MINUTE_CLOCK, SECOND_CLOCK } from '@/utils/time/sharedClock'
import type { StatusBarData, StatusBlockDetail } from '@/utils/usage'
import { rateToColor } from '@/utils/usage'
import type React from 'react'
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import styles from './CredentialCard.module.scss'

export interface QuotaItem {
    /** Stable row identity from the provider payload */
    id: string
    /** Model name or bucket label */
    model: string
    /** Remaining percentage 0-100; null when usage is unavailable */
    percent: number | null
    percentDigits?: number
    /** Additional quota details, such as remaining credits */
    detail?: string
    /** Human-readable absolute reset label */
    resetLabel?: string
    /** Absolute reset instant used for live relative time */
    resetAtMs?: number | null
    /** Whether this row represents a quota window with a reset time */
    showReset?: boolean
    /** Provider window length, preserved for quota timeline consumers */
    periodHours?: number | null
    /** Antigravity countdowns update on their exact rounded-minute boundary */
    liveCountdown?: boolean
    /** Provider clock offset captured by the backend quota fetch */
    serverTimeOffsetMs?: number | null
}

interface RequestStats {
    success: number
    failure: number
}

export interface CredentialRuntimeState {
    status: 'normal' | 'unavailable' | 'unknown' | 'disabled'
    label?: string
    reason?: string
    checkedAt?: string
    nextRetryAfter?: string
    message?: string
    warning?: string
    providerError?: ParsedProviderError
}

interface RefreshState {
    lastRefreshTime: Date | null
    nextRefreshTime: Date | null
    isRefreshing: boolean
    autoRefreshEnabled: boolean | undefined
    statusReadFailed?: boolean
    disabled?: boolean
    /** Backend scheduler status: idle/loading/success/error/banned/quota_exceeded */
    status?: string
    onRefresh: () => void
}

interface QuotaResetState {
    label?: string
    isResetting: boolean
    onReset: () => void
    disabled?: boolean
    title?: string
}

export interface CredentialField {
    id: string
    label: string
    value: string
    wrap?: boolean
    expiresAtMs?: number | null
    description?: string
}

interface CredentialCardProps {
    /** Visual category of the credential */
    category: 'api-key' | 'auth-file'
    /** Primary display text (masked key or file name) */
    title: string
    runtimeOnly?: boolean
    /** Non-secret identity used to name this card's controls */
    controlLabel: string
    /** Optional highlighted title (JSX with <mark> tags for search matching) */
    highlightTitle?: React.ReactNode
    /** Current alias for this credential (displayed as subtitle) */
    alias?: string
    /** Callback to set/update alias */
    onAliasChange?: (alias: string) => Promise<boolean>
    /** Colored badge (e.g. "API Key", "gemini-cli") */
    badge?: { label: string; color?: string; bgColor?: string; premium?: boolean }
    planComparison?: { configured: string; quota: string; direction: string }
    /** Key-value metadata */
    fields?: CredentialField[]
    /** Tags (model count, headers, etc.) */
    tags?: string[]
    /** Whether the credential is disabled/inactive */
    disabled?: boolean
    /** Whether this card is selected in batch mode */
    selected?: boolean
    /** Toggle selection callback */
    onSelect?: () => void
    /** Disable all interactive controls */
    disableControls?: boolean
    /** Navigate to edit page */
    onEdit?: () => void
    /** Stable target for focus restoration after route-backed editing */
    editButtonId?: string
    /** Delete credential */
    onDelete?: () => void
    /** Toggle enabled/disabled state */
    onToggle?: (enabled: boolean) => void
    /** Download credential file */
    onDownload?: () => void
    onModels?: () => void
    credentialActions?: React.ReactNode
    /** Last known runtime health from account inspection */
    runtimeState?: CredentialRuntimeState
    /** Backend cooldown snapshot for this credential; undefined means unsupported or omitted. */
    cooldownSnapshot?: AuthFileCooldownSnapshot
    onClearCooldown?: () => void
    /** Quota capability for credentials without a queryable quota endpoint */
    quotaCapability?: 'unsupported' | 'meta_unavailable' | 'kimi_ai_unavailable'
    /** Quota usage data */
    quotaItems?: QuotaItem[]
    quotaSummary?: CredentialField[]
    /** Quota fetch error message */
    quotaError?: string
    quotaMetadata?: QuotaCacheMetadata
    antigravityVerification?: AntigravityVerification
    quotaSubscriptionError?: string
    /** Quota is currently loading */
    quotaLoading?: boolean
    /** Freshness of the last accepted backend quota snapshot */
    quotaFreshness?: QuotaFreshness
    /** Runtime evidence is newer than the displayed quota snapshot */
    quotaObservationWarning?: string
    /** Backend confirmed that the current quota result is empty */
    quotaSuccessfulEmpty?: boolean
    /** Request success/failure stats */
    stats?: RequestStats
    /** Request insight load error */
    statsError?: string
    /** Time-bucketed request status blocks */
    statusBar?: StatusBarData
    /** Quota refresh scheduling state */
    refreshState?: RefreshState
    /** Account quota reset requiring an explicit confirmation. */
    quotaResetState?: QuotaResetState
}

const QUOTA_REMAINING_HIGH_PERCENT = 50
const QUOTA_REMAINING_MEDIUM_PERCENT = 20
const REQUEST_SUCCESS_HIGH_PERCENT = 90
const REQUEST_SUCCESS_MEDIUM_PERCENT = 50
const CREDENTIAL_ACTION_ICON_SIZE = 14

/** Classify quota bar color by remaining percentage. */
function quotaBarClass(percent: number): string {
    if (percent >= QUOTA_REMAINING_HIGH_PERCENT) {
        return styles.barHigh
    }
    if (percent >= QUOTA_REMAINING_MEDIUM_PERCENT) {
        return styles.barMedium
    }
    return styles.barLow
}

function statusRateClass(rate: number): string {
    if (rate < 0) {
        return styles.statusRateIdle
    }
    if (rate >= REQUEST_SUCCESS_HIGH_PERCENT) {
        return styles.statusRateHigh
    }
    if (rate >= REQUEST_SUCCESS_MEDIUM_PERCENT) {
        return styles.statusRateMedium
    }
    return styles.statusRateLow
}

function runtimeStatusClass(status: CredentialRuntimeState['status']): string {
    switch (status) {
        case 'normal':
            return styles.runtimeStatusNormal
        case 'unavailable':
            return styles.runtimeStatusUnavailable
        case 'disabled':
            return styles.runtimeStatusDisabled
        default:
            return styles.runtimeStatusUnknown
    }
}

const quotaHttpStatusMessages: Record<string, string> = {
    '400': 'credentials.quota_status_http_400',
    '401': 'credentials.quota_status_http_401',
    '402': 'credentials.quota_status_http_402',
    '403': 'credentials.quota_status_http_403',
    '404': 'credentials.quota_status_http_404',
    '409': 'credentials.quota_status_http_409',
    '429': 'credentials.quota_status_http_429',
    '500': 'credentials.quota_status_http_500',
    '502': 'credentials.quota_status_http_502',
    '503': 'credentials.quota_status_http_503',
    '504': 'credentials.quota_status_http_504',
}

function formatQuotaErrorMessage(error: string, t: ReturnType<typeof useTranslation>['t']): string {
    return error.replace(/\bstatus\s+(?<status>\d{3})\b/gi, (match, status: string) =>
        t(quotaHttpStatusMessages[status] ?? 'credentials.quota_status_http_default', {
            status,
            defaultValue: match,
        })
    )
}

function refreshStatusLabel(
    status: string | undefined,
    freshness: QuotaFreshness | undefined,
    t: ReturnType<typeof useTranslation>['t']
): string {
    switch (status) {
        case 'loading':
            return t('credentials.refresh_status_loading', { defaultValue: '刷新中' })
        case 'error':
            return t('credentials.refresh_status_error', { defaultValue: '刷新失败' })
        case 'banned':
            return t('credentials.quota_status_banned', { defaultValue: '账号封禁' })
        case 'quota_exceeded':
            return t('credentials.quota_status_exceeded', { defaultValue: '配额耗尽' })
    }
    if (freshness === 'partial') {
        return t('credentials.refresh_status_partial', { defaultValue: '部分更新' })
    }
    return status === 'success' ? t('credentials.refresh_status_success', { defaultValue: '刷新成功' }) : ''
}

function quotaCapabilityLabel(
    capability: NonNullable<CredentialCardProps['quotaCapability']>,
    t: ReturnType<typeof useTranslation>['t']
): string {
    switch (capability) {
        case 'meta_unavailable':
            return t('meta_quota.usage_unavailable')
        case 'kimi_ai_unavailable':
            return t('credentials.kimi_ai_quota_unavailable')
        default:
            return t('credentials.quota_not_supported', { defaultValue: '该凭证类型没有可查询的配额接口' })
    }
}

function providerErrorScopeLabel(scope: string, t: ReturnType<typeof useTranslation>['t']): string {
    switch (scope) {
        case 'exact_model':
            return t('credentials.provider_error_scope_exact_model', { defaultValue: 'Exact model' })
        case 'quota_family':
            return t('credentials.provider_error_scope_quota_family', { defaultValue: 'Quota family' })
        case 'credential':
            return t('credentials.provider_error_scope_credential', { defaultValue: 'Credential' })
        case 'group':
            return t('credentials.provider_error_scope_group', { defaultValue: 'Credential group' })
        case 'provider':
            return t('credentials.provider_error_scope_provider', { defaultValue: 'Provider' })
        case 'request':
            return t('credentials.provider_error_scope_request', { defaultValue: 'Request' })
        default:
            return scope
    }
}

function quotaFreshnessLabel(freshness: QuotaFreshness | undefined, t: ReturnType<typeof useTranslation>['t']): string {
    switch (freshness) {
        case 'stale':
            return t('credentials.quota_freshness_stale', { defaultValue: '正在显示上次成功获取的配额' })
        case 'partial':
            return t('credentials.quota_freshness_partial', { defaultValue: '配额数据不完整，正在显示已获取的数据' })
        case 'outdated':
            return t('credentials.quota_freshness_outdated', { defaultValue: '当前配额数据已失效' })
        default:
            return ''
    }
}

const cooldownReasonKeys: Record<string, string> = {
    quota: 'credentials.cooldown_reason_quota_exceeded',
    credential_quota: 'credentials.cooldown_reason_quota_exceeded',
    quota_exceeded: 'credentials.cooldown_reason_quota_exceeded',
    rate_limit: 'credentials.cooldown_reason_rate_limit',
    transient_error: 'credentials.cooldown_reason_temporary_failure',
    temporary_failure: 'credentials.cooldown_reason_temporary_failure',
    cloudflare_challenge: 'credentials.cooldown_reason_provider_error',
    invalid_grant: 'credentials.cooldown_reason_provider_error',
    unauthorized: 'credentials.cooldown_reason_provider_error',
    payment_required: 'credentials.cooldown_reason_provider_error',
    not_found: 'credentials.cooldown_reason_provider_error',
    model_not_supported: 'credentials.cooldown_reason_provider_error',
    provider_error: 'credentials.cooldown_reason_provider_error',
}

function cooldownReasonLabel(reason: string, t: ReturnType<typeof useTranslation>['t']): string {
    const normalized = reason.trim().toLowerCase()
    const key = Object.prototype.hasOwnProperty.call(cooldownReasonKeys, normalized)
        ? cooldownReasonKeys[normalized]
        : undefined
    return key ? t(key) : t('credentials.cooldown_reason_unknown', { defaultValue: 'Cooldown reason unavailable' })
}

interface CredentialCooldownsProps {
    snapshot: AuthFileCooldownSnapshot
    controlLabel: string
    onClear?: () => void
    clearDisabled?: boolean
}

function CredentialCooldowns({ snapshot, controlLabel, onClear, clearDisabled }: CredentialCooldownsProps) {
    const { t } = useTranslation()

    if (snapshot.records === null) {
        return (
            <details className={styles.cooldowns} open>
                <summary>{t('credentials.cooldowns_title', { defaultValue: 'Cooldowns' })}</summary>
                <div className={styles.cooldownUnknown} role="status">
                    {t('credentials.cooldowns_unknown', { defaultValue: 'Cooldown status is unavailable' })}
                </div>
            </details>
        )
    }

    if (snapshot.records.length === 0) {
        return (
            <details className={styles.cooldowns} open>
                <summary>{t('credentials.cooldowns_title', { defaultValue: 'Cooldowns' })}</summary>
                <div className={styles.cooldownEmpty} role="status">
                    {t('credentials.cooldowns_empty', { defaultValue: 'No active cooldown timers' })}
                </div>
            </details>
        )
    }

    return (
        <ActiveCredentialCooldowns
            snapshot={snapshot}
            controlLabel={controlLabel}
            onClear={onClear}
            clearDisabled={clearDisabled}
        />
    )
}

function ActiveCredentialCooldowns({ snapshot, controlLabel, onClear, clearDisabled }: CredentialCooldownsProps) {
    const { t, i18n } = useTranslation()
    const snapshotHintId = useId()
    const nowMs = useSyncExternalStore(SECOND_CLOCK.subscribe, SECOND_CLOCK.getSnapshot, SECOND_CLOCK.getServerSnapshot)
    const cooldownRows =
        snapshot.records?.map((cooldown, index) => {
            const remainingSeconds = getCooldownRemainingSeconds(
                cooldown.remainingSeconds,
                snapshot.receivedAtMs,
                nowMs
            )
            return { cooldown, index, remainingSeconds }
        }) ?? []

    if (cooldownRows.length === 0) {
        return null
    }
    const canClear = onClear && cooldownRows.some(row => row.remainingSeconds > 0)

    return (
        <details className={styles.cooldowns} open>
            <summary aria-describedby={snapshotHintId}>
                {t('credentials.cooldowns_title', { defaultValue: 'Cooldowns' })}
            </summary>
            <div className={styles.cooldownList}>
                {cooldownRows.map(({ cooldown, index, remainingSeconds }) => {
                    const scopeLabel =
                        cooldown.scope === 'model'
                            ? t('credentials.cooldown_scope_model', {
                                  model: cooldown.modelKey,
                                  defaultValue: 'Model {{model}}',
                              })
                            : t('credentials.cooldown_scope_credential', { defaultValue: 'Credential' })
                    return (
                        <div
                            key={`${cooldown.scope}-${cooldown.modelKey ?? ''}-${cooldown.retryAt}-${index}`}
                            className={styles.cooldownRow}
                        >
                            <span className={styles.cooldownScope}>{scopeLabel}</span>
                            <span className={styles.cooldownRemaining}>
                                {remainingSeconds <= 0
                                    ? t('credentials.cooldown_waiting_refresh')
                                    : t('credentials.cooldown_remaining', {
                                          seconds: remainingSeconds,
                                          defaultValue: '{{seconds}}s remaining',
                                      })}
                            </span>
                            <span className={styles.cooldownReason}>{cooldownReasonLabel(cooldown.reason, t)}</span>
                            {cooldown.httpStatus !== undefined && (
                                <span className={styles.cooldownReason}>
                                    {t('credentials.cooldown_http_status', { status: cooldown.httpStatus })}
                                </span>
                            )}
                            {cooldown.backoffLevel !== undefined && (
                                <span className={styles.cooldownReason}>
                                    {t('credentials.cooldown_backoff_level', { level: cooldown.backoffLevel })}
                                </span>
                            )}
                            <time className={styles.cooldownReason} dateTime={cooldown.retryAt}>
                                {t('credentials.cooldown_deadline', {
                                    time: formatDateTime(cooldown.retryAt, i18n.language),
                                })}
                            </time>
                        </div>
                    )
                })}
            </div>
            <div id={snapshotHintId} className={styles.cooldownReason}>
                {t('credentials.cooldown_snapshot_hint')}
            </div>
            {(snapshot.observedAt || canClear) && (
                <div className={styles.cooldownFooter}>
                    {snapshot.observedAt && (
                        <time className={styles.cooldownReason} dateTime={snapshot.observedAt}>
                            {t('credentials.cooldown_observed_at', {
                                time: formatDateTime(snapshot.observedAt, i18n.language),
                            })}
                        </time>
                    )}
                    {canClear && (
                        <Button
                            variant="secondary"
                            size="xs"
                            onClick={onClear}
                            disabled={clearDisabled}
                            aria-label={t('credentials.cooldown_clear_aria', { name: controlLabel })}
                        >
                            {t('credentials.cooldown_clear')}
                        </Button>
                    )}
                </div>
            )}
        </details>
    )
}

export function CredentialCard({
    category,
    title,
    runtimeOnly = false,
    controlLabel,
    highlightTitle,
    alias,
    onAliasChange,
    badge,
    planComparison,
    fields,
    tags,
    disabled,
    selected,
    onSelect,
    disableControls,
    credentialActions,
    onEdit,
    editButtonId,
    onDelete,
    onToggle,
    onDownload,
    onModels,
    runtimeState,
    cooldownSnapshot,
    onClearCooldown,
    quotaCapability,
    quotaItems,
    quotaSummary,
    quotaError,
    quotaMetadata,
    antigravityVerification,
    quotaSubscriptionError,
    quotaLoading,
    quotaFreshness,
    quotaObservationWarning,
    quotaSuccessfulEmpty,
    stats,
    statsError,
    statusBar,
    refreshState: refresh,
    quotaResetState,
}: CredentialCardProps) {
    const { t, i18n } = useTranslation()
    const [activeStatusBucket, setActiveStatusBucket] = useState<number | null>(null)
    const statusBarRef = useRef<HTMLDivElement | null>(null)
    const statusBucketId = useId()
    useEffect(() => {
        if (activeStatusBucket === null) {
            return undefined
        }
        const closeStatusBucketOutside = (event: PointerEvent) => {
            if (!statusBarRef.current?.contains(event.target as Node)) {
                setActiveStatusBucket(null)
            }
        }
        document.addEventListener('pointerdown', closeStatusBucketOutside)
        return () => document.removeEventListener('pointerdown', closeStatusBucketOutside)
    }, [activeStatusBucket])

    const [editingAlias, setEditingAlias] = useState(false)
    const [aliasInput, setAliasInput] = useState('')
    const [savingAlias, setSavingAlias] = useState(false)
    const subscriptionOnlyError =
        quotaFreshness === 'partial' &&
        Boolean(quotaSubscriptionError?.trim()) &&
        quotaError?.trim() === quotaSubscriptionError?.trim()
    const sharedNowMs = useSyncExternalStore(
        MINUTE_CLOCK.subscribe,
        MINUTE_CLOCK.getSnapshot,
        MINUTE_CLOCK.getServerSnapshot
    )
    const queryIssue = quotaMetadata?.queryIssue
    const queryRetryAt = Date.parse(quotaMetadata?.retryAt ?? '')
    const refreshState =
        refresh && queryIssue === 'rate_limited' && queryRetryAt > sharedNowMs
            ? { ...refresh, disabled: true }
            : refresh
    const queryError = quotaMetadata?.missingGeminiWindows?.length
        ? quotaError?.replace(/^antigravity Gemini quota windows missing: [^;]+(?:; )?/, '')
        : quotaError
    let quotaErrorText = ''
    if (!antigravityVerification && !subscriptionOnlyError && queryError) {
        if (queryIssue) {
            quotaErrorText = t(`quota_tools.${queryIssue}`)
        } else if (queryError === 'xai weekly usage unavailable') {
            quotaErrorText = `${t('xai_quota.weekly_limit')} · ${t('xai_quota.usage_unavailable')}`
        } else {
            quotaErrorText = formatQuotaErrorMessage(queryError, t)
        }
    }
    const quotaStatus = antigravityVerification && refreshState?.status === 'banned' ? 'error' : refreshState?.status
    const neverQueried =
        quotaMetadata?.status === 'idle' && !quotaMetadata.lastRefreshAt && !quotaMetadata.lastSuccessAt
    const freshnessLabel = subscriptionOnlyError
        ? t('credentials.quota_subscription_partial')
        : quotaFreshnessLabel(neverQueried ? undefined : quotaFreshness, t)
    const displayFields = useMemo<CredentialField[] | undefined>(
        () =>
            quotaSubscriptionError
                ? [
                      ...(fields ?? []),
                      {
                          id: 'subscription-query-status',
                          label: t('credentials.subscription_query_status'),
                          value: quotaSubscriptionError,
                          wrap: true,
                      },
                  ]
                : fields,
        [fields, quotaSubscriptionError, t]
    )
    const quotaUnavailable = quotaStatus === 'banned' || quotaStatus === 'quota_exceeded'
    const settledRefreshStatus = quotaError && quotaFreshness !== 'partial' && !quotaUnavailable ? 'error' : quotaStatus
    const refreshResultLabel = refreshStatusLabel(
        refreshState?.isRefreshing || quotaLoading ? 'loading' : settledRefreshStatus,
        quotaFreshness,
        t
    )
    const hasQuotaItems = Boolean(quotaItems?.length)
    const quotaStatusReasonShown = Boolean(quotaErrorText && quotaUnavailable)
    const showFreshnessNotice = Boolean((freshnessLabel || quotaObservationWarning) && !quotaStatusReasonShown)
    const showQuotaSection =
        Boolean(quotaCapability) ||
        category === 'auth-file' ||
        [
            quotaLoading,
            quotaError,
            antigravityVerification,
            hasQuotaItems,
            quotaSummary?.length,
            quotaFreshness,
            quotaObservationWarning,
            quotaSuccessfulEmpty,
            refreshState,
        ].some(Boolean)
    const quotaActionBusy = refreshState?.isRefreshing || quotaResetState?.isResetting
    const autoRefreshOff =
        refreshState?.autoRefreshEnabled === false && !refreshState.isRefreshing && !refreshState.statusReadFailed
    const queryDenied = queryIssue === 'access_denied' || queryIssue === 'unauthorized'
    const refreshBlocked = disabled || quotaUnavailable || queryDenied
    const nextRefreshTime =
        refreshState?.autoRefreshEnabled && !refreshState.isRefreshing && !refreshBlocked
            ? refreshState.nextRefreshTime
            : null
    const successAt = Date.parse(quotaMetadata?.lastSuccessAt ?? '')
    const displayStats = statusBar ? { success: statusBar.totalSuccess, failure: statusBar.totalFailure } : stats
    const status = runtimeState?.status
    const statusText = status && t(`credentials.inspection_status_${status}`, { defaultValue: status })
    const showInspection = runtimeState?.label && !(disabled && status === 'disabled')
    const headerStatus = disabled ? 'disabled' : showInspection ? 'normal' : status
    const reason = runtimeState?.reason
    const reasonText = reason && t(`credentials.inspection_reason_${reason}`, { defaultValue: reason })
    const showReason =
        reasonText && reasonText !== statusText && reason !== status && !(status === 'normal' && reason === 'ok')
    const message = runtimeState?.message?.trim()
    const showMessage =
        message &&
        !(status === 'normal' && ['active', 'ok'].includes(message.toLowerCase())) &&
        ![status, statusText, reason, reasonText].some(value => value?.toLowerCase() === message.toLowerCase())
    const providerError = runtimeState?.providerError
    const errorAt = providerError?.observedAt
    const previousError =
        (status === 'normal' || status === 'disabled') &&
        !(runtimeState?.nextRetryAfter && Date.parse(runtimeState.nextRetryAfter) > sharedNowMs) &&
        errorAt &&
        runtimeState?.checkedAt &&
        Date.parse(errorAt) < Date.parse(runtimeState.checkedAt)
    const providerResetAtMs = providerError?.resetAt ? Date.parse(providerError.resetAt) : Number.NaN
    const providerResetDisplay = buildResetDisplay(
        undefined,
        Number.isFinite(providerResetAtMs) ? providerResetAtMs : null,
        sharedNowMs,
        i18n.resolvedLanguage
    )
    const retryAtMs = runtimeState?.nextRetryAfter ? Date.parse(runtimeState.nextRetryAfter) : Number.NaN
    const retryDue = Number.isFinite(retryAtMs) && retryAtMs <= sharedNowMs
    const liveResetTimestamps = useMemo(
        () =>
            (quotaItems ?? [])
                .filter(item => item.liveCountdown && Number.isFinite(item.resetAtMs))
                .map(item => item.resetAtMs as number),
        [quotaItems]
    )
    const liveServerTimeOffsetMs = useMemo(
        () =>
            (quotaItems ?? []).find(item => item.liveCountdown && Number.isFinite(item.serverTimeOffsetMs))
                ?.serverTimeOffsetMs ?? 0,
        [quotaItems]
    )
    const [liveNowMs, setLiveNowMs] = useState(() => resolveAntigravityNowMs(Date.now(), liveServerTimeOffsetMs))

    useEffect(() => {
        if (liveResetTimestamps.length === 0) {
            return undefined
        }
        let timeoutId: ReturnType<typeof setTimeout> | null = null
        const updateCountdown = () => {
            const nowMs = resolveAntigravityNowMs(Date.now(), liveServerTimeOffsetMs)
            setLiveNowMs(nowMs)
            const delay = getNextAntigravityCountdownUpdateDelay(liveResetTimestamps, nowMs)
            if (delay !== null) {
                timeoutId = setTimeout(updateCountdown, delay)
            }
        }
        updateCountdown()
        return () => {
            if (timeoutId !== null) {
                clearTimeout(timeoutId)
            }
        }
    }, [liveResetTimestamps, liveServerTimeOffsetMs])

    const quotaNowMs = liveResetTimestamps.length > 0 ? liveNowMs : sharedNowMs
    const stale =
        quotaSnapshotExpired(quotaMetadata, sharedNowMs) || quotaFreshness === 'stale' || quotaFreshness === 'outdated'
    const urgentRowId = useMemo(
        () =>
            pickUrgentRecoveryRowId(
                [
                    ...(quotaItems ?? []).flatMap(item => {
                        const depleted = item.percent !== null && item.percent < 100
                        if (stale || !depleted) {
                            return []
                        }
                        return typeof item.resetAtMs === 'number' && Number.isFinite(item.resetAtMs)
                            ? [{ rowId: item.id, atMs: item.resetAtMs }]
                            : []
                    }),
                    ...(displayFields ?? []).flatMap(field =>
                        typeof field.expiresAtMs === 'number' && Number.isFinite(field.expiresAtMs)
                            ? [{ rowId: field.id, atMs: field.expiresAtMs }]
                            : []
                    ),
                ],
                quotaNowMs
            ),
        [quotaItems, displayFields, quotaNowMs, stale]
    )

    const handleAliasEditStart = useCallback(() => {
        setAliasInput(alias || '')
        setEditingAlias(true)
    }, [alias])

    const handleAliasEditConfirm = useCallback(
        async (event: React.SubmitEvent<HTMLFormElement>) => {
            event.preventDefault()
            if (!onAliasChange || disableControls || savingAlias) {
                return
            }
            const trimmed = aliasInput.trim()
            if (trimmed === (alias ?? '')) {
                setEditingAlias(false)
                return
            }
            setSavingAlias(true)
            try {
                if (await onAliasChange(trimmed)) {
                    setEditingAlias(false)
                }
            } finally {
                setSavingAlias(false)
            }
        },
        [alias, aliasInput, disableControls, onAliasChange, savingAlias]
    )

    const renderQuotaHint = () => {
        const showErrorInstead = quotaError && !quotaStatusReasonShown
        if (quotaLoading || showFreshnessNotice || showErrorInstead) {
            return null
        }
        if (refreshState?.statusReadFailed) {
            return (
                <div className={styles.quotaError} role="status">
                    {t('credentials.quota_status_load_failed')}
                </div>
            )
        }
        if (refreshState && refreshState.autoRefreshEnabled === undefined) {
            return (
                <div className={styles.quotaLoading} role="status">
                    {t('common.loading')}
                </div>
            )
        }
        if (refreshState && !refreshState.lastRefreshTime) {
            return (
                <div className={styles.quotaLoading}>
                    {t('credentials.quota_click_refresh_detail', {
                        defaultValue: '点击刷新按钮获取配额信息',
                    })}
                </div>
            )
        }
        if (quotaItems?.length === 0) {
            return (
                <div className={styles.quotaLoading}>
                    {t('credentials.quota_empty', {
                        defaultValue: 'No quota data returned',
                    })}
                </div>
            )
        }
        return <div className={styles.quotaLoading}>{t('credentials.quota_pending')}</div>
    }
    const showQuotaError = quotaErrorText && !quotaStatusReasonShown && !showFreshnessNotice
    const showStats = displayStats || statsError
    const history = quotaMetadata?.history
    const hasHistory = history && history.length > 1

    return (
        <div className={`${styles.card} ${disabled ? styles.disabled : ''} ${selected ? styles.selected : ''}`}>
            {/* Header: checkbox + badge + title */}
            <div className={styles.header}>
                {onSelect && (
                    <SelectionCheckbox
                        checked={selected ?? false}
                        onChange={onSelect}
                        ariaLabel={t('credentials.card_select', { name: controlLabel })}
                        title={t('credentials.card_select', { name: controlLabel })}
                    />
                )}
                {badge && (
                    <span
                        className={`${styles.badge} ${badge.premium ? styles.badgePremium : ''}`}
                        style={{ color: badge.color, backgroundColor: badge.bgColor }}
                    >
                        <span title={badge.label}>{badge.label}</span>
                    </span>
                )}
                <h3 className={styles.title} title={title} tabIndex={0}>
                    {highlightTitle ?? title}
                </h3>
                {headerStatus && (
                    <span className={`${styles.runtimeStatus} ${runtimeStatusClass(headerStatus)}`}>
                        {disabled
                            ? t('credentials.filter_disabled')
                            : showInspection
                              ? t('common.enabled')
                              : statusText}
                    </span>
                )}
                {onAliasChange && !editingAlias && (
                    <button
                        type="button"
                        className={styles.aliasButton}
                        onClick={handleAliasEditStart}
                        disabled={disableControls}
                        title={t(alias ? 'credentials.edit_alias' : 'credentials.set_alias')}
                        aria-label={`${t(alias ? 'credentials.edit_alias' : 'credentials.set_alias')}: ${controlLabel}`}
                    >
                        <IconPencil size={12} />
                    </button>
                )}
            </div>
            {onAliasChange && editingAlias && (
                <form
                    className={styles.aliasEdit}
                    onSubmit={handleAliasEditConfirm}
                    onKeyDown={event => {
                        if (event.key === 'Escape' && !savingAlias) {
                            event.preventDefault()
                            setEditingAlias(false)
                        }
                    }}
                >
                    <input
                        className={styles.aliasInput}
                        value={aliasInput}
                        onChange={e => setAliasInput(e.target.value)}
                        aria-label={t('credentials.edit_alias')}
                        placeholder={t('credentials.alias_placeholder')}
                        title={t('config_management.visual.api_keys.alias_error_format')}
                        pattern="[A-Za-z0-9_\-]*"
                        maxLength={20}
                        disabled={disableControls || savingAlias}
                        autoFocus
                    />
                    <Button type="submit" size="xs" loading={savingAlias} disabled={disableControls}>
                        {t('common.save')}
                    </Button>
                    <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={savingAlias}
                        onClick={() => setEditingAlias(false)}
                    >
                        {t('common.cancel')}
                    </Button>
                </form>
            )}

            {runtimeOnly && (
                <div className={styles.fields}>
                    <span className={styles.tag}>{t('credentials.runtime_only_label')}</span>
                    <span className={styles.fieldValue}>{t('auth_files.runtime_only_readonly_hint')}</span>
                </div>
            )}

            {/* Metadata fields */}
            {displayFields && displayFields.length > 0 && (
                <div className={styles.fields}>
                    {displayFields.map(field => {
                        const expiry = buildResetDisplay(null, field.expiresAtMs, sharedNowMs, i18n.resolvedLanguage)
                        return (
                            <div
                                key={field.id}
                                className={`${styles.field} ${field.wrap ? styles.fieldWrap : ''}`}
                                data-field-id={field.id}
                            >
                                <span
                                    className={styles.fieldLabel}
                                    title={field.description}
                                    tabIndex={field.description ? 0 : undefined}
                                    aria-label={field.description ? `${field.label}: ${field.description}` : undefined}
                                >
                                    {field.label}
                                </span>
                                <span
                                    className={`${styles.fieldValue} ${field.wrap ? styles.fieldValueWrap : ''}`}
                                    title={field.value}
                                >
                                    {field.value}
                                    {field.id === urgentRowId && (
                                        <span className={styles.quotaUrgentMarker}>
                                            {t('codex_quota.reset_credit_expiring_soon')}
                                        </span>
                                    )}
                                    {expiry?.relative && (
                                        <span
                                            className={
                                                field.id === urgentRowId
                                                    ? styles.quotaResetRelativeSoon
                                                    : styles.quotaResetRelative
                                            }
                                        >
                                            {' '}
                                            · {expiry.relative}
                                        </span>
                                    )}
                                </span>
                            </div>
                        )
                    })}
                </div>
            )}

            {/* Tags */}
            {tags && tags.length > 0 && (
                <div className={styles.tags}>
                    {tags.map(tag => (
                        <span key={tag} className={styles.tag}>
                            {tag}
                        </span>
                    ))}
                </div>
            )}

            {planComparison && (
                <div className={styles.planComparison}>
                    <span className={styles.planComparisonLabel}>
                        {t('credentials.plan_comparison_source', { defaultValue: '套餐来源' })}
                    </span>
                    <span className={styles.planComparisonItem}>
                        <span>{t('credentials.plan_comparison_configured', { defaultValue: '配置' })}</span>
                        <strong>{planComparison.configured}</strong>
                    </span>
                    <span className={styles.planComparisonItem}>
                        <span>{t('credentials.plan_comparison_quota', { defaultValue: '接口' })}</span>
                        <strong>{planComparison.quota}</strong>
                    </span>
                    <span className={`${styles.planComparisonItem} ${styles.planComparisonResult}`}>
                        <span>{t('credentials.plan_comparison_result', { defaultValue: '比较' })}</span>
                        <strong>{planComparison.direction}</strong>
                    </span>
                    <span className={styles.planComparisonHint}>
                        {t('credentials.plan_comparison_hint', { defaultValue: '前端按配置套餐与接口套餐等级比较' })}
                    </span>
                </div>
            )}

            {runtimeState &&
                (showInspection ||
                    showReason ||
                    runtimeState.checkedAt ||
                    runtimeState.nextRetryAfter ||
                    showMessage ||
                    providerError?.rawDetails ||
                    runtimeState.warning) && (
                    <div className={styles.runtimeSection}>
                        <div className={styles.runtimeDetails}>
                            {showInspection && (
                                <span>
                                    {runtimeState.label}: {statusText}
                                </span>
                            )}
                            {showReason && <span>{reasonText}</span>}
                            {runtimeState.checkedAt && (
                                <time dateTime={runtimeState.checkedAt}>
                                    {t('credentials.inspection_checked_at', { defaultValue: '检查时间' })}{' '}
                                    {formatDateTime(runtimeState.checkedAt, i18n.language)}
                                </time>
                            )}
                        </div>
                        {(showMessage || providerError?.rawDetails || runtimeState.nextRetryAfter) && (
                            <div className={styles.runtimeDetails}>
                                {providerError && (
                                    <span className={styles.sectionLabel}>
                                        {t(previousError ? 'credentials.previous_error' : 'credentials.provider_error')}
                                        {errorAt && (
                                            <time dateTime={errorAt}> {formatDateTime(errorAt, i18n.language)}</time>
                                        )}
                                    </span>
                                )}
                                {providerError?.type && (
                                    <span>
                                        {t('credentials.provider_error_type', { defaultValue: 'Type' })}{' '}
                                        {providerError.type}
                                    </span>
                                )}
                                {providerError?.code && providerError.code !== providerError.type && (
                                    <span>
                                        {t('credentials.provider_error_code', { defaultValue: 'Code' })}{' '}
                                        {providerError.code}
                                    </span>
                                )}
                                {providerError?.httpStatus && (
                                    <span>
                                        {t('credentials.provider_error_http_status', {
                                            defaultValue: 'HTTP status',
                                        })}{' '}
                                        {providerError.httpStatus}
                                    </span>
                                )}
                                {providerError?.model && (
                                    <span>
                                        {t('credentials.provider_error_model', { defaultValue: 'Model' })}{' '}
                                        {providerError.model}
                                    </span>
                                )}
                                {providerError?.effectScope && (
                                    <span>
                                        {t('credentials.provider_error_scope', { defaultValue: 'Scope' })}{' '}
                                        {providerErrorScopeLabel(providerError.effectScope, t)}
                                    </span>
                                )}
                                {providerError?.effectKey && providerError.effectKey !== providerError.model && (
                                    <span>
                                        {t('credentials.provider_error_effect_key', {
                                            defaultValue: 'Affected key',
                                        })}{' '}
                                        {providerError.effectKey}
                                    </span>
                                )}
                                {providerError?.planType && (
                                    <span>
                                        {t('credentials.provider_error_plan', { defaultValue: 'Plan' })}{' '}
                                        {providerError.planType}
                                    </span>
                                )}
                                {providerError?.stateGeneration !== undefined && (
                                    <span>
                                        {t('credentials.provider_error_state_generation', {
                                            defaultValue: 'State version',
                                        })}{' '}
                                        {providerError.stateGeneration}
                                    </span>
                                )}
                                {runtimeState.nextRetryAfter && (
                                    <time dateTime={runtimeState.nextRetryAfter}>
                                        {t('credentials.provider_health_next_retry', {
                                            defaultValue: '下次恢复/轮询',
                                        })}{' '}
                                        {retryDue
                                            ? t('credentials.provider_error_retry_due', {
                                                  defaultValue: 'Awaiting recheck',
                                              })
                                            : formatDateTime(runtimeState.nextRetryAfter, i18n.language)}
                                    </time>
                                )}
                                {providerResetDisplay && (
                                    <span>
                                        {t('credentials.provider_error_reset_at', {
                                            defaultValue: 'Provider reset',
                                        })}{' '}
                                        {providerResetDisplay.absolute}
                                        {providerResetDisplay.relative ? ` · ${providerResetDisplay.relative}` : ''}
                                    </span>
                                )}
                                {!providerResetDisplay && providerError?.resetsInSeconds !== undefined && (
                                    <span>
                                        {t('credentials.provider_error_reset_remaining', {
                                            seconds: providerError.resetsInSeconds,
                                            defaultValue: 'Provider reported {{seconds}} seconds remaining',
                                        })}
                                    </span>
                                )}
                            </div>
                        )}
                        {showMessage && <div className={styles.runtimeMessage}>{message}</div>}
                        {providerError?.rawDetails && (
                            <details className={styles.runtimeRawDetails}>
                                <summary>
                                    {t('credentials.provider_error_raw_details', {
                                        defaultValue: 'Original error details',
                                    })}
                                </summary>
                                <pre>{providerError.rawDetails}</pre>
                            </details>
                        )}
                        {runtimeState.warning && (
                            <div className={styles.runtimeWarning} role="status">
                                {runtimeState.warning}
                            </div>
                        )}
                    </div>
                )}

            {cooldownSnapshot !== undefined && (
                <CredentialCooldowns
                    snapshot={cooldownSnapshot}
                    controlLabel={controlLabel}
                    onClear={disabled ? undefined : onClearCooldown}
                    clearDisabled={disableControls}
                />
            )}

            {/* Request statistics: badges + status blocks */}
            {showStats && (
                <div className={styles.statsSection}>
                    <div className={styles.statsBadges}>
                        <span className={styles.sectionLabel}>
                            {t('credentials.request_stats_section', { defaultValue: '请求统计' })}
                        </span>
                        {/* Counts and success rate cover the same four-hour window. */}
                        {displayStats && displayStats.success + displayStats.failure > 0 && (
                            <>
                                <span className={styles.statsBadgeSuccess}>
                                    {t('common.success')}: {displayStats.success}
                                </span>
                                <span className={styles.statsBadgeFailure}>
                                    {t('common.failure')}: {displayStats.failure}
                                </span>
                            </>
                        )}
                    </div>
                    {statsError && (
                        <div className={styles.statsError} role="status">
                            {statsError}
                        </div>
                    )}
                    {statusBar && (
                        <div
                            className={styles.statusBar}
                            ref={statusBarRef}
                            onPointerLeave={event => {
                                if (event.pointerType === 'mouse') {
                                    setActiveStatusBucket(null)
                                }
                            }}
                            onBlur={event => {
                                if (!event.currentTarget.contains(event.relatedTarget)) {
                                    setActiveStatusBucket(null)
                                }
                            }}
                            onKeyDown={event => {
                                if (event.key === 'Escape') {
                                    event.stopPropagation()
                                    setActiveStatusBucket(null)
                                }
                            }}
                        >
                            <div className={styles.statusBlocks}>
                                {statusBar.blockDetails.map((detail: StatusBlockDetail, idx: number) => {
                                    const isIdle = detail.rate === -1
                                    // R-485:与 ServiceHealthCard 热力图保持一致的 hover 信息——
                                    // 时段 + 成功/失败计数 + 该格 token 量,无请求时只显示
                                    // 时段,避免 "0/0 100%" 之类视觉噪声
                                    const rangeStr = `${formatDateTime(
                                        new Date(detail.startTime),
                                        i18n.language
                                    )} – ${formatDateTime(new Date(detail.endTime), i18n.language)}`
                                    const tooltip = isIdle
                                        ? `${rangeStr}\n${t('credentials.status_block_idle', {
                                              defaultValue: 'No requests',
                                          })}`
                                        : `${rangeStr}\n${t('common.success')}: ${detail.success}  ${t(
                                              'common.failure'
                                          )}: ${detail.failure}\n${t('credentials.status_block_tokens', {
                                              defaultValue: 'Tokens',
                                          })}: ${detail.totalTokens}`
                                    return (
                                        <div key={idx} className={styles.statusBlockWrapper}>
                                            <button
                                                type="button"
                                                aria-label={rangeStr}
                                                aria-expanded={activeStatusBucket === idx}
                                                aria-controls={`${statusBucketId}-${idx}`}
                                                aria-describedby={`${statusBucketId}-${idx}`}
                                                onFocus={event => {
                                                    if (event.currentTarget.matches(':focus-visible')) {
                                                        setActiveStatusBucket(idx)
                                                    }
                                                }}
                                                onPointerEnter={event => {
                                                    if (event.pointerType === 'mouse') {
                                                        setActiveStatusBucket(idx)
                                                    }
                                                }}
                                                onClick={() =>
                                                    setActiveStatusBucket(current => (current === idx ? null : idx))
                                                }
                                                className={`${styles.statusBlock} ${
                                                    isIdle ? styles.statusBlockIdle : ''
                                                }`}
                                                style={
                                                    isIdle ? undefined : { backgroundColor: rateToColor(detail.rate) }
                                                }
                                            />
                                            <div
                                                id={`${statusBucketId}-${idx}`}
                                                role="tooltip"
                                                className={styles.statusBucketDetails}
                                                hidden={activeStatusBucket !== idx}
                                            >
                                                {tooltip}
                                            </div>
                                        </div>
                                    )
                                })}
                            </div>
                            <span className={`${styles.statusRate} ${statusRateClass(statusBar.successRate)}`}>
                                {statusBar.totalSuccess > 0 || statusBar.totalFailure > 0
                                    ? `${statusBar.successRate.toFixed(1)}%`
                                    : '--'}
                            </span>
                        </div>
                    )}
                </div>
            )}

            {/* Quota section */}
            {showQuotaSection && (
                <div className={styles.quotaSection}>
                    <div className={styles.quotaHeader}>
                        <span className={styles.sectionLabel}>
                            {t('credentials.quota_section_title', { defaultValue: '配额信息' })}
                        </span>
                    </div>
                    {quotaCapability ? (
                        <div className={styles.quotaUnsupported}>{quotaCapabilityLabel(quotaCapability, t)}</div>
                    ) : (
                        <>
                            {quotaStatus === 'banned' && (
                                <div className={styles.quotaStatusBanned}>
                                    <span className={styles.quotaStatusTitle}>
                                        {t('credentials.quota_status_banned', { defaultValue: 'Account banned' })}
                                    </span>
                                    <span className={styles.quotaStatusReason}>
                                        {quotaErrorText ||
                                            t('credentials.quota_status_banned_reason', {
                                                defaultValue:
                                                    'Backend reported this account as unavailable ' +
                                                    'for quota refresh',
                                            })}
                                    </span>
                                </div>
                            )}
                            {refreshState?.status === 'quota_exceeded' && (
                                <div className={styles.quotaStatusExceeded}>
                                    <span className={styles.quotaStatusTitle}>
                                        {t('credentials.quota_status_exceeded', { defaultValue: 'Quota exceeded' })}
                                    </span>
                                    <span className={styles.quotaStatusReason}>
                                        {quotaErrorText ||
                                            t('credentials.quota_status_exceeded_reason', {
                                                defaultValue:
                                                    'Backend reported HTTP 402 or an equivalent ' +
                                                    'quota exhaustion signal',
                                            })}
                                    </span>
                                </div>
                            )}
                            {quotaStatus === 'error' && !quotaError && !antigravityVerification && (
                                <div className={styles.quotaStatusError}>
                                    {t('credentials.quota_status_error', { defaultValue: 'Refresh failed' })}
                                </div>
                            )}
                            {antigravityVerification && (
                                <div className={styles.quotaError} role="status">
                                    {t('antigravity_quota.account_verification_required', {
                                        defaultValue: 'Antigravity requires account verification.',
                                    })}
                                    {antigravityVerification.url === ANTIGRAVITY_VERIFICATION_URL &&
                                        !disableControls && (
                                            <>
                                                {' '}
                                                <a
                                                    href={ANTIGRAVITY_VERIFICATION_URL}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                >
                                                    {t('antigravity_quota.verify_google_account', {
                                                        defaultValue: 'Verify Google account',
                                                    })}
                                                </a>
                                            </>
                                        )}
                                </div>
                            )}
                            {showFreshnessNotice && (
                                <div
                                    className={`${styles.quotaFreshnessNotice} ${
                                        quotaFreshness === 'outdated' ? styles.quotaFreshnessOutdated : ''
                                    }`}
                                    role="status"
                                >
                                    <span className={styles.quotaFreshnessTitle}>
                                        {quotaObservationWarning || freshnessLabel}
                                    </span>
                                    {quotaObservationWarning && freshnessLabel && (
                                        <span className={styles.quotaFreshnessDetail}>{freshnessLabel}</span>
                                    )}
                                    {quotaErrorText && (
                                        <span className={styles.quotaFreshnessDetail}>{quotaErrorText}</span>
                                    )}
                                </div>
                            )}
                            {quotaLoading && (
                                <div className={styles.quotaLoading} role="status">
                                    {hasQuotaItems || quotaSuccessfulEmpty
                                        ? t('credentials.quota_updating_cached', {
                                              defaultValue: '正在刷新，暂时显示上次结果',
                                          })
                                        : t('common.loading')}
                                </div>
                            )}
                            {showQuotaError && (
                                <div className={styles.quotaError} title={quotaErrorText}>
                                    {quotaErrorText}
                                </div>
                            )}
                            {quotaMetadata?.missingGeminiWindows?.map(period => (
                                <span className={styles.quotaDetail} key={period}>
                                    {t('quota_tools.gemini_missing', {
                                        period:
                                            period === '5h'
                                                ? t('credentials.quota_window_five_hour')
                                                : t('credentials.quota_window_weekly'),
                                    })}
                                </span>
                            ))}
                            {quotaSummary && quotaSummary.length > 0 && (
                                <div className={styles.fields}>
                                    {quotaSummary.map(field => (
                                        <div key={field.id} className={styles.field}>
                                            <span
                                                className={styles.fieldLabel}
                                                title={field.description}
                                                tabIndex={field.description ? 0 : undefined}
                                                aria-label={
                                                    field.description
                                                        ? `${field.label}: ${field.description}`
                                                        : undefined
                                                }
                                            >
                                                {field.label}
                                            </span>
                                            <span className={styles.fieldValue} title={field.value}>
                                                {field.value}
                                            </span>
                                        </div>
                                    ))}
                                </div>
                            )}
                            {hasQuotaItems ? (
                                quotaItems?.map(item => {
                                    const trend = quotaWindowTrend(quotaMetadata, item.id, quotaNowMs)
                                    const resetDisplay = trend?.idle
                                        ? null
                                        : buildResetDisplay(
                                              item.resetLabel,
                                              item.resetAtMs,
                                              quotaNowMs,
                                              i18n.resolvedLanguage
                                          )
                                    const projectedProgress = projectQuotaProgress(
                                        item.percent,
                                        item.resetAtMs,
                                        quotaNowMs
                                    )
                                    const displayPercent = projectedProgress.percent
                                    const urgent = item.id === urgentRowId
                                    return (
                                        <div
                                            key={item.id}
                                            className={styles.quotaRow}
                                            title={
                                                urgent
                                                    ? t('credentials.quota_soonest_recovery_hint', {
                                                          defaultValue:
                                                              'This limit recovers first ' + 'within the next hour',
                                                      })
                                                    : undefined
                                            }
                                        >
                                            <div className={styles.quotaRowHeader}>
                                                <span className={styles.quotaModel}>
                                                    <span>{item.model}</span>
                                                    {trend?.low && !stale && (
                                                        <span className={styles.quotaUrgentMarker}>
                                                            {t('quota_tools.low')}
                                                        </span>
                                                    )}
                                                    {trend?.recovered && !stale && (
                                                        <span className={styles.quotaDetail}>
                                                            {t('quota_tools.recovered')}
                                                        </span>
                                                    )}
                                                    {trend?.pace !== undefined && !stale && (
                                                        <span className={styles.quotaDetail}>
                                                            {t('quota_tools.pace', {
                                                                value: Number(trend.pace.toPrecision(2)),
                                                            })}
                                                        </span>
                                                    )}
                                                    {item.detail && (
                                                        <span className={styles.quotaDetail}>{item.detail}</span>
                                                    )}
                                                </span>
                                                <span className={styles.quotaMeta}>
                                                    {displayPercent !== null && (
                                                        <span className={styles.quotaPercent}>
                                                            {t('credentials.quota_remaining_value', {
                                                                percent: Number(
                                                                    displayPercent.toFixed(item.percentDigits ?? 0)
                                                                ),
                                                                defaultValue: '{{percent}}% remaining',
                                                            })}
                                                        </span>
                                                    )}
                                                    {item.showReset !== false &&
                                                        (resetDisplay ? (
                                                            <span className={styles.quotaReset}>
                                                                <span>
                                                                    {t('credentials.quota_reset_value', {
                                                                        value: resetDisplay.absolute,
                                                                        defaultValue: 'Renewal time {{value}}',
                                                                    })}
                                                                </span>
                                                                {resetDisplay.relative && !stale && (
                                                                    <span
                                                                        className={
                                                                            urgent
                                                                                ? styles.quotaResetRelativeSoon
                                                                                : styles.quotaResetRelative
                                                                        }
                                                                    >
                                                                        {resetDisplay.relative}
                                                                    </span>
                                                                )}
                                                                {urgent && (
                                                                    <span className={styles.quotaUrgentMarker}>
                                                                        {t('credentials.quota_soonest_recovery', {
                                                                            defaultValue: 'Soonest recovery',
                                                                        })}
                                                                    </span>
                                                                )}
                                                            </span>
                                                        ) : (
                                                            <span className={styles.quotaReset}>
                                                                {trend?.idle
                                                                    ? t('quota_tools.idle')
                                                                    : t('credentials.quota_reset_unknown', {
                                                                          defaultValue: 'Renewal time -',
                                                                      })}
                                                            </span>
                                                        ))}
                                                </span>
                                            </div>
                                            {trend && hasHistory && (
                                                <details className={styles.quotaHistory}>
                                                    <summary>{t('quota_tools.history')}</summary>
                                                    {history.map(point => {
                                                        const reading = point.windows[trend.key]
                                                        return (
                                                            <div key={point.at}>
                                                                <time dateTime={point.at}>
                                                                    {formatDateTime(new Date(point.at), i18n.language)}
                                                                </time>
                                                                <span>
                                                                    {reading
                                                                        ? `${Number(reading.remaining.toFixed(2))}%`
                                                                        : '—'}
                                                                </span>
                                                            </div>
                                                        )
                                                    })}
                                                </details>
                                            )}
                                            {displayPercent !== null && (
                                                <div className={styles.quotaBar}>
                                                    <div
                                                        className={
                                                            `${styles.quotaBarFill} ` + quotaBarClass(displayPercent)
                                                        }
                                                        style={{
                                                            width: `${Math.min(displayPercent, 100)}%`,
                                                        }}
                                                    />
                                                </div>
                                            )}
                                        </div>
                                    )
                                })
                            ) : quotaSummary?.length ? null : quotaSuccessfulEmpty ? (
                                <div className={styles.quotaEmpty} role="status">
                                    {t('credentials.quota_successful_empty', {
                                        defaultValue: '上游已确认当前没有配额数据',
                                    })}
                                </div>
                            ) : (
                                renderQuotaHint()
                            )}
                        </>
                    )}
                </div>
            )}

            {refreshState && (
                <div className={styles.refreshSection}>
                    <div className={styles.refreshMetaGroup}>
                        {Number.isFinite(successAt) && (
                            <span className={styles.refreshMetaLine}>
                                <span className={styles.refreshMetaLabel}>{t('quota_tools.last_success')}</span>
                                <span className={styles.refreshTime}>
                                    {formatDateTime(new Date(successAt), i18n.language)}
                                </span>
                                {stale && <span className={styles.refreshResult}>{t('quota_tools.stale')}</span>}
                            </span>
                        )}
                        <span className={styles.refreshMetaLine}>
                            {refreshState.lastRefreshTime ? (
                                <span className={styles.refreshMetaItem}>
                                    <span className={styles.refreshMetaLabel}>
                                        {quotaMetadata
                                            ? t('quota_tools.last_attempt')
                                            : t('credentials.last_refresh_at', { defaultValue: 'Last refresh' })}
                                    </span>
                                    <span className={styles.refreshTime}>
                                        {formatDateTime(refreshState.lastRefreshTime, i18n.language)}
                                    </span>
                                </span>
                            ) : null}
                            {refreshResultLabel ? (
                                <span className={styles.refreshResult}>{refreshResultLabel}</span>
                            ) : null}
                        </span>
                        <span className={styles.refreshMetaLine}>
                            {refreshState.isRefreshing && (
                                <span className={`${styles.refreshMetaItem} ${styles.refreshingHint}`}>
                                    {t('credentials.refreshing', { defaultValue: 'Refreshing...' })}
                                </span>
                            )}
                            {autoRefreshOff && (
                                <span className={`${styles.refreshMetaItem} ${styles.refreshHint}`}>
                                    {t('credentials.auto_refresh_off', { defaultValue: 'Auto-refresh off' })}
                                </span>
                            )}
                            {!nextRefreshTime && queryRetryAt > sharedNowMs && (
                                <span className={styles.refreshMetaItem}>
                                    <span className={styles.refreshMetaLabel}>{t('quota_tools.retry_at')}</span>
                                    <span className={styles.refreshNext}>
                                        {formatDateTime(new Date(queryRetryAt), i18n.language)}
                                    </span>
                                </span>
                            )}
                            {nextRefreshTime && (
                                <span className={styles.refreshMetaItem}>
                                    <span className={styles.refreshMetaLabel}>
                                        {t('credentials.next_refresh_at', { defaultValue: 'Next refresh' })}
                                    </span>
                                    <span className={styles.refreshNext}>
                                        {formatDateTime(nextRefreshTime, i18n.language)}
                                    </span>
                                </span>
                            )}
                        </span>
                    </div>
                </div>
            )}

            {/* Actions: toggle + buttons (edit, download, refresh, delete) */}
            <div className={styles.actions}>
                {onToggle && (
                    <ToggleSwitch
                        checked={!disabled}
                        disabled={disableControls}
                        onChange={onToggle}
                        ariaLabel={t('credentials.card_toggle', { name: controlLabel })}
                    />
                )}
                <div className={styles.buttons}>
                    {credentialActions}
                    {onEdit && (
                        <Button
                            id={editButtonId}
                            variant="secondary"
                            size="sm"
                            className={styles.iconButton}
                            onClick={onEdit}
                            disabled={disableControls}
                            title={t(runtimeOnly ? 'common.view' : 'common.edit')}
                            aria-label={`${t(runtimeOnly ? 'common.view' : 'common.edit')}: ${controlLabel}`}
                        >
                            <IconPencil size={CREDENTIAL_ACTION_ICON_SIZE} />
                        </Button>
                    )}
                    {onModels && (
                        <Button
                            variant="secondary"
                            size="sm"
                            className={styles.iconButton}
                            onClick={onModels}
                            disabled={disableControls}
                            title={t('auth_files.models_button')}
                            aria-label={`${t('auth_files.models_button')}: ${controlLabel}`}
                        >
                            <IconBot size={CREDENTIAL_ACTION_ICON_SIZE} />
                        </Button>
                    )}
                    {refreshState && (
                        <Button
                            variant="secondary"
                            size="sm"
                            onClick={refreshState.onRefresh}
                            disabled={disableControls || refreshState.disabled || quotaActionBusy}
                            title={
                                refreshState.isRefreshing
                                    ? t('credentials.refreshing', { defaultValue: 'Refreshing...' })
                                    : t('auth_files.quota_refresh_hint', {
                                          defaultValue: 'Refresh quota for this credential only',
                                      })
                            }
                            aria-label={t('auth_files.quota_refresh_hint', {
                                defaultValue: 'Refresh quota for this credential only',
                            })}
                            className={
                                refreshState.isRefreshing
                                    ? `${styles.iconButton} ${styles.spinning}`
                                    : styles.iconButton
                            }
                        >
                            <IconRefreshCw size={CREDENTIAL_ACTION_ICON_SIZE} />
                        </Button>
                    )}
                    {onDownload && !runtimeOnly && (
                        <Button
                            variant="secondary"
                            size="sm"
                            className={styles.iconButton}
                            onClick={onDownload}
                            disabled={disableControls}
                            title={t('auth_files.download_button')}
                        >
                            <IconDownload size={CREDENTIAL_ACTION_ICON_SIZE} />
                        </Button>
                    )}
                    {onDelete && !runtimeOnly && (
                        <Button
                            variant="danger"
                            size="sm"
                            className={styles.iconButton}
                            onClick={onDelete}
                            disabled={disableControls}
                            title={t('common.delete')}
                        >
                            <IconTrash2 size={CREDENTIAL_ACTION_ICON_SIZE} />
                        </Button>
                    )}
                </div>
            </div>
            {quotaResetState && (
                <div className={styles.resetAction}>
                    {!quotaResetState.label && <span>{t('quota_tools.reset_cost')}</span>}
                    <Button
                        variant="secondary"
                        size="sm"
                        className={quotaResetState.label ? '' : styles.iconButton}
                        onClick={quotaResetState.onReset}
                        loading={quotaResetState.isResetting}
                        disabled={disableControls || quotaResetState.disabled || refreshState?.isRefreshing}
                        title={quotaResetState.title}
                        aria-label={quotaResetState.label ?? t('auth_files.quota_reset_codex_title')}
                    >
                        {quotaResetState.isResetting ? null : <IconTimer size={CREDENTIAL_ACTION_ICON_SIZE} />}
                        {quotaResetState.label}
                    </Button>
                </div>
            )}
        </div>
    )
}

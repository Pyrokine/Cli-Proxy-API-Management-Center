import iconClaude from '@/assets/icons/claude.svg'
import iconDeepseek from '@/assets/icons/deepseek.svg'
import iconGemini from '@/assets/icons/gemini.svg'
import iconGlm from '@/assets/icons/glm.svg'
import iconGrokDark from '@/assets/icons/grok-dark.svg'
import iconGrok from '@/assets/icons/grok.svg'
import iconKimiDark from '@/assets/icons/kimi-dark.svg'
import iconKimiLight from '@/assets/icons/kimi-light.svg'
import iconMeta from '@/assets/icons/meta.svg'
import iconMinimax from '@/assets/icons/minimax.svg'
import iconOpenaiDark from '@/assets/icons/openai-dark.svg'
import iconOpenaiLight from '@/assets/icons/openai-light.svg'
import iconQwen from '@/assets/icons/qwen.svg'
import { INLINE_LOGO_JPEG } from '@/assets/logoInline'
import { usePageTransitionLayer } from '@/components/common/PageTransitionLayer'
import { Sheet, type SheetColumn } from '@/components/common/Sheet'
import { VersionHistoryModal } from '@/components/system/VersionHistoryModal'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { IconBookOpen, IconCode, IconCopy, IconExternalLink, IconGithub, IconSearch } from '@/components/ui/icons'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { UsageStorageStatus } from '@/components/usage/UsageRetentionCard'
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh'
import { versionApi } from '@/services/api'
import { apiClient } from '@/services/api/client'
import {
    modelCatalogApi,
    type ModelCatalogRefreshMeta,
    type ModelCatalogRefreshResponse,
    type ModelCatalogRefreshResult,
    type ModelCatalogSource,
    readCatalogRefreshResults,
} from '@/services/api/modelCatalog'
import {
    type BannedIPEntry,
    type RateLimitEventEntry,
    rateLimitsApi,
    type RateLimitStatusResponse,
    type RateLimitUnbanResult,
} from '@/services/api/rateLimits'
import { type Release, releasesApi } from '@/services/api/releases'
import { useAuthStore, useConfigStore, useModelsStore, useNotificationStore, useThemeStore } from '@/stores'
import type { ApiError } from '@/types/api'
import { copyToClipboard } from '@/utils/clipboard'
import { formatDateTime } from '@/utils/format'
import { getErrorMessage } from '@/utils/helpers'
import { compareLooseSemver, parseLooseSemver } from '@/utils/looseSemver'
import { classifyModels, getLocalizedOtherLabel } from '@/utils/models'
import { filterProviderDiscoveryModels } from '@/utils/providerModels'
import { redactSensitiveText } from '@/utils/redaction'
import { safeExternalUrl } from '@/utils/validation'
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import styles from './SystemPage.module.scss'

const MODEL_CATEGORY_ICONS: Record<string, string | { light: string; dark: string }> = {
    gpt: { light: iconOpenaiLight, dark: iconOpenaiDark },
    claude: iconClaude,
    meta: iconMeta,
    gemini: iconGemini,
    qwen: iconQwen,
    kimi: { light: iconKimiLight, dark: iconKimiDark },
    glm: iconGlm,
    grok: { light: iconGrok, dark: iconGrokDark },
    deepseek: iconDeepseek,
    minimax: iconMinimax,
}

const CATALOG_SOURCE_LABELS = {
    catalog: ['system_info.catalog_source_general', 'Main model catalog'],
    'codex-catalog': ['system_info.catalog_source_codex', 'Codex client catalog'],
    'devin-catalog': ['system_info.catalog_source_devin', 'Devin model catalog'],
} as const

const DEFAULT_UPDATE_CHECK_INTERVAL_MINUTES = 180
const MIN_UPDATE_CHECK_INTERVAL_MINUTES = 30

type VersionCheckTarget = 'panel' | 'cpa'

interface VersionCheck {
    generation: number
    checkedAt: number
    version?: string
    publishedAt?: string
    compatibleRelease?: Pick<Release, 'tag_name'> | null
    error?: string
}

const compareVersions = (latest?: string | null, current?: string | null) => {
    const latestParts = parseLooseSemver(latest ?? '')
    const currentParts = parseLooseSemver(current ?? '')
    if (!latestParts || !currentParts) {
        return null
    }
    return compareLooseSemver(latestParts, currentParts)
}

export function SystemPage() {
    const { t, i18n } = useTranslation()

    const showNotification = useNotificationStore(state => state.showNotification)
    const showConfirmation = useNotificationStore(state => state.showConfirmation)

    const addPersistentNotification = useNotificationStore(s => s.addPersistentNotification)

    const resolvedTheme = useThemeStore(state => state.resolvedTheme)

    const transitionLayer = usePageTransitionLayer()

    const pageLayerStatus = transitionLayer?.status ?? 'current'

    const auth = {
        apiBase: useAuthStore(state => state.apiBase),
        connectionStatus: useAuthStore(state => state.connectionStatus),
        serverVersion: useAuthStore(state => state.serverVersion),
        serverMinPanelVersion: useAuthStore(state => state.serverMinPanelVersion),
        serverBuildDate: useAuthStore(state => state.serverBuildDate),
        serverFeatures: useAuthStore(state => state.serverFeatures),
        logout: useAuthStore(state => state.logout),
    }
    const refreshServerVersion = useAuthStore(state => state.refreshServerVersion)
    const authGeneration = useAuthStore(() => apiClient.getAuthGeneration())
    const pageReadScope = useRef<AbortController | null>(null)

    const config = useConfigStore(state => state.config)

    const fetchConfig = useConfigStore(state => state.fetchConfig)

    const models = useModelsStore(state => state.runtimeModels)

    const modelsLoading = useModelsStore(state => state.runtimeLoading)

    const modelsError = useModelsStore(state => state.runtimeError)

    const fetchRuntimeModelsFromStore = useModelsStore(state => state.fetchRuntimeModels)

    const modelsCache = useModelsStore(state => state.runtimeCache)

    const displayedModels = modelsError && modelsCache?.apiBase === auth.apiBase ? modelsCache.data : models

    const [modelsCachePreference, setModelsCachePreference] = useState(() => {
        try {
            return { value: localStorage.getItem('cpa-models-cache-expiry') || '30000', error: '' }
        } catch (error: unknown) {
            return { value: '30000', error: getErrorMessage(error) }
        }
    })

    const changeModelsCacheExpiry = (value: string) => {
        try {
            localStorage.setItem('cpa-models-cache-expiry', value)
            setModelsCachePreference({ value, error: '' })
            window.location.reload()
        } catch (error: unknown) {
            setModelsCachePreference(current => ({ ...current, error: getErrorMessage(error) }))
        }
    }

    const [modelStatus, setModelStatus] = useState<{
        type: 'success' | 'warning' | 'error' | 'muted'
        message: string
    }>()

    const [modelRequestLoading, setModelRequestLoading] = useState(false)

    const [checkingVersion, setCheckingVersion] = useState<Partial<Record<VersionCheckTarget, number>>>({})

    const [versionHistoryTarget, setVersionHistoryTarget] = useState<VersionCheckTarget | null>(null)

    const [versionChecks, setVersionChecks] = useState<Partial<Record<VersionCheckTarget, VersionCheck>>>({})

    const [catalogMeta, setCatalogMeta] = useState<ModelCatalogRefreshMeta | null>(null)

    const [catalogMetaError, setCatalogMetaError] = useState<string | null>(null)
    const [catalogRefreshResults, setCatalogRefreshResults] = useState<{
        generation: number
        results: ModelCatalogRefreshResult[]
    } | null>(null)
    const displayedCatalogRefreshResults =
        catalogRefreshResults?.generation === authGeneration ? catalogRefreshResults.results : []
    const catalogSourceLabel = useCallback(
        (source: ModelCatalogSource) => {
            const [key, defaultValue] = CATALOG_SOURCE_LABELS[source]
            return t(key, { defaultValue })
        },
        [t]
    )

    const [catalogRefreshing, setCatalogRefreshing] = useState(false)
    const catalogRequest = useRef(0)
    const catalogInFlight = useRef<number | null>(null)
    const [serverIdentity, setServerIdentity] = useState<{
        generation: number
        id: string
        persistent: boolean
    } | null>(null)
    const [serverIdentityError, setServerIdentityError] = useState<number | null>(null)
    const serverIdentityRequest = useRef(0)
    const displayedServerIdentity = serverIdentity?.generation === authGeneration ? serverIdentity : null

    const [bannedIPs, setBannedIPs] = useState<BannedIPEntry[]>([])

    const [rateLimitEvents, setRateLimitEvents] = useState<RateLimitEventEntry[]>([])

    const [rateLimitLoading, setRateLimitLoading] = useState(false)

    const [rateLimitLoadState, setRateLimitLoadState] = useState<'loading' | 'loaded' | 'unavailable'>('loading')

    const [rateLimitStale, setRateLimitStale] = useState(false)

    const [rateLimitError, setRateLimitError] = useState('')

    const [rateLimitClientIP, setRateLimitClientIP] = useState('')

    const [rateLimitClientSource, setRateLimitClientSource] = useState('')

    const [rateLimitPersistenceAvailable, setRateLimitPersistenceAvailable] = useState<boolean | null>(null)

    const [unbanning, setUnbanning] = useState<{ ip: string; generation: number } | null>(null)

    const modelsRequestGeneration = useRef(0)

    const versionCheckInFlight = useRef<
        Partial<
            Record<
                VersionCheckTarget,
                {
                    generation: number
                    request: Promise<void>
                }
            >
        >
    >({})

    const notifiedRateLimitEventKeys = useRef<Set<string>>(new Set())

    const rateLimitLoaded = useRef(false)
    const rateLimitRequest = useRef(0)

    const invalidateModelsRequest = useCallback(() => {
        ++modelsRequestGeneration.current
    }, [])

    const otherLabel = useMemo(() => getLocalizedOtherLabel(t), [t])

    const [modelSearch, setModelSearch] = useState('')
    const filteredModels = useMemo(
        () => filterProviderDiscoveryModels(displayedModels, modelSearch),
        [displayedModels, modelSearch]
    )
    const groupedModels = useMemo(
        () => classifyModels(filteredModels, { otherLabel, t }),
        [filteredModels, otherLabel, t]
    )
    const connectionAddress = useMemo(() => {
        const address = safeExternalUrl(auth.apiBase)
        if (!address) {
            return ''
        }
        const url = new URL(address)
        return redactSensitiveText(`${url.origin}${url.pathname}`).replace(/\/$/, '')
    }, [auth.apiBase])
    const copyValue = async (value: string) => {
        const copied = await copyToClipboard(value)
        if (authGeneration === apiClient.getAuthGeneration()) {
            showNotification(t(copied ? 'common.copied' : 'notification.copy_failed'), copied ? 'success' : 'error')
        }
    }

    const catalogSources = useMemo(() => {
        if (!catalogMeta) {
            return []
        }
        return Array.from(
            new Set([catalogMeta.source, ...catalogMeta.sources].filter(source => source !== 'embed' && source.trim()))
        )
    }, [catalogMeta])

    const renderCatalogSources = (sources: string[]) => {
        if (sources.length === 0) {
            return '-'
        }
        return sources.map((source, index) => {
            const sourceURL = safeExternalUrl(source)
            return (
                <span key={source}>
                    {index > 0 && ', '}
                    {sourceURL ? (
                        <a
                            href={sourceURL}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={styles.inlineSourceLink}
                        >
                            {source}
                        </a>
                    ) : (
                        source
                    )}
                </span>
            )
        })
    }

    const appVersion = __APP_VERSION__ || t('system_info.version_unknown')

    const apiVersion = auth.serverVersion || t('system_info.version_unknown')

    const requiredPanelVersion = auth.serverMinPanelVersion || '-'

    const panelBuildTime = __BUILD_TIME__ ? formatDateTime(__BUILD_TIME__, i18n.language) : '-'

    const serverBuildTime = auth.serverBuildDate ? formatDateTime(auth.serverBuildDate, i18n.language) : '-'

    const panelCheck = versionChecks.panel?.generation === authGeneration ? versionChecks.panel : undefined
    const cpaCheck = versionChecks.cpa?.generation === authGeneration ? versionChecks.cpa : undefined
    const compatiblePanel = panelCheck?.compatibleRelease

    const releaseStatus = (check: VersionCheck | undefined, currentVersion: string) => {
        if (check?.error) {
            return t('system_info.version_check_error')
        }
        return compareVersions(check?.version, currentVersion) === 0
            ? t('system_info.latest_remote_current')
            : (check?.version ?? '-')
    }

    const remoteManagement = config?.remoteManagement

    const remoteManagementLoaded = config !== null

    const panelRepository =
        remoteManagement?.panelGithubRepository || 'https://github.com/Pyrokine/Cli-Proxy-API-Management-Center'

    const cpaRepository = remoteManagement?.cpaGithubRepository || 'https://github.com/Pyrokine/CLIProxyAPI'

    const autoCheckUpdateEnabled = remoteManagementLoaded ? (remoteManagement?.autoCheckUpdate ?? false) : null

    const autoUpdatePanelEnabled = remoteManagementLoaded ? (remoteManagement?.autoUpdatePanel ?? true) : null

    const autoUpdateCPAEnabled = remoteManagementLoaded ? (remoteManagement?.autoUpdateCPA ?? false) : null

    const configuredCheckInterval = remoteManagement?.checkInterval
    const checkIntervalMinutes =
        typeof configuredCheckInterval === 'number' && configuredCheckInterval >= MIN_UPDATE_CHECK_INTERVAL_MINUTES
            ? configuredCheckInterval
            : DEFAULT_UPDATE_CHECK_INTERVAL_MINUTES
    const autoCheckIntervalMinutes = remoteManagementLoaded ? checkIntervalMinutes : null

    const autoCheckIntervalLabel =
        autoCheckIntervalMinutes === null
            ? t('common.not_set')
            : t('system_info.check_interval_minutes', { count: autoCheckIntervalMinutes })

    const getIconForCategory = (categoryId: string): string | null => {
        const iconEntry = MODEL_CATEGORY_ICONS[categoryId]
        if (!iconEntry) {
            return null
        }
        if (typeof iconEntry === 'string') {
            return iconEntry
        }
        return resolvedTheme === 'dark' ? iconEntry.dark : iconEntry.light
    }

    const fetchRuntimeModels = useCallback(
        async ({
            forceRefresh = false,
            notify = forceRefresh,
            signal,
        }: {
            forceRefresh?: boolean
            notify?: boolean
            signal?: AbortSignal
        } = {}): Promise<string | undefined> => {
            ++modelsRequestGeneration.current
            const requestGeneration = modelsRequestGeneration.current
            const isCurrent = () =>
                !signal?.aborted &&
                requestGeneration === modelsRequestGeneration.current &&
                authGeneration === apiClient.getAuthGeneration()
            if (pageLayerStatus !== 'current' || !isCurrent()) {
                return undefined
            }
            if (auth.connectionStatus !== 'connected') {
                setModelRequestLoading(false)
                setModelStatus({
                    type: 'warning',
                    message: t('notification.connection_required'),
                })
                return undefined
            }

            if (!auth.apiBase) {
                setModelRequestLoading(false)
                showNotification(t('notification.connection_required'), 'warning')
                return undefined
            }

            setModelRequestLoading(true)
            setModelStatus({ type: 'muted', message: t('system_info.models_loading') })
            try {
                const list = await fetchRuntimeModelsFromStore(auth.apiBase, forceRefresh)
                if (!isCurrent()) {
                    return undefined
                }
                const hasModels = list.length > 0
                setModelStatus({
                    type: hasModels ? 'success' : 'warning',
                    message: hasModels
                        ? t('system_info.models_count', { count: list.length })
                        : t('system_info.models_empty'),
                })
                if (notify && hasModels) {
                    addPersistentNotification(
                        t('system_info.models_count', { count: list.length }),
                        'success',
                        'model-update'
                    )
                }
            } catch (err: unknown) {
                if (!isCurrent()) {
                    return undefined
                }
                const message = redactSensitiveText(getErrorMessage(err))
                const suffix = message ? `: ${message}` : ''
                const text = `${t('system_info.models_error')}${suffix}`
                setModelStatus({ type: 'error', message: text })
                if (notify) {
                    addPersistentNotification(text, 'error', 'model-update')
                }
                return text
            } finally {
                if (isCurrent()) {
                    setModelRequestLoading(false)
                }
            }
            return undefined
        },
        [
            addPersistentNotification,
            auth.apiBase,
            auth.connectionStatus,
            authGeneration,
            fetchRuntimeModelsFromStore,
            pageLayerStatus,
            showNotification,
            t,
        ]
    )

    const fetchRateLimitStatus = useCallback(
        async (readback?: RateLimitStatusResponse, signal?: AbortSignal): Promise<string | undefined> => {
            ++rateLimitRequest.current
            const request = rateLimitRequest.current
            const isCurrent = () =>
                !signal?.aborted &&
                request === rateLimitRequest.current &&
                authGeneration === apiClient.getAuthGeneration()
            if (!isCurrent()) {
                return undefined
            }
            setRateLimitLoading(true)
            if (!rateLimitLoaded.current) {
                setRateLimitLoadState('loading')
            }
            try {
                const data = readback ?? (await rateLimitsApi.getStatus())
                if (!isCurrent()) {
                    return undefined
                }
                const nextBanned = data.banned_ips ?? []
                const nextEvents =
                    data.rate_limit_events ??
                    (data.unban_history ?? []).map(entry => ({
                        type: 'manual_unban' as const,
                        ip: entry.ip,
                        occurred_at: entry.unbanned_at,
                        banned_until: entry.banned_until,
                        ban_count: entry.ban_count,
                    }))
                const maxNoticesPerKind = 5
                nextBanned
                    .map(entry => ({ entry, key: `security:ip-banned:${entry.ip}:${entry.banned_until}` }))
                    .filter(({ key }) => !notifiedRateLimitEventKeys.current.has(key))
                    .slice(0, maxNoticesPerKind)
                    .forEach(({ entry, key }) => {
                        notifiedRateLimitEventKeys.current.add(key)
                        addPersistentNotification(
                            t('notifications.security_ip_banned_notice', {
                                ip: entry.ip,
                                count: entry.ban_count,
                                defaultValue: '管理登录来源 {{ip}} 已被临时限制，累计 {{count}} 次触发限制',
                            }),
                            'warning',
                            'security',
                            { dedupeKey: key }
                        )
                    })
                nextEvents
                    .filter(entry => entry.type !== 'ban_started')
                    .map(entry => ({
                        entry,
                        key: `security:ip-unbanned:${entry.type}:${entry.ip}:${entry.occurred_at}`,
                    }))
                    .filter(({ key }) => !notifiedRateLimitEventKeys.current.has(key))
                    .slice(0, maxNoticesPerKind)
                    .forEach(({ entry, key }) => {
                        notifiedRateLimitEventKeys.current.add(key)
                        addPersistentNotification(
                            t('notifications.security_ip_unbanned_notice', {
                                ip: entry.ip,
                                defaultValue: '管理登录来源 {{ip}} 已解除限制',
                            }),
                            'info',
                            'security',
                            { dedupeKey: key }
                        )
                    })
                setBannedIPs(nextBanned)
                setRateLimitEvents(nextEvents)
                setRateLimitClientIP(data.client_ip ?? '')
                setRateLimitClientSource(data.client_ip_source ?? '')
                setRateLimitPersistenceAvailable(data.rate_limit_persistence_available ?? null)
                setRateLimitLoadState('loaded')
                setRateLimitStale(false)
                setRateLimitError('')
                rateLimitLoaded.current = true
            } catch (error: unknown) {
                if (isCurrent()) {
                    setRateLimitError(getErrorMessage(error))
                    setRateLimitStale(rateLimitLoaded.current)
                    setRateLimitLoadState(rateLimitLoaded.current ? 'loaded' : 'unavailable')
                    const message = t('system_info.rate_limit_refresh_failed')
                    if (!signal) {
                        showNotification(message, 'error')
                    }
                    return message
                }
            } finally {
                if (isCurrent()) {
                    setRateLimitLoading(false)
                }
            }
            return undefined
        },
        [addPersistentNotification, authGeneration, showNotification, t]
    )

    const handleUnban = useCallback(
        (ip: string) => {
            showConfirmation({
                title: t('system_info.rate_limit_unban'),
                message: t('system_info.rate_limit_unban_confirm'),
                confirmText: t('common.confirm'),
                onConfirm: async () => {
                    const isCurrent = () => authGeneration === apiClient.getAuthGeneration()
                    if (!isCurrent()) {
                        return
                    }
                    setUnbanning({ ip, generation: authGeneration })
                    let readback: RateLimitStatusResponse | undefined
                    let result: RateLimitUnbanResult | undefined
                    let failure: { error: unknown; mutation?: ApiError['mutation'] } | undefined
                    try {
                        result = await rateLimitsApi.unban(ip, status => {
                            readback = status
                        })
                    } catch (err: unknown) {
                        const response = err as ApiError | null
                        failure = { error: err, mutation: response?.mutation }
                        result = response?.data as RateLimitUnbanResult | undefined
                    } finally {
                        if (isCurrent()) {
                            setUnbanning(null)
                        }
                    }
                    if (!isCurrent()) {
                        return
                    }
                    const noLongerBanned =
                        Array.isArray(readback?.banned_ips) && !readback.banned_ips.some(entry => entry.ip === ip)
                    if (readback) {
                        await fetchRateLimitStatus(readback)
                    } else {
                        setRateLimitStale(rateLimitLoaded.current)
                        setRateLimitLoadState(rateLimitLoaded.current ? 'loaded' : 'unavailable')
                    }
                    if (!isCurrent()) {
                        return
                    }
                    if (result?.unbanned && result.persistence_pending) {
                        showNotification(t('system_info.rate_limit_unban_persistence_pending', { ip }), 'warning')
                        return
                    }
                    if (failure) {
                        showNotification(
                            getErrorMessage(failure.error) || t('system_info.rate_limit_unban_failed'),
                            failure.mutation?.result?.outcome === 'uncertain' || failure.mutation?.recovery
                                ? 'warning'
                                : 'error'
                        )
                        return
                    }
                    if (!noLongerBanned) {
                        showNotification(t('common.mutation_uncertain'), 'warning')
                    } else if (result?.unbanned === false) {
                        showNotification(t('system_info.rate_limit_already_unbanned', { ip }), 'info')
                    } else {
                        showNotification(t('system_info.rate_limit_unban_success', { ip }), 'success')
                    }
                },
            })
        },
        [authGeneration, fetchRateLimitStatus, showConfirmation, showNotification, t]
    )

    const bannedIPColumns: SheetColumn<BannedIPEntry>[] = [
        {
            key: 'ip',
            header: t('system_info.rate_limit_column_ip'),
            className: styles.rateLimitIP,
            headerClassName: styles.rateLimitIPColumn,
            cell: entry => entry.ip,
        },
        {
            key: 'expires',
            header: t('system_info.rate_limit_ban_expires'),
            cell: entry => formatDateTime(entry.banned_until),
        },
        {
            key: 'count',
            header: t('system_info.rate_limit_column_count'),
            headerClassName: styles.rateLimitCountColumn,
            cell: entry => entry.ban_count ?? 0,
        },
        {
            key: 'action',
            header: t('common.action'),
            headerClassName: styles.rateLimitActionColumn,
            cell: entry => (
                <Button
                    variant="danger"
                    size="xs"
                    onClick={() => handleUnban(entry.ip)}
                    disabled={unbanning?.generation === authGeneration && unbanning.ip === entry.ip}
                >
                    {t('system_info.rate_limit_unban')}
                </Button>
            ),
        },
    ]

    const rateLimitEventColumns: SheetColumn<RateLimitEventEntry>[] = [
        {
            key: 'time',
            header: t('system_info.rate_limit_column_time'),
            headerClassName: styles.rateLimitTimeColumn,
            cell: entry => formatDateTime(entry.occurred_at),
        },
        {
            key: 'ip',
            header: t('system_info.rate_limit_column_ip'),
            className: styles.rateLimitIP,
            headerClassName: styles.rateLimitIPColumn,
            cell: entry => entry.ip,
        },
        {
            key: 'type',
            header: t('system_info.rate_limit_column_event'),
            headerClassName: styles.rateLimitEventColumn,
            cell: entry => t(`system_info.rate_limit_event_${entry.type}`),
        },
        {
            key: 'count',
            header: t('system_info.rate_limit_column_count'),
            cell: entry => entry.ban_count ?? 0,
        },
    ]

    const handleClearLoginStorage = () => {
        showConfirmation({
            title: t('system_info.clear_login_title', { defaultValue: 'Clear Login Storage' }),
            message: t('system_info.clear_login_confirm'),
            variant: 'danger',
            confirmText: t('common.confirm'),
            onConfirm: async () => {
                await auth.logout()
                if (!useAuthStore.getState().storageClearFailed) {
                    showNotification(t('notification.login_storage_cleared'), 'success')
                }
            },
        })
    }

    const handleVersionCheck = useCallback(
        ({ silent = false, target = 'cpa' }: { silent?: boolean; target?: VersionCheckTarget } = {}):
            Promise<void> | undefined => {
            const generation = authGeneration
            const isCurrent = () => generation === apiClient.getAuthGeneration()
            if (!isCurrent()) {
                return undefined
            }
            const pending = versionCheckInFlight.current[target]
            if (pending?.generation === generation) {
                return pending.request
            }
            setCheckingVersion(previous => ({ ...previous, [target]: generation }))
            const publish = (result: Omit<VersionCheck, 'generation' | 'checkedAt'>) => {
                if (isCurrent()) {
                    setVersionChecks(previous => ({
                        ...previous,
                        [target]: { ...result, generation, checkedAt: Date.now() },
                    }))
                }
            }

            const publishFailure = (detail?: string) => {
                if (!isCurrent()) {
                    return
                }
                const message = `${t('system_info.version_check_error')}${detail ? `: ${detail}` : ''}`
                publish({ error: message })
                if (!silent) {
                    showNotification(message, 'error')
                }
            }

            const request = (async () => {
                try {
                    let version: string | undefined
                    let publishedAt: string | undefined
                    let compatibleRelease: VersionCheck['compatibleRelease']
                    if (target === 'panel') {
                        const response = await releasesApi.list(1, 1, 'panel', !silent)
                        if (response.target && response.target !== 'panel') {
                            publishFailure()
                            return
                        }
                        const release = response.releases?.find(entry => !entry.draft)
                        version = release?.tag_name
                        publishedAt = release?.published_at
                        compatibleRelease = response.compatible_release
                    } else {
                        const response = await versionApi.checkLatest()
                        const latest = response?.['latest-version'] ?? response?.latest_version ?? response?.latest
                        const published = response?.['published-at'] ?? response?.published_at
                        version = typeof latest === 'string' ? latest : undefined
                        publishedAt = typeof published === 'string' ? published : undefined
                    }
                    if (!isCurrent()) {
                        return
                    }
                    const candidate = compatibleRelease === undefined ? version : compatibleRelease?.tag_name
                    if (compatibleRelease !== null && !candidate) {
                        publishFailure()
                        return
                    }
                    publish({ version, publishedAt, compatibleRelease })
                    if (silent) {
                        return
                    }
                    if (!candidate) {
                        showNotification(t('system_info.no_compatible_panel_release'), 'warning')
                        return
                    }
                    const current = target === 'panel' ? appVersion : useAuthStore.getState().serverVersion
                    const comparison = compareVersions(candidate, current)
                    if (comparison === null) {
                        showNotification(
                            t(
                                compatibleRelease
                                    ? 'system_info.panel_version_current_missing'
                                    : 'system_info.version_current_missing'
                            ),
                            'warning'
                        )
                    } else if (comparison > 0) {
                        const message = t(
                            compatibleRelease
                                ? 'system_info.compatible_panel_update_available'
                                : 'system_info.version_update_available',
                            { version: candidate }
                        )
                        showNotification(message, 'warning')
                        addPersistentNotification(message, 'warning', 'version')
                    } else if (compatibleRelease && comparison < 0) {
                        showNotification(
                            t('system_info.panel_is_newer_than_compatible', { version: candidate }),
                            'info'
                        )
                    } else {
                        showNotification(
                            t(
                                compatibleRelease
                                    ? 'system_info.panel_is_latest_compatible'
                                    : 'system_info.version_is_latest'
                            ),
                            'success'
                        )
                    }
                } catch (error: unknown) {
                    publishFailure(getErrorMessage(error))
                } finally {
                    if (versionCheckInFlight.current[target]?.generation === generation) {
                        delete versionCheckInFlight.current[target]
                    }
                    if (isCurrent()) {
                        setCheckingVersion(previous => ({ ...previous, [target]: undefined }))
                    }
                }
            })()
            versionCheckInFlight.current[target] = { generation, request }
            return request
        },
        [addPersistentNotification, appVersion, authGeneration, showNotification, t]
    )

    const fetchCatalogMeta = useCallback(async (isCurrent: () => boolean): Promise<string | undefined> => {
        try {
            const meta = await modelCatalogApi.getMeta()
            if (isCurrent()) {
                setCatalogMeta(meta)
                setCatalogMetaError(null)
            }
        } catch (error: unknown) {
            if (isCurrent()) {
                const message = getErrorMessage(error) || 'failed'
                setCatalogMetaError(message)
                return message
            }
        }
        return undefined
    }, [])

    const handleCatalogRefresh = useCallback(async () => {
        if (
            catalogInFlight.current !== null ||
            pageLayerStatus !== 'current' ||
            auth.connectionStatus !== 'connected' ||
            authGeneration !== apiClient.getAuthGeneration()
        ) {
            return
        }
        ++catalogRequest.current
        const request = catalogRequest.current
        const isCurrent = () => request === catalogRequest.current && authGeneration === apiClient.getAuthGeneration()
        catalogInFlight.current = request
        setCatalogRefreshing(true)
        try {
            let response: ModelCatalogRefreshResponse | undefined
            let failure: { message: string; data: unknown } | undefined
            try {
                response = await modelCatalogApi.refresh()
            } catch (error: unknown) {
                failure = { message: getErrorMessage(error) || 'failed', data: (error as ApiError | null)?.data }
            }
            if (!isCurrent()) {
                return
            }

            const results = readCatalogRefreshResults(failure?.data ?? response)
            const published = results.some(result => result.status === 'refreshed')
            const failedSources = results
                .filter(result => result.status === 'failed')
                .map(result => catalogSourceLabel(result.id))
            setCatalogRefreshResults(results.length ? { generation: authGeneration, results } : null)

            if (failure) {
                setCatalogMetaError(failure.message)
                console.warn('Model catalog refresh failed:', redactSensitiveText(failure.message))
            } else if (response) {
                setCatalogMeta(response)
                setCatalogMetaError(null)
            }

            let severity: 'success' | 'warning' | 'error' | 'info' = 'success'
            let message = t('system_info.catalog_refresh_success')
            if (failedSources.length > 0) {
                severity = published && !failure ? 'warning' : 'error'
                const sources = failedSources.join(', ')
                message = published
                    ? t('system_info.catalog_refresh_partial', {
                          defaultValue: 'Some catalogs refreshed. Failed: {{sources}}',
                          sources,
                      })
                    : t('system_info.catalog_refresh_sources_failed', {
                          defaultValue: 'Catalog refresh failed: {{sources}}',
                          sources,
                      })
            } else if (failure) {
                severity = 'error'
                message = t(published ? 'system_info.catalog_meta_failed' : 'system_info.catalog_refresh_failed')
            } else if (results.length > 0 && !published) {
                severity = 'info'
                message = t('system_info.catalog_refresh_skipped', { defaultValue: 'Catalog refresh skipped' })
            }
            showNotification(message, severity)
            addPersistentNotification(message, severity, 'model-update')

            if (failure) {
                await fetchCatalogMeta(isCurrent)
            }
            if (isCurrent() && (published || (!failure && results.length === 0))) {
                await fetchRuntimeModels({ forceRefresh: true })
            }
        } finally {
            if (catalogInFlight.current === request) {
                catalogInFlight.current = null
            }
            if (isCurrent()) {
                setCatalogRefreshing(false)
            }
        }
    }, [
        addPersistentNotification,
        auth.connectionStatus,
        authGeneration,
        catalogSourceLabel,
        fetchCatalogMeta,
        fetchRuntimeModels,
        pageLayerStatus,
        showNotification,
        t,
    ])

    useEffect(() => {
        if (pageLayerStatus !== 'current') {
            invalidateModelsRequest()
        }
        return invalidateModelsRequest
    }, [invalidateModelsRequest, pageLayerStatus])

    useEffect(() => {
        fetchConfig().catch(() => {
            console.warn('Failed to load system configuration')
        })
    }, [fetchConfig])

    const loadRuntimeModels = useEffectEvent(() => {
        void fetchRuntimeModels()
    })
    useEffect(() => {
        let cancelled = false
        queueMicrotask(() => {
            if (!cancelled && pageLayerStatus === 'current') {
                loadRuntimeModels()
            }
        })
        return () => {
            cancelled = true
            invalidateModelsRequest()
        }
    }, [pageLayerStatus, authGeneration, auth.apiBase, auth.connectionStatus, invalidateModelsRequest])

    useEffect(() => {
        ++catalogRequest.current
        const request = catalogRequest.current
        const isCurrent = () => request === catalogRequest.current && authGeneration === apiClient.getAuthGeneration()
        queueMicrotask(() => {
            if (isCurrent()) {
                setCatalogMeta(null)
                setCatalogMetaError(null)
                setCatalogRefreshResults(null)
                setCatalogRefreshing(false)
                if (pageLayerStatus === 'current' && auth.connectionStatus === 'connected') {
                    void fetchCatalogMeta(isCurrent)
                }
            }
        })
        const catalogOwner = catalogInFlight
        const catalogRequests = catalogRequest
        return () => {
            ++catalogRequests.current
            catalogOwner.current = null
        }
    }, [auth.connectionStatus, authGeneration, fetchCatalogMeta, pageLayerStatus])

    const fetchServerIdentity = useCallback(
        async (signal: AbortSignal): Promise<string | undefined> => {
            ++serverIdentityRequest.current
            const request = serverIdentityRequest.current
            const isCurrent = () =>
                !signal.aborted &&
                request === serverIdentityRequest.current &&
                authGeneration === apiClient.getAuthGeneration()
            try {
                const result = await apiClient.get<{ 'server-id'?: unknown; persistent?: unknown }>('/server-id', {
                    signal,
                })
                if (!isCurrent()) {
                    return undefined
                }
                const id = result?.['server-id']
                if (typeof id !== 'string' || !id.trim() || typeof result.persistent !== 'boolean') {
                    setServerIdentityError(authGeneration)
                    return 'Invalid server identity response'
                }
                setServerIdentity({ generation: authGeneration, id, persistent: result.persistent })
                setServerIdentityError(null)
            } catch (error: unknown) {
                if (isCurrent() && (error as ApiError | null)?.status !== 404) {
                    setServerIdentityError(authGeneration)
                    return getErrorMessage(error)
                }
            }
            return undefined
        },
        [authGeneration]
    )

    useEffect(() => {
        if (pageLayerStatus !== 'current' || auth.connectionStatus !== 'connected') {
            return
        }
        const controller = new AbortController()
        pageReadScope.current = controller
        void fetchServerIdentity(controller.signal)
        return () => {
            pageReadScope.current = null
            controller.abort()
        }
    }, [auth.connectionStatus, fetchServerIdentity, pageLayerStatus])

    const handleHeaderRefresh = useCallback(async () => {
        const signal = pageReadScope.current?.signal
        const isCurrent = () => !!signal && !signal.aborted && authGeneration === apiClient.getAuthGeneration()
        if (!signal || !isCurrent()) {
            return
        }
        const catalogRead = catalogInFlight.current === null ? catalogRequest.current + 1 : null
        if (catalogRead !== null) {
            catalogRequest.current = catalogRead
        }
        const results = await Promise.allSettled([
            refreshServerVersion(),
            fetchServerIdentity(signal),
            fetchRuntimeModels({ forceRefresh: true, notify: false, signal }),
            fetchRateLimitStatus(undefined, signal),
            catalogRead === null
                ? undefined
                : fetchCatalogMeta(() => isCurrent() && catalogRequest.current === catalogRead),
        ])
        if (!isCurrent()) {
            return
        }
        const failed = results.find(result => result.status === 'rejected' || result.value !== undefined)
        if (failed) {
            const message = failed.status === 'rejected' ? getErrorMessage(failed.reason) : failed.value
            throw new Error(redactSensitiveText(message || t('notification.refresh_failed')))
        }
    }, [
        authGeneration,
        fetchCatalogMeta,
        fetchRateLimitStatus,
        fetchRuntimeModels,
        fetchServerIdentity,
        refreshServerVersion,
        t,
    ])
    useHeaderRefresh(handleHeaderRefresh)

    useEffect(() => {
        if (auth.connectionStatus !== 'connected') {
            return
        }
        queueMicrotask(() => {
            void fetchRateLimitStatus()
        })
    }, [auth.connectionStatus, fetchRateLimitStatus])

    useEffect(() => {
        let cancelled = false
        queueMicrotask(() => {
            if (!cancelled && pageLayerStatus === 'current' && auth.connectionStatus === 'connected') {
                void handleVersionCheck({ silent: true, target: 'cpa' })
                void handleVersionCheck({ silent: true, target: 'panel' })
            }
        })
        return () => {
            cancelled = true
        }
    }, [auth.connectionStatus, handleVersionCheck, pageLayerStatus])

    return (
        <div className={styles.container}>
            <h1 className={styles.pageTitle}>{t('system_info.title')}</h1>
            <div className={styles.content}>
                <Card className={styles.aboutCard}>
                    <div className={styles.aboutHeader}>
                        <img src={INLINE_LOGO_JPEG} alt="CPAMC" className={styles.aboutLogo} />
                        <div className={styles.aboutTitle}>{t('system_info.about_title')}</div>
                    </div>

                    <div className={styles.aboutInfoGrid}>
                        <div className={styles.infoTile}>
                            <div className={styles.tileHeader}>
                                <div className={styles.tileLabel}>{t('footer.version')}</div>
                                <div className={styles.tileActions}>
                                    <Button
                                        type="button"
                                        variant="secondary"
                                        size="sm"
                                        className={styles.tileAction}
                                        onClick={() => void handleVersionCheck({ target: 'panel' })}
                                        loading={checkingVersion.panel === authGeneration}
                                        disabled={auth.connectionStatus !== 'connected'}
                                        title={t('system_info.version_check_button')}
                                        aria-label={t('system_info.version_check_button')}
                                    >
                                        {t('system_info.version_check_button')}
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="secondary"
                                        size="sm"
                                        className={styles.tileAction}
                                        onClick={() => setVersionHistoryTarget('panel')}
                                        title={t('system_info.version_history_button', {
                                            defaultValue: 'Version History',
                                        })}
                                        aria-label={t('system_info.version_history_button', {
                                            defaultValue: 'Version History',
                                        })}
                                    >
                                        {t('system_info.version_history_button', { defaultValue: 'Version History' })}
                                    </Button>
                                </div>
                            </div>
                            <div className={styles.tileValue}>{appVersion}</div>
                            <div className={styles.versionMeta}>
                                <div className={styles.metaRow}>
                                    <span className={styles.metaLabel}>{t('system_info.build_time')}</span>
                                    <span className={styles.metaValue}>{panelBuildTime}</span>
                                </div>
                                <div className={styles.metaRow}>
                                    <span className={styles.metaLabel}>{t('system_info.latest_remote')}</span>
                                    <span className={styles.metaValue} title={panelCheck?.error}>
                                        {releaseStatus(panelCheck, appVersion)}
                                    </span>
                                </div>
                                <div className={styles.metaRow}>
                                    <span className={styles.metaLabel}>{t('system_info.latest_remote_build')}</span>
                                    <span className={styles.metaValue}>
                                        {panelCheck?.publishedAt
                                            ? formatDateTime(panelCheck.publishedAt, i18n.language)
                                            : '-'}
                                    </span>
                                </div>
                                {compatiblePanel === null ? (
                                    <span className="hint" role="status">
                                        {t('system_info.no_compatible_panel_release')}
                                    </span>
                                ) : (
                                    compatiblePanel &&
                                    compatiblePanel.tag_name !== panelCheck?.version && (
                                        <div className={styles.metaRow}>
                                            <span className={styles.metaLabel}>
                                                {t('system_info.latest_compatible_panel')}
                                            </span>
                                            <span className={styles.metaValue}>{compatiblePanel.tag_name}</span>
                                        </div>
                                    )
                                )}
                                <div className={styles.metaRow}>
                                    <span className={styles.metaLabel}>{t('system_info.last_checked')}</span>
                                    <span className={styles.metaValue}>
                                        {panelCheck
                                            ? formatDateTime(new Date(panelCheck.checkedAt), i18n.language)
                                            : '-'}
                                    </span>
                                </div>
                            </div>
                        </div>

                        <div className={styles.infoTile}>
                            <div className={styles.tileHeader}>
                                <div className={styles.tileLabel}>{t('footer.api_version')}</div>
                                <div className={styles.tileActions}>
                                    <Button
                                        type="button"
                                        variant="secondary"
                                        size="sm"
                                        className={styles.tileAction}
                                        onClick={() => void handleVersionCheck({ target: 'cpa' })}
                                        loading={checkingVersion.cpa === authGeneration}
                                        disabled={auth.connectionStatus !== 'connected'}
                                        title={t('system_info.version_check_button')}
                                        aria-label={t('system_info.version_check_button')}
                                    >
                                        {t('system_info.version_check_button')}
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="secondary"
                                        size="sm"
                                        className={styles.tileAction}
                                        onClick={() => setVersionHistoryTarget('cpa')}
                                        title={t('system_info.version_history_button', {
                                            defaultValue: 'Version History',
                                        })}
                                        aria-label={t('system_info.version_history_button', {
                                            defaultValue: 'Version History',
                                        })}
                                    >
                                        {t('system_info.version_history_button', { defaultValue: 'Version History' })}
                                    </Button>
                                </div>
                            </div>
                            <div className={styles.tileValue}>{apiVersion}</div>
                            <div className={styles.versionMeta}>
                                {displayedServerIdentity && (
                                    <div className={styles.metaRow}>
                                        <span className={styles.metaLabel}>{t('system_info.server_id')}</span>
                                        <span className={styles.metaValue}>
                                            {displayedServerIdentity.id}
                                            {!displayedServerIdentity.persistent &&
                                                ` (${t('system_info.server_id_ephemeral')})`}
                                        </span>
                                    </div>
                                )}
                                {serverIdentityError === authGeneration && (
                                    <span className="hint" role="status">
                                        {t('system_info.server_id_read_failed')}
                                    </span>
                                )}
                                <div className={styles.metaRow}>
                                    <span className={styles.metaLabel}>{t('system_info.build_time')}</span>
                                    <span className={styles.metaValue}>{serverBuildTime}</span>
                                </div>
                                <div className={styles.metaRow}>
                                    <span className={styles.metaLabel}>{t('system_info.latest_remote')}</span>
                                    <span className={styles.metaValue} title={cpaCheck?.error}>
                                        {releaseStatus(cpaCheck, apiVersion)}
                                    </span>
                                </div>
                                <div className={styles.metaRow}>
                                    <span className={styles.metaLabel}>{t('system_info.latest_remote_build')}</span>
                                    <span className={styles.metaValue}>
                                        {cpaCheck?.publishedAt
                                            ? formatDateTime(cpaCheck.publishedAt, i18n.language)
                                            : '-'}
                                    </span>
                                </div>
                                <div className={styles.metaRow}>
                                    <span className={styles.metaLabel}>{t('system_info.last_checked')}</span>
                                    <span className={styles.metaValue}>
                                        {cpaCheck ? formatDateTime(new Date(cpaCheck.checkedAt), i18n.language) : '-'}
                                    </span>
                                </div>
                            </div>
                            <div className={styles.versionMetaFooter}>
                                <div className={styles.metaRow}>
                                    <span className={styles.metaLabel}>{t('system_info.required_panel_version')}</span>
                                    <span className={styles.metaValue}>{requiredPanelVersion}</span>
                                </div>
                            </div>
                        </div>

                        <div className={styles.infoTile}>
                            <div className={styles.tileLabel}>{t('connection.status')}</div>
                            <div className={styles.tileValue} role="status">
                                {auth.connectionStatus === 'error'
                                    ? t('daily_tools.connection_error')
                                    : t(`common.${auth.connectionStatus}_status`)}
                            </div>
                            {connectionAddress ? (
                                <button
                                    type="button"
                                    className={styles.tileSub}
                                    aria-label={t('system_info.copy_value', { value: connectionAddress })}
                                    onClick={() => copyValue(connectionAddress)}
                                >
                                    {connectionAddress}
                                    <IconCopy size={14} />
                                </button>
                            ) : (
                                '-'
                            )}
                        </div>
                    </div>

                    <div className={styles.autoUpdateSection}>
                        <div className={styles.autoUpdateHeader}>
                            <div>
                                <div className={styles.autoUpdateTitle}>{t('system_info.auto_update_title')}</div>
                                <p className={styles.autoUpdateHint}>
                                    {t('system_info.auto_check_hint')} {t('system_info.auto_install_hint')}
                                </p>
                            </div>
                            <Link to="/config" className={styles.autoUpdateConfigLink}>
                                {t('system_info.auto_update_config_link')}
                            </Link>
                        </div>
                        <div className={styles.autoUpdateSummaryRow}>
                            <div className={styles.autoUpdateField}>
                                <span className={styles.autoUpdateSummaryLabel}>
                                    {t('system_info.auto_update_check')}
                                </span>
                                <span className={styles.autoUpdateSummaryValue}>
                                    {autoCheckUpdateEnabled === null
                                        ? t('common.not_set')
                                        : autoCheckUpdateEnabled
                                          ? t('common.yes')
                                          : t('common.no')}
                                </span>
                            </div>
                            <div className={styles.autoUpdateField}>
                                <span className={styles.autoUpdateSummaryLabel}>
                                    {t('system_info.auto_update_panel')}
                                </span>
                                <span className={styles.autoUpdateSummaryValue}>
                                    {autoUpdatePanelEnabled === null
                                        ? t('system_info.auto_update_unknown')
                                        : autoUpdatePanelEnabled
                                          ? t('common.yes')
                                          : t('common.no')}
                                </span>
                            </div>
                            <div className={styles.autoUpdateField}>
                                <span className={styles.autoUpdateSummaryLabel}>
                                    {t('system_info.auto_install_updates')}
                                </span>
                                <span className={styles.autoUpdateSummaryValue}>
                                    {autoUpdateCPAEnabled === null
                                        ? t('system_info.auto_update_unknown')
                                        : autoUpdateCPAEnabled
                                          ? t('common.yes')
                                          : t('common.no')}
                                </span>
                            </div>
                            <div className={styles.autoUpdateField}>
                                <span className={styles.autoUpdateSummaryLabel}>{t('system_info.check_interval')}</span>
                                <span className={styles.autoUpdateSummaryValue}>{autoCheckIntervalLabel}</span>
                            </div>
                        </div>
                    </div>
                </Card>

                <Card
                    className={styles.modelsCard}
                    title={t('system_info.models_title')}
                    extra={
                        <div className={styles.modelsToolbar}>
                            <div className={styles.modelsCacheControls}>
                                <span className={styles.modelsCacheLabel}>
                                    {t('system_info.models_cache_label', { defaultValue: '页面缓存' })}
                                </span>
                                <Select
                                    value={modelsCachePreference.value}
                                    onChange={changeModelsCacheExpiry}
                                    options={[
                                        {
                                            value: '0',
                                            label: t('system_info.models_cache_off', { defaultValue: 'No cache' }),
                                        },
                                        { value: '30000', label: '30s' },
                                        { value: '60000', label: '1min' },
                                        { value: '300000', label: '5min' },
                                        { value: '600000', label: '10min' },
                                    ]}
                                    fullWidth={false}
                                    ariaLabel={t('system_info.models_cache_label', { defaultValue: 'Models cache' })}
                                />
                            </div>
                            <div className={styles.modelsToolbarActions}>
                                {auth.serverFeatures.external_model_catalog_sources === true && (
                                    <Link className="btn btn-secondary btn-sm" to="/config?field=models-catalog-source">
                                        {t('system_info.catalog_sources_edit')}
                                    </Link>
                                )}
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => fetchRuntimeModels({ forceRefresh: true })}
                                    loading={modelRequestLoading || modelsLoading}
                                    disabled={catalogRefreshing || auth.connectionStatus !== 'connected'}
                                >
                                    {t('common.refresh')}
                                </Button>
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    onClick={handleCatalogRefresh}
                                    loading={catalogRefreshing}
                                    disabled={auth.connectionStatus !== 'connected'}
                                >
                                    {t('system_info.catalog_refresh_button')}
                                </Button>
                            </div>
                        </div>
                    }
                >
                    <p className={styles.sectionDescription}>{t('system_info.models_desc')}</p>
                    {modelsCachePreference.error && (
                        <div className="error-box" role="alert">
                            {t('system_info.models_cache_storage_error', { error: modelsCachePreference.error })}
                        </div>
                    )}
                    {modelsCache?.timestamp && (
                        <div className={styles.modelsRuntimeMeta}>
                            <p className={`${styles.sectionDescription} ${styles.cacheRefreshHint}`}>
                                {t('system_info.models_last_refresh', {
                                    defaultValue: 'Last refreshed: {{time}}',
                                    time: formatDateTime(new Date(modelsCache.timestamp), i18n.language),
                                })}
                            </p>
                            <p className={`${styles.sectionDescription} ${styles.cacheRefreshHint}`}>
                                {t('system_info.models_cache_expiry', {
                                    defaultValue: 'Page cache expires in {{time}}',
                                    time: (() => {
                                        const expiryMs = Number(modelsCachePreference.value)
                                        if (expiryMs <= 0) {
                                            return t('system_info.models_cache_off', { defaultValue: 'No cache' })
                                        }
                                        return `${Math.round(expiryMs / 1000)}s`
                                    })(),
                                })}
                            </p>
                        </div>
                    )}
                    <div className={styles.modelsHintBlock}>
                        <p className={styles.sectionDescription}>{t('system_info.models_refresh_hint')}</p>
                        <p className={`${styles.sectionDescription} ${styles.cacheRefreshHint}`}>
                            {(catalogMeta?.interval_hours ?? 3) > 0
                                ? t('system_info.models_refresh_interval_hint', {
                                      defaultValue:
                                          'The backend fetches the upstream model catalog every ' +
                                          '{{hours}}h; use the catalog refresh button to fetch it ' +
                                          'immediately.',
                                      hours: catalogMeta?.interval_hours ?? 3,
                                  })
                                : t('system_info.catalog_refresh_interval_disabled')}
                        </p>
                    </div>
                    {displayedCatalogRefreshResults.length > 0 && (
                        <div className={`${styles.versionMeta} ${styles.catalogMetaFooter}`} role="status">
                            <p className={styles.sectionDescription}>
                                {t('system_info.catalog_refresh_results', {
                                    defaultValue: 'Latest manual catalog refresh',
                                })}
                            </p>
                            {displayedCatalogRefreshResults.map(result => {
                                const status =
                                    result.status === 'refreshed'
                                        ? t('system_info.catalog_source_refreshed', { defaultValue: 'Refreshed' })
                                        : result.status === 'skipped'
                                          ? t('system_info.catalog_source_skipped', { defaultValue: 'Skipped' })
                                          : t('system_info.catalog_source_failed', { defaultValue: 'Refresh failed' })
                                const publishedSource = result.status === 'refreshed' ? result.source : undefined
                                const sourceURL = safeExternalUrl(publishedSource)
                                const url = sourceURL ? new URL(sourceURL) : null
                                const source = url
                                    ? `${url.origin}${url.pathname}`
                                    : publishedSource === 'embed'
                                      ? t('system_info.catalog_source_embed')
                                      : ''
                                const summary = source ? `${status} · ${redactSensitiveText(source)}` : status
                                return (
                                    <div className={styles.metaRow} key={result.id}>
                                        <span className={styles.metaLabel}>{catalogSourceLabel(result.id)}</span>
                                        <div className={styles.metaValue}>
                                            {result.error && result.error !== 'refresh_failed' ? (
                                                <details className={styles.catalogErrorDetails}>
                                                    <summary>{summary}</summary>
                                                    <pre>{redactSensitiveText(result.error)}</pre>
                                                </details>
                                            ) : (
                                                summary
                                            )}
                                        </div>
                                    </div>
                                )
                            })}
                        </div>
                    )}
                    {displayedModels.length > 0 && (
                        <div className={styles.modelSearch}>
                            <Input
                                type="search"
                                value={modelSearch}
                                placeholder={t('system_info.models_search')}
                                aria-label={t('system_info.models_search')}
                                leftElement={<IconSearch size={16} />}
                                onChange={event => setModelSearch(event.target.value)}
                            />
                            <span role="status">{t('system_info.models_count', { count: filteredModels.length })}</span>
                        </div>
                    )}
                    {modelStatus && modelStatus.type !== 'success' && (
                        <div className={`status-badge ${modelStatus.type}`}>{modelStatus.message}</div>
                    )}
                    {!modelRequestLoading && !modelsLoading && modelsError && (
                        <div className="error-box" role="alert">
                            {redactSensitiveText(modelsError)}
                        </div>
                    )}
                    {modelRequestLoading || modelsLoading ? (
                        <div className="hint">{t('common.loading')}</div>
                    ) : displayedModels.length === 0 ? (
                        <div className={styles.emptyStatePanel}>
                            <div className={styles.emptyStateTitle}>{t('system_info.models_empty')}</div>
                            <p className={styles.emptyStateText}>{t('system_info.models_empty_reason')}</p>
                            <Link to="/models" className={styles.inlineActionLink}>
                                {t('credentials.model_management_manage', { defaultValue: '前往模型管理' })}
                            </Link>
                        </div>
                    ) : filteredModels.length === 0 ? (
                        <div className={styles.emptyStatePanel} role="status">
                            {t('system_info.models_no_matches')}
                        </div>
                    ) : (
                        <div className="item-list">
                            {groupedModels.map(group => {
                                const iconSrc = getIconForCategory(group.id)
                                return (
                                    <div key={group.id} className="item-row">
                                        <div className="item-meta">
                                            <div className={styles.groupTitle}>
                                                {iconSrc && <img src={iconSrc} alt="" className={styles.groupIcon} />}
                                                {group.id === 'copilot' && (
                                                    <IconGithub size={18} className={styles.groupIcon} />
                                                )}
                                                {group.id === 'xiaomi' && (
                                                    <svg
                                                        viewBox="0 0 24 24"
                                                        className={styles.groupIcon}
                                                        aria-hidden="true"
                                                    >
                                                        <rect width={24} height={24} rx={8} fill="#ff6900" />
                                                        <path
                                                            d={
                                                                'M6 16.5V8.4h4.7c2.6 0 3.3 1.3 3.3 3.4v4.7' +
                                                                'M10 11v5.5m8-8.1v8.1'
                                                            }
                                                            fill="none"
                                                            stroke="#fff"
                                                            strokeWidth={2}
                                                        />
                                                    </svg>
                                                )}
                                                {group.id === 'stepfun' && (
                                                    <svg
                                                        viewBox="0 0 24 24"
                                                        className={styles.groupIcon}
                                                        aria-hidden="true"
                                                    >
                                                        <path
                                                            fill="currentColor"
                                                            fillRule="evenodd"
                                                            d={
                                                                'M0 12a12 12 0 1 1 24 0 12 12 0 1 1-24 0Z' +
                                                                'M4.4 15.2h4.4v4.4H4.4zm5.4 0h4.4v4.4H9.8z' +
                                                                'm0-5.4h4.4v4.4H9.8zm0-5.4h4.4v4.4H9.8z' +
                                                                'm5.4 0h4.4v4.4h-4.4z'
                                                            }
                                                        />
                                                    </svg>
                                                )}
                                                <span className="item-title">{group.label}</span>
                                            </div>
                                            <div className="item-subtitle">
                                                {t('system_info.models_count', { count: group.items.length })}
                                            </div>
                                        </div>
                                        <div className={styles.modelTags}>
                                            {group.items.map(model => (
                                                <button
                                                    type="button"
                                                    key={model.name}
                                                    className={styles.modelTag}
                                                    aria-label={t('system_info.copy_value', { value: model.name })}
                                                    onClick={() => void copyValue(model.name)}
                                                    title={[model.name, model.description].filter(Boolean).join(' · ')}
                                                >
                                                    <span className={styles.modelName}>
                                                        {model.alias || model.displayName || model.name}
                                                    </span>
                                                    {(model.alias || model.displayName) && (
                                                        <span className={styles.modelAlias}>{model.name}</span>
                                                    )}
                                                    <IconCopy size={13} />
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                )
                            })}
                        </div>
                    )}
                    {/* Catalog refresh metadata folded in here (previously a separate
                     card) so operators see the backend sync state alongside the
                     model list it feeds. */}
                    {catalogMetaError && (
                        <div className="error-box" style={{ marginTop: 12 }} role="alert">
                            <details className={styles.catalogErrorDetails}>
                                <summary>{t('system_info.catalog_meta_failed')}</summary>
                                <pre>{redactSensitiveText(catalogMetaError)}</pre>
                            </details>
                        </div>
                    )}
                    {catalogMeta && (
                        <div
                            className={`${styles.versionMeta} ${styles.catalogMetaFooter ?? ''}`}
                            style={{ marginTop: 16 }}
                        >
                            <div className={styles.metaRow}>
                                <span className={styles.metaLabel}>{t('system_info.catalog_last_refresh')}</span>
                                <span className={styles.metaValue}>
                                    {catalogMeta.last_refresh_at && !catalogMeta.last_refresh_at.startsWith('0001')
                                        ? formatDateTime(new Date(catalogMeta.last_refresh_at), i18n.language)
                                        : '-'}
                                </span>
                            </div>
                            <div className={styles.metaRow}>
                                <span className={styles.metaLabel}>{t('system_info.catalog_next_refresh')}</span>
                                <span className={styles.metaValue}>
                                    {catalogMeta.next_refresh_at && !catalogMeta.next_refresh_at.startsWith('0001')
                                        ? formatDateTime(new Date(catalogMeta.next_refresh_at), i18n.language)
                                        : '-'}
                                </span>
                            </div>
                            <div className={styles.metaRow}>
                                <span className={styles.metaLabel}>{t('system_info.catalog_refresh_interval')}</span>
                                <span className={styles.metaValue}>
                                    {catalogMeta.interval_hours > 0
                                        ? t('system_info.catalog_refresh_interval_value', {
                                              hours: catalogMeta.interval_hours,
                                          })
                                        : t('system_info.catalog_refresh_interval_disabled')}
                                </span>
                            </div>
                            <div className={styles.metaRow}>
                                <span className={styles.metaLabel}>{t('system_info.catalog_source_label')}</span>
                                <span className={styles.metaValue}>
                                    {catalogMeta.source === 'embed'
                                        ? t('system_info.catalog_source_embed')
                                        : renderCatalogSources(catalogMeta.source ? [catalogMeta.source] : [])}
                                </span>
                            </div>
                            {catalogMeta.sources.length > 0 && (
                                <div className={styles.metaRow}>
                                    <span className={styles.metaLabel}>{t('system_info.catalog_sources_label')}</span>
                                    <span className={styles.metaValue}>{renderCatalogSources(catalogSources)}</span>
                                </div>
                            )}
                            {catalogMeta.last_error && (
                                <div className={styles.metaRow}>
                                    <span className={styles.metaLabel}>{t('system_info.catalog_last_error')}</span>
                                    <div className={styles.metaValue}>
                                        <details className={styles.catalogErrorDetails}>
                                            <summary>{t('system_info.catalog_refresh_failed')}</summary>
                                            <pre>{redactSensitiveText(catalogMeta.last_error)}</pre>
                                        </details>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}
                </Card>

                <Card title={t('system_info.quick_links_title')}>
                    <p className={styles.sectionDescription}>{t('system_info.quick_links_desc')}</p>
                    <div className={styles.quickLinks}>
                        <a
                            href="https://github.com/Pyrokine/CLIProxyAPI"
                            target="_blank"
                            rel="noopener noreferrer"
                            className={styles.linkCard}
                        >
                            <div className={`${styles.linkIcon} ${styles.github}`}>
                                <IconGithub size={22} />
                            </div>
                            <div className={styles.linkContent}>
                                <div className={styles.linkTitle}>
                                    {t('system_info.link_main_repo')}
                                    <IconExternalLink size={14} />
                                </div>
                                <div className={styles.linkDesc}>{t('system_info.link_main_repo_desc')}</div>
                                <span className={styles.linkUrl}>github.com/Pyrokine/CLIProxyAPI</span>
                            </div>
                        </a>

                        <a
                            href="https://github.com/Pyrokine/Cli-Proxy-API-Management-Center"
                            target="_blank"
                            rel="noopener noreferrer"
                            className={styles.linkCard}
                        >
                            <div className={`${styles.linkIcon} ${styles.github}`}>
                                <IconCode size={22} />
                            </div>
                            <div className={styles.linkContent}>
                                <div className={styles.linkTitle}>
                                    {t('system_info.link_webui_repo')}
                                    <IconExternalLink size={14} />
                                </div>
                                <div className={styles.linkDesc}>{t('system_info.link_webui_repo_desc')}</div>
                                <span className={styles.linkUrl}>
                                    github.com/Pyrokine/Cli-Proxy-API-Management-Center
                                </span>
                            </div>
                        </a>

                        <a
                            href="https://help.router-for.me/"
                            target="_blank"
                            rel="noopener noreferrer"
                            className={styles.linkCard}
                        >
                            <div className={`${styles.linkIcon} ${styles.docs}`}>
                                <IconBookOpen size={22} />
                            </div>
                            <div className={styles.linkContent}>
                                <div className={styles.linkTitle}>
                                    {t('system_info.link_docs')}
                                    <IconExternalLink size={14} />
                                </div>
                                <div className={styles.linkDesc}>{t('system_info.link_docs_desc')}</div>
                                <span className={styles.linkUrl}>help.router-for.me</span>
                            </div>
                        </a>
                    </div>
                </Card>

                <UsageStorageStatus />

                <Card title={t('system_info.clear_login_title')}>
                    <p className={styles.sectionDescription}>{t('system_info.clear_login_desc')}</p>
                    <div className={styles.clearLoginActions}>
                        <Button variant="danger" onClick={handleClearLoginStorage}>
                            {t('system_info.clear_login_button')}
                        </Button>
                    </div>
                </Card>

                <Card
                    title={t('system_info.rate_limit_title')}
                    extra={
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => fetchRateLimitStatus()}
                            disabled={rateLimitLoading}
                        >
                            {t('system_info.rate_limit_refresh')}
                        </Button>
                    }
                >
                    <p className={styles.sectionDescription}>{t('system_info.rate_limit_desc')}</p>
                    {(rateLimitLoadState === 'unavailable' || (rateLimitLoadState === 'loaded' && rateLimitStale)) && (
                        <div className={styles.emptyStatePanel} role="alert">
                            <div className={styles.emptyStateTitle}>
                                {t(
                                    rateLimitLoadState === 'unavailable'
                                        ? 'system_info.rate_limit_unavailable'
                                        : 'system_info.rate_limit_stale'
                                )}
                            </div>
                            {rateLimitError && (
                                <p className={styles.emptyStateText}>{redactSensitiveText(rateLimitError)}</p>
                            )}
                        </div>
                    )}
                    {rateLimitLoadState === 'loaded' && (
                        <>
                            <div className={styles.rateLimitHistory}>
                                <div className={styles.rateLimitHistoryTitle}>
                                    {t('system_info.rate_limit_diagnostics')}
                                </div>
                                <p className={styles.emptyStateText}>
                                    {t('system_info.rate_limit_client_ip')}: {rateLimitClientIP || '-'}
                                </p>
                                <p className={styles.emptyStateText}>
                                    {t('system_info.rate_limit_client_source')}: {rateLimitClientSource || '-'}
                                </p>
                                {rateLimitPersistenceAvailable === false && (
                                    <p className={styles.emptyStateText}>
                                        {t('system_info.rate_limit_persistence_unavailable')}
                                    </p>
                                )}
                            </div>
                            <section className={styles.rateLimitHistory} aria-labelledby="rate-limit-active-title">
                                <h3 id="rate-limit-active-title" className={styles.rateLimitHistoryTitle}>
                                    {t('system_info.rate_limit_active')} ({bannedIPs.length})
                                </h3>
                                <Sheet
                                    rows={bannedIPs}
                                    columns={bannedIPColumns}
                                    rowKey={entry => entry.ip}
                                    status={bannedIPs.length > 0 ? 'ready' : 'empty'}
                                    emptyText={t('system_info.rate_limit_no_banned')}
                                    scrollClassName={styles.rateLimitScroll}
                                    tableWrapClassName={styles.rateLimitTableWrap}
                                    tableClassName={styles.rateLimitTable}
                                    pagination
                                    defaultPageSize={25}
                                    pageSizeOptions={[25, 50, 100]}
                                />
                            </section>
                            <section className={styles.rateLimitHistory} aria-labelledby="rate-limit-history-title">
                                <h3 id="rate-limit-history-title" className={styles.rateLimitHistoryTitle}>
                                    {t('system_info.rate_limit_event_history')} ({rateLimitEvents.length})
                                </h3>
                                <Sheet
                                    rows={rateLimitEvents}
                                    columns={rateLimitEventColumns}
                                    rowKey={(entry, index) => `${entry.type}-${entry.ip}-${entry.occurred_at}-${index}`}
                                    status={rateLimitEvents.length > 0 ? 'ready' : 'empty'}
                                    emptyText={t('system_info.rate_limit_no_events')}
                                    scrollClassName={styles.rateLimitScroll}
                                    tableWrapClassName={styles.rateLimitTableWrap}
                                    tableClassName={styles.rateLimitTable}
                                    pagination
                                    defaultPageSize={25}
                                    pageSizeOptions={[25, 50, 100]}
                                />
                            </section>
                        </>
                    )}
                </Card>
            </div>

            <VersionHistoryModal
                open={versionHistoryTarget !== null}
                onClose={() => setVersionHistoryTarget(null)}
                currentVersion={versionHistoryTarget === 'panel' ? appVersion : auth.serverVersion || ''}
                target={versionHistoryTarget ?? 'cpa'}
                repository={versionHistoryTarget === 'panel' ? panelRepository : cpaRepository}
            />
        </div>
    )
}

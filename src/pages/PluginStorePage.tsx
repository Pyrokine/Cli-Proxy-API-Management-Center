import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { EmptyState } from '@/components/ui/EmptyState'
import {
    IconDownload,
    IconExternalLink,
    IconGithub,
    IconRefreshCw,
    IconSearch,
    IconSettings,
    IconShield,
    IconSlidersHorizontal,
} from '@/components/ui/icons'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Select } from '@/components/ui/Select'
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh'
import { apiClient } from '@/services/api/client'
import { pluginStoreApi, type PluginStoreEntry, type PluginStoreResponse } from '@/services/api/plugins'
import { useAuthStore, useConfigStore, useNotificationStore } from '@/stores'
import type { ApiError } from '@/types/api'
import { getErrorMessage } from '@/utils/helpers'
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'
import {
    beginPluginOperation,
    currentPluginOperation,
    isPluginOperationBusy,
    subscribePluginOperations,
} from './pluginOperations'
import { waitForPluginStoreState } from './pluginPolling'
import {
    buildGitHubReleasesPageURL,
    fetchPluginReleaseVersions,
    getGitHubRepositorySlug,
    isValidManualReleaseTag,
    type PluginReleaseVersion,
    supportsPluginVersionSelection,
} from './pluginReleaseVersions'
import {
    buildRepositoryURL,
    getPluginConfirmToken,
    getPluginStoreDisplay,
    isDefaultPluginStoreSource,
    isOfficialPlugin,
    notifyPluginResourcesChanged,
    pluginStoreEntryKey,
    resolvePluginAssetURL,
    resolvePluginStoreUpdate,
    safePluginStoreLink,
} from './pluginResources'
import styles from './PluginStorePage.module.scss'

type StoreStatusFilter = 'all' | 'installed' | 'notInstalled' | 'updates'

const normalizePluginVersion = (version: string) => version.trim().replace(/^v/i, '')
const pluginVersionMatches = (left: string, right: string) =>
    normalizePluginVersion(left) === normalizePluginVersion(right)
const formatPluginVersion = (version: string) => {
    const normalized = normalizePluginVersion(version)
    return normalized ? `v${normalized}` : ''
}
const storeEntryKey = pluginStoreEntryKey

function StoreLogo({ src }: { src?: string }) {
    const [failed, setFailed] = useState(false)
    if (src && !failed) {
        return <img src={src} alt="" onError={() => setFailed(true)} />
    }
    return <IconSlidersHorizontal size={18} />
}

const isAbortError = (err: unknown) => {
    if (err instanceof DOMException && err.name === 'AbortError') {
        return true
    }
    if (!err || typeof err !== 'object') {
        return false
    }
    const error = err as { code?: unknown; name?: unknown }
    return error.code === 'ERR_CANCELED' || error.name === 'CanceledError'
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value)

const pluginStoreErrorRestartRequired = (err: unknown) => {
    if (!isRecord(err)) {
        return false
    }
    const details = isRecord(err.details) ? err.details : err.data
    return isRecord(details) && details.restart_required === true
}

export function PluginStorePage() {
    const { t, i18n } = useTranslation()
    const location = useLocation()
    const navigate = useNavigate()
    const apiBase = useAuthStore(state => state.apiBase)
    const authGeneration = useAuthStore(() => apiClient.getAuthGeneration())
    const clearConfigCache = useConfigStore(state => state.clearCache)
    const operation = useSyncExternalStore(subscribePluginOperations, () => currentPluginOperation(authGeneration))
    const operationBusy = Boolean(operation)
    const writing = operation === 'write'
    const { showNotification } = useNotificationStore()
    const mountedRef = useRef(true)
    const loadAbortRef = useRef<AbortController | null>(null)
    const installAbortRef = useRef<AbortController | null>(null)
    const releaseAbortRef = useRef<AbortController | null>(null)
    const handledUpdateRoute = useRef<string | null>(null)
    const [pageGeneration, setPageGeneration] = useState(authGeneration)
    const isCurrentConnection = useCallback(
        () => mountedRef.current && authGeneration === apiClient.getAuthGeneration(),
        [authGeneration]
    )

    const [data, setData] = useState<PluginStoreResponse | null>(null)
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState('')
    const [filter, setFilter] = useState('')
    const [statusFilter, setStatusFilter] = useState<StoreStatusFilter>('all')
    const [installingKey, setInstallingKey] = useState('')
    const [installEntry, setInstallEntry] = useState<PluginStoreEntry | null>(null)
    const [installVersion, setInstallVersion] = useState('')
    const [releaseVersions, setReleaseVersions] = useState<PluginReleaseVersion[]>([])
    const [releaseVersionsLoading, setReleaseVersionsLoading] = useState(false)
    const [releaseVersionsError, setReleaseVersionsError] = useState('')
    const [gateEntry, setGateEntry] = useState<PluginStoreEntry | null>(null)
    const [gateIsUpdate, setGateIsUpdate] = useState(false)
    const [gateRequestedVersion, setGateRequestedVersion] = useState('')
    const [gateStep, setGateStep] = useState(1)
    const [gateTyped, setGateTyped] = useState('')
    const [restartRequiredKeys, setRestartRequiredKeys] = useState<string[]>([])

    if (pageGeneration !== authGeneration) {
        setPageGeneration(authGeneration)
        setData(null)
        setLoading(true)
        setError('')
        setInstallingKey('')
        setInstallEntry(null)
        setInstallVersion('')
        setReleaseVersions([])
        setReleaseVersionsLoading(false)
        setReleaseVersionsError('')
        setGateEntry(null)
        setGateIsUpdate(false)
        setGateRequestedVersion('')
        setGateStep(1)
        setGateTyped('')
        setRestartRequiredKeys([])
    }

    const loadStore = useCallback(
        async (options?: { skipLeadingState?: boolean; refresh?: boolean }) => {
            if (!isCurrentConnection()) {
                return
            }
            loadAbortRef.current?.abort()
            const controller = new AbortController()
            loadAbortRef.current = controller
            const isActive = () =>
                isCurrentConnection() && !controller.signal.aborted && loadAbortRef.current === controller
            if (!options?.skipLeadingState) {
                setLoading(true)
                setError('')
            }
            try {
                const response = await pluginStoreApi.list({
                    signal: controller.signal,
                    ...(options?.refresh ? { params: { refresh: true } } : {}),
                })
                if (!isActive()) {
                    return
                }
                if (!Array.isArray(response?.plugins)) {
                    throw new Error(t('plugin_store.load_failed'))
                }
                setData(response)
                setError('')
                return response.source_errors?.length ? t('plugin_store.source_errors_title') : ''
            } catch (err: unknown) {
                if (!isAbortError(err) && isActive()) {
                    const message = getErrorMessage(err) || t('plugin_store.load_failed')
                    setError(message)
                    return message
                }
            } finally {
                if (isActive()) {
                    setLoading(false)
                }
                if (loadAbortRef.current === controller) {
                    loadAbortRef.current = null
                }
            }
        },
        [isCurrentConnection, t]
    )

    useEffect(() => {
        if (writing) {
            return
        }
        const id = window.setTimeout(() => {
            if (!loadAbortRef.current || loadAbortRef.current.signal.aborted) {
                void loadStore({ skipLeadingState: true })
            }
        }, 0)
        return () => window.clearTimeout(id)
    }, [loadStore, writing])

    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
            loadAbortRef.current?.abort()
            if (authGeneration !== apiClient.getAuthGeneration()) {
                installAbortRef.current?.abort()
            }
            releaseAbortRef.current?.abort()
        }
    }, [authGeneration])

    const stats = useMemo(() => {
        if (!data) {
            return null
        }
        const plugins = data.plugins
        const installed = plugins.filter(plugin => plugin.installed).length
        const updates = plugins.filter(plugin => plugin.installed && plugin.update_available).length
        return { total: plugins.length, installed, notInstalled: plugins.length - installed, updates }
    }, [data])

    const visiblePlugins = useMemo(() => {
        const plugins = data?.plugins ?? []
        const byStatus = plugins.filter(plugin => {
            if (statusFilter === 'installed') {
                return plugin.installed
            }
            if (statusFilter === 'notInstalled') {
                return !plugin.installed
            }
            if (statusFilter === 'updates') {
                return plugin.installed && plugin.update_available
            }
            return true
        })
        const query = filter.trim().toLowerCase()
        if (!query) {
            return byStatus
        }
        return byStatus.filter(plugin => {
            const display = getPluginStoreDisplay(plugin, i18n.language)
            return [
                plugin.id,
                plugin.name,
                plugin.description,
                plugin.author,
                plugin.repository,
                plugin.source_name,
                plugin.source_url,
                plugin.license,
                ...(plugin.tags ?? []),
                display.name,
                display.description,
                display.author,
                display.license,
                ...display.tags,
            ]
                .filter(Boolean)
                .join(' ')
                .toLowerCase()
                .includes(query)
        })
    }, [data?.plugins, filter, i18n.language, statusFilter])

    const statusFilters: Array<{ key: StoreStatusFilter; label: string; count?: number }> = [
        { key: 'all', label: t('plugin_store.filter_all', { defaultValue: '全部' }), count: stats?.total },
        {
            key: 'installed',
            label: t('plugin_store.filter_installed', { defaultValue: '已安装' }),
            count: stats?.installed,
        },
        {
            key: 'notInstalled',
            label: t('plugin_store.filter_not_installed', { defaultValue: '未安装' }),
            count: stats?.notInstalled,
        },
        { key: 'updates', label: t('plugin_store.filter_updates', { defaultValue: '可更新' }), count: stats?.updates },
    ]

    const refreshStore = useCallback(async () => {
        if (!isCurrentConnection()) {
            return
        }
        const release = beginPluginOperation(authGeneration, 'refresh')
        if (!release) {
            return t('plugin_store.operation_busy')
        }
        try {
            return await loadStore({ refresh: true })
        } finally {
            release()
        }
    }, [authGeneration, isCurrentConnection, loadStore, t])
    useHeaderRefresh(async () => {
        const failure = await refreshStore()
        if (failure === undefined) {
            throw new DOMException('Store refresh cancelled', 'AbortError')
        }
        if (failure) {
            throw new Error(failure)
        }
    })

    const loadReleaseVersions = useCallback(
        async (entry: PluginStoreEntry) => {
            if (!isCurrentConnection()) {
                return
            }
            releaseAbortRef.current?.abort()
            setReleaseVersions([])
            setReleaseVersionsError('')
            if (!supportsPluginVersionSelection(entry.install_type) || !getGitHubRepositorySlug(entry.repository)) {
                setReleaseVersionsLoading(false)
                return
            }

            const controller = new AbortController()
            releaseAbortRef.current = controller
            const isActive = () =>
                isCurrentConnection() && !controller.signal.aborted && releaseAbortRef.current === controller
            setReleaseVersionsLoading(true)
            try {
                const versions = await fetchPluginReleaseVersions(entry.id, entry.source_id, {
                    signal: controller.signal,
                })
                if (isActive()) {
                    setReleaseVersions(versions)
                }
            } catch (err: unknown) {
                if (!isAbortError(err) && isActive()) {
                    setReleaseVersionsError(
                        getErrorMessage(err) ||
                            t('plugin_store.release_versions_failed', { defaultValue: '获取 GitHub Releases 失败' })
                    )
                }
            } finally {
                if (isActive()) {
                    setReleaseVersionsLoading(false)
                }
                if (releaseAbortRef.current === controller) {
                    releaseAbortRef.current = null
                }
            }
        },
        [isCurrentConnection, t]
    )

    const releaseVersionOptions = useMemo(
        () =>
            releaseVersions.map(release => ({
                value: release.tagName,
                label:
                    `${release.tagName}` +
                    `${release.name && release.name !== release.tagName ? ` · ${release.name}` : ''}` +
                    `${release.prerelease ? ` · ${t('plugin_store.prerelease')}` : ''}`,
            })),
        [releaseVersions, t]
    )

    const runInstall = useCallback(
        async (entry: PluginStoreEntry, isUpdate: boolean, requestedVersion = '') => {
            if (!isCurrentConnection()) {
                return
            }
            const entryKey = storeEntryKey(entry)
            const matching = data?.plugins.filter(candidate => {
                const sameSource = candidate.source_id === entry.source_id && candidate.source_url === entry.source_url
                const sameRelease =
                    candidate.repository === entry.repository &&
                    candidate.install_type === entry.install_type &&
                    candidate.version === entry.version
                const sameInstallation =
                    candidate.installed === entry.installed &&
                    candidate.installed_version === entry.installed_version &&
                    candidate.update_available === entry.update_available
                if (storeEntryKey(candidate) !== entryKey || candidate.id !== entry.id) {
                    return false
                }
                return sameSource && sameRelease && sameInstallation
            })
            if (matching?.length !== 1 || data?.source_errors?.some(({ source_id }) => source_id === entry.source_id)) {
                const message = t(isUpdate ? 'plugin_store.update_unavailable' : 'plugin_store.load_failed')
                showNotification(message, 'warning')
                throw new Error(message)
            }
            const release = beginPluginOperation(authGeneration)
            if (!release) {
                const message = t('plugin_store.operation_busy')
                showNotification(message, 'warning')
                throw new Error(message)
            }
            loadAbortRef.current?.abort()
            installAbortRef.current?.abort()
            const controller = new AbortController()
            installAbortRef.current = controller
            const isActive = () =>
                isCurrentConnection() && !controller.signal.aborted && installAbortRef.current === controller
            const version = supportsPluginVersionSelection(entry.install_type) ? requestedVersion.trim() : ''
            setInstallingKey(entryKey)
            let acknowledged = false
            try {
                const result = await pluginStoreApi.install(
                    entry.id,
                    {
                        sourceId: entry.source_id || undefined,
                        version: version || undefined,
                    },
                    { signal: controller.signal }
                )
                if (!isActive()) {
                    return
                }
                acknowledged = true
                clearConfigCache()
                if (entry.source_id && result.source_id && entry.source_id !== result.source_id) {
                    showNotification(t('plugin_store.install_partial'), 'warning')
                    await loadStore()
                    return
                }
                const expectedVersion = version || result.version
                const installedState = await waitForPluginStoreState(
                    entry.id,
                    result.source_id || entry.source_id,
                    plugin => {
                        const ready = plugin.installed && plugin.configured
                        return (
                            ready &&
                            (!expectedVersion || pluginVersionMatches(plugin.installed_version, expectedVersion))
                        )
                    },
                    undefined,
                    undefined,
                    controller.signal,
                    authGeneration
                )
                if (!isActive()) {
                    return
                }
                setData(installedState.response)
                setError('')
                if (installedState.timedOut || !installedState.plugin?.installed || !installedState.plugin.configured) {
                    showNotification(
                        t('plugin_store.status_pending', { defaultValue: '插件文件已写入，运行状态仍在刷新' }),
                        'warning'
                    )
                    return
                }
                const notifyInstalled = () =>
                    showNotification(
                        t(isUpdate ? 'plugin_store.update_success' : 'plugin_store.install_success', {
                            defaultValue: isUpdate ? '插件已更新' : '插件已安装',
                        }),
                        'success'
                    )
                if (result.restart_required) {
                    setRestartRequiredKeys(current => (current.includes(entryKey) ? current : [...current, entryKey]))
                    notifyInstalled()
                    showNotification(
                        t('plugin_store.restart_required_notice', { defaultValue: '当前插件需要重启服务后生效' }),
                        'warning'
                    )
                    return
                }
                if (!installedState.response.plugins_enabled) {
                    notifyInstalled()
                    showNotification(
                        t('plugin_store.global_disabled_hint', { defaultValue: '全局插件开关未启用，插件不会生效' }),
                        'warning'
                    )
                    return
                }
                if (installedState.plugin.enabled) {
                    const registeredState = await waitForPluginStoreState(
                        entry.id,
                        result.source_id || entry.source_id,
                        plugin => plugin.registered && plugin.effective_enabled,
                        undefined,
                        undefined,
                        controller.signal,
                        authGeneration
                    )
                    if (!isActive()) {
                        return
                    }
                    setData(registeredState.response)
                    if (
                        registeredState.timedOut ||
                        !registeredState.plugin?.registered ||
                        !registeredState.plugin.effective_enabled
                    ) {
                        showNotification(
                            t('plugin_store.registration_pending', { defaultValue: '插件已安装，注册状态仍在刷新' }),
                            'warning'
                        )
                        return
                    }
                    notifyPluginResourcesChanged()
                }
                notifyInstalled()
            } catch (err: unknown) {
                if (isAbortError(err) || !isActive()) {
                    return
                }
                const failure = err as ApiError | null
                const receipt = failure?.mutation?.result
                const body = failure?.data as { error?: string } | undefined
                const finalizeFailed =
                    body?.error === 'plugin_install_finalize_failed' &&
                    receipt?.effects.some(({ kind }) => kind === 'configuration.persisted')
                const committed =
                    acknowledged || finalizeFailed || receipt?.effects.some(({ kind }) => kind === 'plugin.published')
                const restartRequired = pluginStoreErrorRestartRequired(err)
                if (committed) {
                    if (!acknowledged) {
                        clearConfigCache()
                    }
                    showNotification(t('plugin_store.install_partial'), 'warning')
                }
                if (restartRequired) {
                    setRestartRequiredKeys(current => (current.includes(entryKey) ? current : [...current, entryKey]))
                    showNotification(t('plugin_store.restart_required_notice'), 'warning')
                }
                const uncertain =
                    failure?.mutation?.recovery || receipt?.outcome === 'uncertain' || receipt?.outcome === 'partial'
                if (committed || restartRequired || uncertain) {
                    if (!committed && !restartRequired) {
                        showNotification(getErrorMessage(err) || t('common.mutation_uncertain'), 'warning')
                    }
                    await loadStore()
                    return
                }
                showNotification(
                    getErrorMessage(err) || t(isUpdate ? 'plugin_store.update_failed' : 'plugin_store.install_failed'),
                    'error'
                )
                throw err
            } finally {
                if (isActive()) {
                    setInstallingKey('')
                }
                if (installAbortRef.current === controller) {
                    installAbortRef.current = null
                }
                release()
            }
        },
        [authGeneration, clearConfigCache, data, isCurrentConnection, loadStore, showNotification, t]
    )

    const openInstallOptions = (entry: PluginStoreEntry) => {
        if (!isCurrentConnection() || isPluginOperationBusy(authGeneration)) {
            return
        }
        setInstallEntry(entry)
        setInstallVersion('')
        if (supportsPluginVersionSelection(entry.install_type)) {
            void loadReleaseVersions(entry)
        }
    }

    const openRequestedUpdate = useEffectEvent(() => {
        const target = isRecord(location.state) ? location.state.pluginUpdate : undefined
        if (!target || !data || handledUpdateRoute.current === location.key) {
            return
        }
        const unavailable = error || loading || !isCurrentConnection()
        if (unavailable || isPluginOperationBusy(authGeneration)) {
            return
        }
        handledUpdateRoute.current = location.key
        const entry = resolvePluginStoreUpdate(
            target,
            data.plugins,
            new Set(data.source_errors?.map(({ source_id }) => source_id)),
            authGeneration
        )
        if (entry) {
            openInstallOptions(entry)
        } else {
            showNotification(t('plugin_store.update_unavailable'), 'warning')
        }
    })

    useEffect(() => {
        let active = true
        queueMicrotask(() => {
            if (active) {
                openRequestedUpdate()
            }
        })
        return () => {
            active = false
        }
    }, [data, error, loading, location.key, operationBusy])

    const closeInstallOptions = () => {
        if (installingKey || !isCurrentConnection()) {
            return
        }
        releaseAbortRef.current?.abort()
        setInstallEntry(null)
        setInstallVersion('')
        setReleaseVersions([])
        setReleaseVersionsError('')
        setReleaseVersionsLoading(false)
    }

    const confirmInstallOptions = async () => {
        if (!installEntry || error || loading) {
            return
        }
        if (!isCurrentConnection() || isPluginOperationBusy(authGeneration)) {
            return
        }
        const isUpdate = installEntry.installed && installEntry.update_available
        const version = supportsPluginVersionSelection(installEntry.install_type) ? installVersion.trim() : ''
        if (!isValidManualReleaseTag(version)) {
            showNotification(
                t('plugin_store.install_version_invalid', {
                    defaultValue: '版本号必须以数字或 v 加数字开头，且只能包含字母、数字、点号、加号和连字符',
                }),
                'error'
            )
            return
        }
        if (!isOfficialPlugin(installEntry)) {
            setGateEntry(installEntry)
            setGateIsUpdate(isUpdate)
            setGateRequestedVersion(version)
            setGateStep(1)
            setGateTyped('')
            setInstallEntry(null)
            setInstallVersion('')
            setReleaseVersions([])
            setReleaseVersionsError('')
            return
        }
        try {
            await runInstall(installEntry, isUpdate, version)
            if (!isCurrentConnection()) {
                return
            }
            setInstallEntry(null)
            setInstallVersion('')
            setReleaseVersions([])
            setReleaseVersionsError('')
        } catch {
            // runInstall 已提示错误
        }
    }

    const closeGate = () => {
        if (installingKey || !isCurrentConnection()) {
            return
        }
        setGateEntry(null)
        setGateRequestedVersion('')
        setGateStep(1)
        setGateTyped('')
    }

    const confirmGate = async () => {
        if (!gateEntry || error || loading) {
            return
        }
        if (!isCurrentConnection() || isPluginOperationBusy(authGeneration)) {
            return
        }
        if (gateStep !== 3 || gateTyped.trim() !== getPluginConfirmToken(gateEntry)) {
            return
        }
        try {
            await runInstall(gateEntry, gateIsUpdate, gateRequestedVersion)
            closeGate()
        } catch {
            // runInstall 已提示错误
        }
    }

    const storeBusy = operationBusy || loading || Boolean(error)
    const installLabel = (update: boolean) =>
        update
            ? t('plugin_store.update', { defaultValue: '更新' })
            : t('plugin_store.install', { defaultValue: '安装' })
    const renderCard = (entry: PluginStoreEntry) => {
        const entryKey = storeEntryKey(entry)
        const logo = resolvePluginAssetURL(entry.logo, apiBase)
        const repositoryURL = safePluginStoreLink(buildRepositoryURL(entry.repository))
        const display = getPluginStoreDisplay(entry, i18n.language)
        const homepageURL = display.homepage
        const isUpdate = entry.installed && entry.update_available
        const isOfficial = isOfficialPlugin(entry)
        const isInstalling = installingKey === entryKey
        const missingAuth = entry.auth_required && !entry.auth_configured
        const sourceName = isDefaultPluginStoreSource(entry)
            ? t('plugin_store.official_source', { defaultValue: '官方源' })
            : entry.source_name
        const versionText =
            isUpdate && entry.installed_version && entry.version
                ? `${formatPluginVersion(entry.installed_version)} → ${formatPluginVersion(entry.version)}`
                : formatPluginVersion(entry.installed_version || entry.version)
        const platformText = (entry.platforms ?? []).map(item => `${item.goos}/${item.goarch}`).join(', ')
        const actionDisabled = missingAuth || storeBusy
        const authHint = missingAuth
            ? t('plugin_store.auth_required_hint', { defaultValue: '需要先配置插件源认证' })
            : undefined
        const ActionIcon = isUpdate ? IconRefreshCw : IconDownload

        return (
            <Card key={entryKey} className={styles.storeCard}>
                <div className={styles.cardTop}>
                    <div className={styles.logoBox}>
                        <StoreLogo src={logo} />
                    </div>
                    <div className={styles.cardTitleBlock}>
                        <h2>{display.name}</h2>
                        <span>{entry.id}</span>
                    </div>
                    <div className={styles.badges}>
                        {!isOfficial && (
                            <span className={styles.badgeWarning}>
                                {t('plugin_store.third_party', { defaultValue: '第三方' })}
                            </span>
                        )}
                        {isUpdate ? (
                            <span className={styles.badgeWarning}>
                                {t('plugin_store.update_available', { defaultValue: '可更新' })}
                            </span>
                        ) : null}
                        {entry.installed ? (
                            <span className={styles.badgeSuccess}>
                                {t('plugin_store.installed', { defaultValue: '已安装' })}
                            </span>
                        ) : null}
                    </div>
                </div>
                {display.description && <p className={styles.description}>{display.description}</p>}
                <div className={styles.metaRow}>
                    {versionText && <span>{versionText}</span>}
                    {sourceName && <span>{sourceName}</span>}
                    {display.author && <span>{display.author}</span>}
                    {display.license && <span>{display.license}</span>}
                    {entry.install_type && <span>{entry.install_type}</span>}
                    {platformText && <span>{platformText}</span>}
                </div>
                {display.tags.length > 0 && (
                    <div className={styles.tagRow}>
                        {display.tags.map(tag => (
                            <span key={`${entryKey}-${tag}`}>{tag}</span>
                        ))}
                    </div>
                )}
                <div className={styles.cardFooter}>
                    <div className={styles.cardActions}>
                        {!entry.installed || isUpdate ? (
                            <Button
                                type="button"
                                size="sm"
                                onClick={() => openInstallOptions(entry)}
                                loading={isInstalling}
                                disabled={actionDisabled}
                                title={authHint}
                            >
                                <ActionIcon size={14} />
                                {installLabel(isUpdate)}
                            </Button>
                        ) : (
                            <Button type="button" variant="secondary" size="sm" onClick={() => navigate('/plugins')}>
                                <IconSettings size={14} />
                                {t('plugin_store.manage', { defaultValue: '管理' })}
                            </Button>
                        )}
                    </div>
                    <div className={styles.links}>
                        {repositoryURL && (
                            <a
                                href={repositoryURL}
                                target="_blank"
                                rel="noreferrer"
                                title={t('plugin_store.open_repository', { defaultValue: '打开仓库' })}
                            >
                                <IconGithub size={14} />
                            </a>
                        )}
                        {homepageURL && (
                            <a
                                href={homepageURL}
                                target="_blank"
                                rel="noreferrer"
                                title={t('plugin_store.open_homepage', { defaultValue: '打开主页' })}
                            >
                                <IconExternalLink size={14} />
                            </a>
                        )}
                    </div>
                </div>
            </Card>
        )
    }

    const gateToken = gateEntry ? getPluginConfirmToken(gateEntry) : ''
    const installIsUpdate = Boolean(installEntry?.installed && installEntry.update_available)
    const installSupportsVersion = Boolean(installEntry && supportsPluginVersionSelection(installEntry.install_type))
    const installReleasesURL = installSupportsVersion ? buildGitHubReleasesPageURL(installEntry?.repository) : ''
    const selectedReleaseVersion = releaseVersionOptions.some(option => option.value === installVersion.trim())
        ? installVersion.trim()
        : ''
    const installVersionError =
        installSupportsVersion && installVersion.trim() && !isValidManualReleaseTag(installVersion)
            ? t('plugin_store.install_version_invalid', {
                  defaultValue: '版本号必须以数字或 v 加数字开头，且只能包含字母、数字、点号、加号和连字符',
              })
            : ''

    const installTitle = installIsUpdate
        ? t('plugin_store.update_confirm_title', { defaultValue: '更新插件' })
        : t('plugin_store.install_confirm_title', { defaultValue: '安装插件' })
    const releaseHint = releaseVersionsLoading
        ? t('plugin_store.release_versions_loading', { defaultValue: '正在获取 GitHub Releases...' })
        : t('plugin_store.release_versions_empty', { defaultValue: '未获取到 GitHub Release，可手动输入版本' })
    const emptyResult = !loading && data && visiblePlugins.length === 0
    const hasPlugins = Boolean(data?.plugins.length)
    const clearFilters = () => {
        setFilter('')
        setStatusFilter('all')
    }
    return (
        <div className={styles.page}>
            <div className={styles.header}>
                <div>
                    <h1>{t('plugin_store.title', { defaultValue: '插件商店' })}</h1>
                    <p>{t('plugin_store.description', { defaultValue: '从插件源安装、更新和管理 CPA 动态插件' })}</p>
                </div>
                <Button
                    type="button"
                    variant="secondary"
                    onClick={refreshStore}
                    disabled={operationBusy}
                    loading={loading}
                >
                    <IconRefreshCw size={16} />
                    {t(error || data?.source_errors?.length ? 'common.retry' : 'common.refresh')}
                </Button>
            </div>

            <div className={styles.securityBanner}>
                <IconShield size={20} />
                <div>
                    <strong>
                        {t('plugin_store.security_banner_title', { defaultValue: '插件会在 CPA 进程内执行代码' })}
                    </strong>
                    <p>
                        {t('plugin_store.security_banner_text', {
                            defaultValue: '只安装可信来源插件；第三方插件需要额外确认来源和仓库',
                        })}
                    </p>
                </div>
            </div>

            {error && data && (
                <div className={styles.warningBox} role="status">
                    <strong>{t('plugin_store.stale')}</strong>
                    <div>{error}</div>
                </div>
            )}
            {(data?.source_errors ?? []).length > 0 && (
                <div className={styles.warningBox} role="alert">
                    <strong>{t('plugin_store.source_errors_title', { defaultValue: '部分插件源拉取失败' })}</strong>
                    {(data?.source_errors ?? []).map((sourceError, index) => (
                        <div key={`${sourceError.source_id}-${index}`}>
                            {sourceError.source_name || sourceError.source_url}: {sourceError.message}
                        </div>
                    ))}
                </div>
            )}
            {restartRequiredKeys.length > 0 && (
                <div className={styles.warningBox}>
                    {t('plugin_store.restart_required_notice', { defaultValue: '部分插件需要重启服务后生效' })}
                </div>
            )}

            <div className={styles.statsGrid}>
                <Card className={styles.statCard}>
                    <strong>{stats?.total ?? '—'}</strong>
                    <span>{t('plugin_store.stat_available', { defaultValue: '可用插件' })}</span>
                </Card>
                <Card className={styles.statCard}>
                    <strong>{stats?.installed ?? '—'}</strong>
                    <span>{t('plugin_store.filter_installed', { defaultValue: '已安装' })}</span>
                </Card>
                <Card className={styles.statCard}>
                    <strong>{stats?.updates ?? '—'}</strong>
                    <span>{t('plugin_store.filter_updates', { defaultValue: '可更新' })}</span>
                </Card>
                <Card className={styles.statCard}>
                    <strong>{data?.plugins_dir || '—'}</strong>
                    <span>{t('plugin_store.plugins_dir', { defaultValue: '插件目录' })}</span>
                </Card>
            </div>

            <div className={styles.toolbar}>
                <Input
                    type="search"
                    value={filter}
                    disabled={!hasPlugins && !filter}
                    aria-label={t('plugin_store.search_placeholder')}
                    onChange={event => setFilter(event.target.value)}
                    placeholder={t('plugin_store.search_placeholder', {
                        defaultValue: '搜索插件名称、ID、作者、标签或来源',
                    })}
                    rightElement={<IconSearch size={16} />}
                />
                <div className={styles.filterChips}>
                    {statusFilters.map(item => (
                        <button
                            key={item.key}
                            type="button"
                            className={`${styles.filterChip} ${
                                statusFilter === item.key ? styles.filterChipActive : ''
                            }`}
                            onClick={() => setStatusFilter(item.key)}
                            disabled={!hasPlugins && statusFilter === 'all'}
                            aria-pressed={statusFilter === item.key}
                        >
                            {item.label}
                            <span>{item.count ?? '—'}</span>
                        </button>
                    ))}
                </div>
            </div>

            {loading && (
                <Card>
                    <div className={styles.loadingState} role="status">
                        {t('common.loading')}
                    </div>
                </Card>
            )}
            {!loading && !data && error && (
                <EmptyState
                    title={t('plugin_store.load_failed')}
                    description={error}
                    action={
                        <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={refreshStore}
                            disabled={operationBusy}
                        >
                            {t('common.retry')}
                        </Button>
                    }
                />
            )}
            {emptyResult && hasPlugins && (
                <EmptyState
                    title={t('plugin_store.no_matches')}
                    action={
                        <Button type="button" variant="secondary" size="sm" onClick={clearFilters}>
                            {t('usage_stats.clear_filters')}
                        </Button>
                    }
                />
            )}
            {emptyResult && !hasPlugins && !error && !data.source_errors?.length && (
                <EmptyState
                    title={t('plugin_store.no_plugins')}
                    description={t('plugin_store.no_plugins_desc')}
                    action={
                        <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={refreshStore}
                            disabled={operationBusy}
                        >
                            {t('common.refresh')}
                        </Button>
                    }
                />
            )}
            {!loading && data && visiblePlugins.length > 0 && (
                <div className={styles.cardGrid}>{visiblePlugins.map(renderCard)}</div>
            )}

            <Modal
                open={installEntry !== null}
                onClose={closeInstallOptions}
                closeDisabled={Boolean(installingKey)}
                title={installEntry ? installTitle : undefined}
                footer={
                    <div className={styles.modalActions}>
                        <Button
                            type="button"
                            variant="ghost"
                            onClick={closeInstallOptions}
                            disabled={Boolean(installingKey)}
                        >
                            {t('common.cancel')}
                        </Button>
                        <Button
                            type="button"
                            onClick={confirmInstallOptions}
                            loading={Boolean(installingKey)}
                            disabled={storeBusy || Boolean(installVersionError)}
                        >
                            {installLabel(installIsUpdate)}
                        </Button>
                    </div>
                }
            >
                {installEntry && (
                    <div className={styles.installForm}>
                        <p>
                            {t('plugin_store.install_confirm_message', { defaultValue: '确认安装或更新此插件' })}:{' '}
                            {getPluginStoreDisplay(installEntry, i18n.language).name}
                        </p>
                        {installSupportsVersion && (
                            <>
                                {installReleasesURL && (
                                    <div className={styles.releasePicker}>
                                        <div className={styles.releasePickerHeader}>
                                            <span>
                                                {t('plugin_store.release_versions_label', {
                                                    defaultValue: 'GitHub Release 版本',
                                                })}
                                            </span>
                                            <button
                                                type="button"
                                                className={styles.linkButton}
                                                onClick={() => loadReleaseVersions(installEntry)}
                                                disabled={releaseVersionsLoading || Boolean(installingKey)}
                                            >
                                                {releaseVersionsLoading
                                                    ? t('common.loading')
                                                    : t('plugin_store.release_versions_reload', {
                                                          defaultValue: '重新获取',
                                                      })}
                                            </button>
                                        </div>
                                        {releaseVersionOptions.length > 0 ? (
                                            <Select
                                                value={selectedReleaseVersion}
                                                options={releaseVersionOptions}
                                                onChange={setInstallVersion}
                                                placeholder={t('plugin_store.release_versions_placeholder', {
                                                    defaultValue: '选择 GitHub Release tag',
                                                })}
                                                disabled={releaseVersionsLoading || Boolean(installingKey)}
                                            />
                                        ) : (
                                            <p>{releaseHint}</p>
                                        )}
                                        {releaseVersionsError && (
                                            <div className="error-box">{releaseVersionsError}</div>
                                        )}
                                        <a href={installReleasesURL} target="_blank" rel="noreferrer">
                                            {t('plugin_store.open_releases', { defaultValue: '打开 GitHub Releases' })}
                                        </a>
                                    </div>
                                )}
                                <Input
                                    label={t('plugin_store.install_version_label', { defaultValue: '指定版本' })}
                                    value={installVersion}
                                    onChange={event => setInstallVersion(event.target.value)}
                                    placeholder={
                                        installEntry.version
                                            ? formatPluginVersion(installEntry.version)
                                            : t('plugin_store.install_version_latest', { defaultValue: '最新版本' })
                                    }
                                    hint={t('plugin_store.install_version_hint', {
                                        defaultValue: '留空安装插件源提供的默认版本；也可以手动输入 GitHub release tag',
                                    })}
                                    error={installVersionError}
                                    spellCheck={false}
                                />
                            </>
                        )}
                    </div>
                )}
            </Modal>

            <Modal
                open={gateEntry !== null}
                onClose={closeGate}
                closeDisabled={Boolean(installingKey)}
                title={gateEntry ? t('plugin_store.gate_title', { defaultValue: '第三方插件确认' }) : undefined}
                footer={
                    <div className={styles.modalActions}>
                        <Button type="button" variant="ghost" onClick={closeGate} disabled={Boolean(installingKey)}>
                            {t('common.cancel')}
                        </Button>
                        {gateStep < 3 ? (
                            <Button type="button" variant="secondary" onClick={() => setGateStep(step => step + 1)}>
                                {t('common.next', { defaultValue: '下一步' })}
                            </Button>
                        ) : (
                            <Button
                                type="button"
                                variant="danger"
                                onClick={confirmGate}
                                disabled={storeBusy || gateTyped.trim() !== gateToken}
                                loading={Boolean(installingKey)}
                            >
                                {installLabel(gateIsUpdate)}
                            </Button>
                        )}
                    </div>
                }
            >
                {gateEntry && (
                    <div className={styles.gateBody}>
                        <strong>{getPluginStoreDisplay(gateEntry, i18n.language).name}</strong>
                        {gateStep === 1 && (
                            <p>
                                {t('plugin_store.gate_step1_text', {
                                    defaultValue: '这是第三方插件，插件代码不属于官方来源',
                                })}
                            </p>
                        )}
                        {gateStep === 2 && (
                            <p>
                                {t('plugin_store.gate_step2_text', {
                                    defaultValue: '安装后插件会在 CPA 进程内加载，具备访问请求和配置的能力',
                                })}
                            </p>
                        )}
                        {gateStep === 3 && (
                            <Input
                                label={t('plugin_store.gate_step3_prompt', {
                                    token: gateToken,
                                    defaultValue: `输入 ${gateToken} 确认安装`,
                                })}
                                value={gateTyped}
                                onChange={event => setGateTyped(event.target.value)}
                                spellCheck={false}
                            />
                        )}
                    </div>
                )}
            </Modal>
        </div>
    )
}

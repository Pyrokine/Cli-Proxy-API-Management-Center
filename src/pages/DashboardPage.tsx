import { usePageTransitionLayer } from '@/components/common/PageTransitionLayer'
import { IconBot, IconKey, IconSatellite, IconSidebarProviders } from '@/components/ui/icons'
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh'
import { apiClient, apiKeysApi, authFilesApi, providersApi } from '@/services/api'
import { useAuthStore, useConfigStore, useModelsStore } from '@/stores'
import { useTimezoneStore } from '@/stores/useTimezoneStore'
import { formatDateTime } from '@/utils/format'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import styles from './DashboardPage.module.scss'
import { DashboardPageClientGuide } from './DashboardPageClientGuide'

interface QuickStat {
    label: string
    value: number | string
    icon: ReactNode
    path: string
    loading?: boolean
    sublabel?: string
}

interface ProviderStats {
    interactions: number | null
    vertex: number | null
    xai: number | null
    gemini: number | null
    codex: number | null
    meta: number | null
    claude: number | null
    openai: number | null
}

type TimeOfDay = 'morning' | 'afternoon' | 'evening' | 'night'

function getTimeOfDay(time: Date, timezone?: string): TimeOfDay {
    const hour = timezone
        ? Number(time.toLocaleTimeString('en-US', { timeZone: timezone, hour: 'numeric', hourCycle: 'h23' }))
        : time.getHours()
    const morning = 5
    const afternoon = 12
    const evening = 17
    const night = 21
    if (!Number.isFinite(hour) || hour < morning || hour >= night) {
        return 'night'
    }
    if (hour < afternoon) {
        return 'morning'
    }
    return hour < evening ? 'afternoon' : 'evening'
}

export function DashboardPage() {
    const { t, i18n } = useTranslation()
    const timezone = useTimezoneStore(state => state.timezone) || undefined
    const transitionLayer = usePageTransitionLayer()
    const pageLayerStatus = transitionLayer?.status ?? 'current'
    const connectionStatus = useAuthStore(state => state.connectionStatus)
    const serverVersion = useAuthStore(state => state.serverVersion)
    const serverBuildDate = useAuthStore(state => state.serverBuildDate)
    const apiBase = useAuthStore(state => state.apiBase)
    const config = useConfigStore(state => state.config)

    const models = useModelsStore(state => state.runtimeModels)
    const modelsLoading = useModelsStore(state => state.runtimeLoading)
    const modelsError = useModelsStore(state => state.runtimeError)
    const fetchModelsFromStore = useModelsStore(state => state.fetchRuntimeModels)

    const [stats, setStats] = useState<{
        apiKeys: number | null
        authFiles: number | null
        services: number | null
        anonymous: number | null
    }>({
        apiKeys: null,
        authFiles: null,
        services: null,
        anonymous: null,
    })

    const [providerStats, setProviderStats] = useState<ProviderStats>({
        interactions: null,
        vertex: null,
        xai: null,
        gemini: null,
        codex: null,
        meta: null,
        claude: null,
        openai: null,
    })

    const [loading, setLoading] = useState(true)
    const [modelsRequestLoading, setModelsRequestLoading] = useState(false)
    const [currentTime, setCurrentTime] = useState(() => new Date())
    const timeOfDay = getTimeOfDay(currentTime, timezone)

    const statsRequestGeneration = useRef(0)
    const modelsRequestGeneration = useRef(0)
    const invalidateRequests = useCallback(() => {
        ++statsRequestGeneration.current
        ++modelsRequestGeneration.current
    }, [])

    useEffect(() => {
        const id = window.setInterval(() => setCurrentTime(new Date()), 60_000)
        return () => window.clearInterval(id)
    }, [])

    const fetchModels = useCallback(
        async (forceRefresh = false) => {
            ++modelsRequestGeneration.current
            const requestGeneration = modelsRequestGeneration.current
            const authGeneration = apiClient.getAuthGeneration()
            if (pageLayerStatus !== 'current') {
                return
            }
            if (connectionStatus !== 'connected' || !apiBase) {
                setModelsRequestLoading(false)
                return
            }

            setModelsRequestLoading(true)
            try {
                await fetchModelsFromStore(apiBase, forceRefresh)
            } catch (error) {
                // 共享状态保存的请求错误会显示在模型统计卡片中
                if (
                    forceRefresh &&
                    requestGeneration === modelsRequestGeneration.current &&
                    authGeneration === apiClient.getAuthGeneration()
                ) {
                    throw error
                }
            } finally {
                if (
                    requestGeneration === modelsRequestGeneration.current &&
                    authGeneration === apiClient.getAuthGeneration()
                ) {
                    setModelsRequestLoading(false)
                }
            }
        },
        [pageLayerStatus, connectionStatus, apiBase, fetchModelsFromStore]
    )

    const fetchStats = useCallback(
        async (forceRefresh = false) => {
            ++statsRequestGeneration.current
            const requestGeneration = statsRequestGeneration.current
            const authGeneration = apiClient.getAuthGeneration()
            if (pageLayerStatus !== 'current' || connectionStatus !== 'connected' || !apiBase) {
                return
            }
            const isCurrent = () =>
                requestGeneration === statsRequestGeneration.current && authGeneration === apiClient.getAuthGeneration()
            setLoading(true)
            setStats({ apiKeys: null, authFiles: null, services: null, anonymous: null })
            try {
                const results = await Promise.allSettled([
                    apiKeysApi.list(),
                    authFilesApi.list(),
                    providersApi.getGeminiKeys(),
                    providersApi.getCodexConfigs(),
                    providersApi.getMetaConfigs(),
                    providersApi.getClaudeConfigs(),
                    providersApi.getOpenAIProviders(),
                    providersApi.getInteractionsKeys(),
                    providersApi.getVertexConfigs(),
                    providersApi.getXAIConfigs(),
                ])
                if (!isCurrent()) {
                    return
                }
                const [
                    keysRes,
                    filesRes,
                    geminiRes,
                    codexRes,
                    metaRes,
                    claudeRes,
                    openaiRes,
                    interactionsRes,
                    vertexRes,
                    xaiRes,
                ] = results
                const count = (result: PromiseSettledResult<readonly unknown[]>) =>
                    result.status === 'fulfilled' ? result.value.length : null
                setStats({
                    apiKeys: count(keysRes),
                    authFiles: filesRes.status === 'fulfilled' ? filesRes.value.files.length : null,
                    services: count(openaiRes),
                    anonymous:
                        openaiRes.status === 'fulfilled'
                            ? openaiRes.value.filter(provider =>
                                  provider.apiKeyEntries.every(entry => !entry.apiKey.trim())
                              ).length
                            : null,
                })
                setProviderStats({
                    gemini: count(geminiRes),
                    codex: count(codexRes),
                    meta: count(metaRes),
                    claude: count(claudeRes),
                    openai:
                        openaiRes.status === 'fulfilled'
                            ? openaiRes.value.reduce(
                                  (total, provider) =>
                                      total + provider.apiKeyEntries.filter(entry => entry.apiKey.trim()).length,
                                  0
                              )
                            : null,
                    interactions: count(interactionsRes),
                    vertex: count(vertexRes),
                    xai: count(xaiRes),
                })
                const failure = results.find(result => result.status === 'rejected')
                if (forceRefresh && failure?.status === 'rejected') {
                    throw failure.reason
                }
            } finally {
                if (isCurrent()) {
                    setLoading(false)
                }
            }
        },
        [apiBase, connectionStatus, pageLayerStatus]
    )

    const handleRefresh = useCallback(async () => {
        const results = await Promise.allSettled([fetchStats(true), fetchModels(true)])
        const failure = results.find(result => result.status === 'rejected')
        if (failure?.status === 'rejected') {
            throw failure.reason
        }
    }, [fetchStats, fetchModels])
    useHeaderRefresh(pageLayerStatus === 'current' ? handleRefresh : null)

    useEffect(() => {
        let cancelled = false
        queueMicrotask(() => {
            if (cancelled || pageLayerStatus !== 'current') {
                return
            }
            if (connectionStatus === 'connected' && apiBase) {
                void fetchStats()
                void fetchModels()
            } else {
                setLoading(false)
            }
        })
        return () => {
            cancelled = true
            invalidateRequests()
        }
    }, [apiBase, connectionStatus, fetchStats, fetchModels, invalidateRequests, pageLayerStatus])

    const providerCounts = Object.values(providerStats)
    const providerStatsReady = providerCounts.every(count => count !== null)
    const totalProviderKeys = providerStatsReady ? providerCounts.reduce((total, count) => total + (count ?? 0), 0) : 0
    const totalCredentials = providerStatsReady && stats.authFiles !== null ? totalProviderKeys + stats.authFiles : null
    const statsReadFailed = connectionStatus === 'connected' && !loading ? t('dashboard.stats_read_failed') : undefined

    const quickStats: QuickStat[] = [
        {
            label: t('dashboard.client_api_keys'),
            value: stats.apiKeys ?? '-',
            icon: <IconKey size={24} />,
            path: '/config',
            loading: loading && stats.apiKeys === null,
            sublabel: stats.apiKeys === null ? statsReadFailed : t('nav.config_management'),
        },
        {
            label: t('dashboard.total_credentials'),
            value: loading || totalCredentials === null ? '-' : totalCredentials,
            icon: <IconBot size={24} />,
            path: '/credentials',
            loading: loading,
            sublabel:
                totalCredentials === null
                    ? statsReadFailed
                    : t('dashboard.credentials_detail', {
                          apiKeys: totalProviderKeys,
                          authFiles: stats.authFiles ?? 0,
                      }),
        },
        {
            label: t('daily_tools.compatible_services'),
            value: stats.services ?? '-',
            icon: <IconSidebarProviders size={24} />,
            path: '/credentials',
            loading,
            sublabel:
                stats.services !== null && stats.anonymous !== null && providerStats.openai !== null
                    ? t('daily_tools.service_keys', { keys: providerStats.openai, anonymous: stats.anonymous })
                    : statsReadFailed,
        },
        {
            label: t('dashboard.available_models'),
            value: modelsRequestLoading || modelsLoading || modelsError ? '-' : models.length,
            icon: <IconSatellite size={24} />,
            path: '/system',
            loading: modelsRequestLoading || modelsLoading,
            sublabel: modelsError || t('dashboard.available_models_desc'),
        },
    ]

    const routingStrategyRaw = config?.routingStrategy?.trim() || ''
    const routingStrategyBadges = [
        ['round-robin', 'basic_settings.routing_strategy_round_robin', styles.configBadgeRoundRobin],
        [
            'weighted-round-robin',
            'basic_settings.routing_strategy_weighted_round_robin',
            styles.configBadgeWeightedRoundRobin,
        ],
        ['quota-aware', 'basic_settings.routing_strategy_quota_aware', styles.configBadgeQuotaAware],
        ['fill-first', 'basic_settings.routing_strategy_fill_first', styles.configBadgeFillFirst],
    ] as const
    const routingStrategyBadge = routingStrategyBadges.find(([name]) => name === routingStrategyRaw)
    const routingStrategyDisplay = routingStrategyBadge ? t(routingStrategyBadge[1]) : routingStrategyRaw || '-'
    const routingStrategyBadgeClass = routingStrategyBadge?.[2] ?? styles.configBadgeUnknown
    const connectionBadge = {
        connected: [styles.connected, 'common.connected'],
        connecting: [styles.connecting, 'common.connecting'],
        disconnected: [styles.disconnected, 'common.disconnected'],
        error: [styles.disconnected, 'daily_tools.connection_error'],
    } as const
    const [connectionClass, connectionLabel] = connectionBadge[connectionStatus]
    const greetingKey = `dashboard.greeting_${timeOfDay}`
    const caringKey = `dashboard.caring_${timeOfDay}`
    const formattedDate = currentTime.toLocaleDateString(i18n.language, {
        timeZone: timezone,
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
    })
    const formattedTime = currentTime.toLocaleTimeString(i18n.language, {
        timeZone: timezone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
    })

    return (
        <div className={styles.dashboard}>
            <div className={styles.header}>
                <div>
                    <span className={styles.heroGreeting}>{t(greetingKey)}</span>
                    <h1 className={styles.title}>{t('dashboard.welcome_back')}</h1>
                    <p className={styles.subtitle}>{t(caringKey)}</p>
                </div>
                <div className={styles.dateTimeBlock}>
                    <span className={styles.time}>{formattedTime}</span>
                    <span className={styles.date}>{formattedDate}</span>
                </div>
            </div>

            <div className={styles.connectionCard}>
                <div className={styles.connectionStatus}>
                    <span className={`${styles.statusDot} ${connectionClass}`} />
                    <span className={styles.statusText}>{t(connectionLabel)}</span>
                </div>
                <div className={styles.connectionInfo}>
                    <span className={styles.serverUrl}>{apiBase || '-'}</span>
                    {serverVersion && (
                        <span className={styles.serverVersion}>v{serverVersion.trim().replace(/^[vV]+/, '')}</span>
                    )}
                    {serverBuildDate && (
                        <span className={styles.buildDate}>{formatDateTime(serverBuildDate, i18n.language)}</span>
                    )}
                </div>
            </div>

            <div className={styles.statsGrid}>
                {quickStats.map(stat => (
                    <Link key={stat.label} to={stat.path} className={styles.statCard}>
                        <div className={styles.statIcon}>{stat.icon}</div>
                        <div className={styles.statContent}>
                            <span className={styles.statValue}>{stat.loading ? '...' : stat.value}</span>
                            <span className={styles.statLabel}>{stat.label}</span>
                            {stat.sublabel && !stat.loading && (
                                <span className={styles.statSublabel}>{stat.sublabel}</span>
                            )}
                        </div>
                    </Link>
                ))}
            </div>

            {connectionStatus === 'connected' && apiBase && (
                <DashboardPageClientGuide key={apiBase} apiBase={apiBase} />
            )}

            {config && (
                <div className={styles.section}>
                    <h2 className={styles.sectionTitle}>{t('dashboard.current_config')}</h2>
                    <div className={styles.configGrid}>
                        <div className={styles.configItem}>
                            <span className={styles.configLabel}>{t('basic_settings.debug_enable')}</span>
                            <span
                                className={`${styles.configValue} ${config.debug ? styles.enabled : styles.disabled}`}
                            >
                                {config.debug ? t('common.yes') : t('common.no')}
                            </span>
                        </div>
                        <div className={styles.configItem}>
                            <span className={styles.configLabel}>{t('basic_settings.usage_statistics_enable')}</span>
                            <span
                                className={`${styles.configValue} ${
                                    config.usageStatisticsEnabled ? styles.enabled : styles.disabled
                                }`}
                            >
                                {config.usageStatisticsEnabled ? t('common.yes') : t('common.no')}
                            </span>
                        </div>
                        <div className={styles.configItem}>
                            <span className={styles.configLabel}>{t('basic_settings.logging_to_file_enable')}</span>
                            <span
                                className={`${styles.configValue} ${
                                    config.loggingToFile ? styles.enabled : styles.disabled
                                }`}
                            >
                                {config.loggingToFile ? t('common.yes') : t('common.no')}
                            </span>
                        </div>
                        <div className={styles.configItem}>
                            <span className={styles.configLabel}>{t('basic_settings.retry_count_label')}</span>
                            <span className={styles.configValue}>{config.requestRetry ?? 0}</span>
                        </div>
                        <div className={styles.configItem}>
                            <span className={styles.configLabel}>{t('basic_settings.ws_auth_enable')}</span>
                            <span
                                className={`${styles.configValue} ${config.wsAuth ? styles.enabled : styles.disabled}`}
                            >
                                {config.wsAuth ? t('common.yes') : t('common.no')}
                            </span>
                        </div>
                        <div className={styles.configItem}>
                            <span className={styles.configLabel}>{t('dashboard.routing_strategy')}</span>
                            <span className={`${styles.configBadge} ${routingStrategyBadgeClass}`}>
                                {routingStrategyDisplay}
                            </span>
                        </div>
                        {config.proxyUrl && (
                            <div className={`${styles.configItem} ${styles.configItemFull}`}>
                                <span className={styles.configLabel}>{t('basic_settings.proxy_url_label')}</span>
                                <span className={styles.configValueMono}>{config.proxyUrl}</span>
                            </div>
                        )}
                    </div>
                    <Link to="/config" className={styles.viewMoreLink}>
                        {t('dashboard.edit_settings')} →
                    </Link>
                </div>
            )}
        </div>
    )
}

import { usePageTransitionLayer } from '@/components/common/PageTransitionLayer'
import { EmptyState } from '@/components/ui/EmptyState'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tabs } from '@/components/ui/Tabs'
import {
    EventsTab,
    FilterBar,
    OverviewTab,
    SettingsTab,
    usageSummaryRequestKey,
    useUsageData,
    useUsagePerformance,
    useUsageSummary,
} from '@/components/usage'
import { useAuthFileMap } from '@/components/usage/hooks/useAuthFileMap'
import type { UsagePayload } from '@/components/usage/hooks/useUsageData'
import {
    failureSelection,
    type OpenFailures,
    restoreUsagePosition,
    type UsageSelection,
    type UsageTab,
    useUsageNavigation,
} from '@/components/usage/hooks/useUsageNavigation'
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { apiKeyAliasApi } from '@/services/api/apiKeys'
import { providersApi } from '@/services/api/providers'
import { type RequestSpeed, usageApi, type UsagePerformance, type UsageSummary } from '@/services/api/usage'
import { useConfigStore } from '@/stores'
import type { OpenAIProviderConfig } from '@/types'
import { DAY_MS, HOUR_MS } from '@/utils/time/durations'
import { type ChartDimension, filterUsageByDateRange, filterUsageBySelections } from '@/utils/usage'
import {
    CategoryScale,
    Chart as ChartJS,
    Filler,
    Legend,
    LinearScale,
    LineElement,
    PointElement,
    Title,
    Tooltip,
} from 'chart.js'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import styles from './UsagePage.module.scss'

// Register Chart.js components
ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, Title, Tooltip, Legend, Filler)

const DEFAULT_PRESET_DAYS = 30
const DEFAULT_PRESET = `${DEFAULT_PRESET_DAYS}d`
const HEATMAP_HOURS_PER_PAGE = 1600
const ACTIVE_TAB_STORAGE_KEY = 'cli-proxy-usage-active-tab-v1'
// Earliest timestamp representable by the usage store's Unix nanoseconds.
const ALL_PRESET_PLACEHOLDER_FROM = '1677-09-21T00:12:43.145224192Z'

type UsageDateRange = { from: string; to: string }

function initActiveTab(): UsageTab {
    try {
        if (typeof localStorage !== 'undefined') {
            const raw = localStorage.getItem(ACTIVE_TAB_STORAGE_KEY)
            if (raw === 'overview' || raw === 'events' || raw === 'settings') {
                return raw
            }
        }
    } catch {
        /* ignore */
    }
    return 'overview'
}

function initDateRange(): { from: string; to: string; preset: string } {
    const now = new Date()
    return {
        from: new Date(now.getTime() - DEFAULT_PRESET_DAYS * DAY_MS).toISOString(),
        to: now.toISOString(),
        preset: DEFAULT_PRESET,
    }
}

/** Calculate chart hour window from the date range span. */
function calcHourWindow(from: string, to: string): number | undefined {
    const fromMs = new Date(from).getTime()
    const toMs = new Date(to).getTime()
    if (Number.isNaN(fromMs) || Number.isNaN(toMs)) {
        return undefined
    }
    const hours = (toMs - fromMs) / HOUR_MS
    if (hours <= 0) {
        return undefined
    }
    return Math.ceil(hours)
}

function getHeatmapPage(from: string, to: string, offset: number) {
    const fromMs = Date.parse(from)
    const toMs = Date.parse(to)
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) {
        return { from, to, page: 1, pageCount: 1 }
    }
    const ascending = fromMs <= toMs
    const firstHour = Math.floor((ascending ? fromMs : toMs) / HOUR_MS)
    const lastHour = Math.floor((ascending ? toMs : fromMs) / HOUR_MS)
    const firstDate = ascending ? from : to
    const lastDate = ascending ? to : from
    const hours = lastHour - firstHour + 1
    const pageCount = Math.ceil(hours / HEATMAP_HOURS_PER_PAGE)
    const page = Math.max(1, pageCount - offset)
    const startHour = firstHour + Math.floor(((page - 1) * hours) / pageCount)
    const endHour = firstHour + Math.floor((page * hours) / pageCount) - 1
    return {
        from: startHour === firstHour ? firstDate : new Date(startHour * HOUR_MS).toISOString(),
        // CPA includes both bounds at nanosecond precision; adjacent pages must not share a bucket.
        to:
            endHour === lastHour
                ? lastDate
                : new Date((endHour + 1) * HOUR_MS - 1).toISOString().replace('Z', '999999Z'),
        page,
        pageCount,
    }
}

function onVisibilityChange(notify: () => void) {
    document.addEventListener('visibilitychange', notify)
    return () => document.removeEventListener('visibilitychange', notify)
}

export function UsagePage() {
    const { t } = useTranslation()
    const { key, initial, position, onBack, remember } = useUsageNavigation()
    const layer = usePageTransitionLayer()
    const visible = useSyncExternalStore(
        onVisibilityChange,
        () => document.visibilityState !== 'hidden',
        () => true
    )
    if (!initial) {
        return (
            <EmptyState
                title={t('usageui_tools.invalid_link')}
                action={
                    <Link to="/usage" replace>
                        {t('usage_stats.title')}
                    </Link>
                }
            />
        )
    }
    return (
        <UsageView
            key={key}
            initial={initial}
            position={position}
            active={visible && (!layer || layer.status === 'current')}
            onBack={onBack}
            remember={remember}
        />
    )
}

type UsageViewProps = Pick<ReturnType<typeof useUsageNavigation>, 'position' | 'remember' | 'onBack'> & {
    initial: Partial<UsageSelection>
    active: boolean
}

function UsageView({ initial, active, position, onBack, remember }: UsageViewProps) {
    const { t } = useTranslation()
    const isMobile = useMediaQuery('(max-width: 768px)')
    const config = useConfigStore(state => state.config)

    const pageRef = useRef<HTMLDivElement>(null)
    const pendingRestore = useRef(position)
    const focusBackButton = useRef(Boolean(onBack))
    const [dateRange, setDateRange] = useState(() => initial.dateRange ?? initDateRange())
    const [heatmapPageOffset, setHeatmapPageOffset] = useState(initial.heatmapPageOffset ?? 0)
    const [selectedModels, setSelectedModels] = useState<string[]>(initial.models ?? [])
    const [selectedCredentials, setSelectedCredentials] = useState<string[]>(initial.credentials ?? [])
    const [selectedApiKeys, setSelectedApiKeys] = useState<string[]>(initial.apiKeys ?? [])
    const [selectedEventStatus, setSelectedEventStatus] = useState(initial.status ?? '')
    const [selectedEventSpeeds, setSelectedEventSpeeds] = useState<RequestSpeed[]>(initial.speeds ?? [])
    const [selectedEventRequestedSpeeds, setSelectedEventRequestedSpeeds] = useState<RequestSpeed[]>(
        initial.requestedSpeeds ?? []
    )
    const [aliases, setAliases] = useState<Record<string, string>>({})
    const [activeTab, setActiveTabState] = useState<UsageTab>(() => initial.tab ?? initActiveTab())
    const usageStatsTabActive = active && activeTab !== 'settings'
    const overviewActive = active && activeTab === 'overview'
    const { authFileMap, authFileMapLoading } = useAuthFileMap(usageStatsTabActive)
    const [liveWindowAnchorMs, setLiveWindowAnchorMs] = useState(() => Date.now())
    const [wasActive, setWasActive] = useState(active)
    if (wasActive !== active) {
        setWasActive(active)
        if (overviewActive) {
            setLiveWindowAnchorMs(Date.now)
        }
    }
    const [summaryRefreshToken, setSummaryRefreshToken] = useState(0)
    const [eventsRefreshToken, setEventsRefreshToken] = useState(0)
    const [eventsVisibleDateRange, setEventsVisibleDateRange] = useState<{
        base: UsageDateRange
        range: UsageDateRange
    } | null>(null)
    const [openaiProvidersForUsage, setOpenaiProvidersForUsage] = useState<OpenAIProviderConfig[] | null>(null)

    // Data hook
    const handleUsageViewsRefresh = useCallback(async () => {
        setLiveWindowAnchorMs(Date.now())
        setSummaryRefreshToken(prev => prev + 1)
        setEventsRefreshToken(prev => prev + 1)
    }, [])

    const {
        usage,
        loading,
        error,
        lastRefreshedAt,
        modelPrices,
        handleExport,
        handleImport,
        handleImportChange,
        backupPasswordDialog,
        importInputRef,
        exporting,
        importing,
    } = useUsageData({
        enabled: false,
        loadModelPricesEnabled: overviewActive,
        onAfterImport: handleUsageViewsRefresh,
        onAfterPricesSaved: handleUsageViewsRefresh,
    })

    // Auto-derive chart dimension from filter state (priority: model > api_key > credential)
    let chartDimension: ChartDimension = 'total'
    if (selectedModels.length > 0) {
        chartDimension = 'model'
    } else if (selectedApiKeys.length > 0) {
        chartDimension = 'api_key'
    } else if (selectedCredentials.length > 0) {
        chartDimension = 'credential'
    }

    // noinspection DuplicatedCode
    useEffect(() => {
        if (!usageStatsTabActive) {
            return
        }
        let cancelled = false
        apiKeyAliasApi
            .list()
            .then(data => {
                if (!cancelled) {
                    setAliases(data)
                }
            })
            .catch(err => {
                console.warn('Failed to load API key aliases:', err)
            })
        return () => {
            cancelled = true
        }
    }, [usageStatsTabActive])

    useEffect(() => {
        if (!usageStatsTabActive) {
            return
        }
        let cancelled = false
        providersApi
            .getOpenAIProviders()
            .then(data => {
                if (!cancelled) {
                    setOpenaiProvidersForUsage(data)
                }
            })
            .catch(() => {
                if (!cancelled) {
                    console.warn('Failed to load OpenAI providers for usage')
                    setOpenaiProvidersForUsage(null)
                }
            })
        return () => {
            cancelled = true
        }
    }, [usageStatsTabActive, config?.openaiCompatibility])

    const handleDateRangeChange = useCallback((from: string, to: string, preset?: string) => {
        setDateRange({ from, to, preset: preset ?? '' })
        setHeatmapPageOffset(0)
        setLiveWindowAnchorMs(Date.now())
    }, [])

    const handleRefresh = useCallback(() => {
        const refreshAnchorMs = Date.now()
        setLiveWindowAnchorMs(refreshAnchorMs)

        setDateRange(prev => {
            const presetDays: Record<string, number> = { '24h': 1, '7d': 7, '30d': 30 }
            const days = presetDays[prev.preset] ?? 0
            if (days > 0) {
                return {
                    ...prev,
                    from: new Date(refreshAnchorMs - days * 24 * 60 * 60 * 1000).toISOString(),
                    to: new Date(refreshAnchorMs).toISOString(),
                }
            }
            return prev.preset === 'all' ? { ...prev, to: new Date(refreshAnchorMs).toISOString() } : prev
        })

        setSummaryRefreshToken(prev => prev + 1)
        if (activeTab === 'events') {
            setEventsRefreshToken(prev => prev + 1)
        }
    }, [activeTab])

    const isAllPreset = dateRange.preset === 'all'
    const effectiveDateTo = dateRange.to
    const requestFilters = useMemo(
        () =>
            ({
                api_key_identity: 'canonical' as const,
                model: selectedModels.length > 0 ? selectedModels.join(',') : undefined,
                api_key: selectedApiKeys.length > 0 ? selectedApiKeys : undefined,
                credential: selectedCredentials.length > 0 ? selectedCredentials.join(',') : undefined,
                speed: selectedEventSpeeds.length > 0 ? selectedEventSpeeds : undefined,
                requested_speed: selectedEventRequestedSpeeds.length > 0 ? selectedEventRequestedSpeeds : undefined,
                status:
                    selectedEventStatus === 'failure' || selectedEventStatus === 'success'
                        ? selectedEventStatus
                        : undefined,
            }) as const,
        [
            selectedModels,
            selectedApiKeys,
            selectedCredentials,
            selectedEventSpeeds,
            selectedEventRequestedSpeeds,
            selectedEventStatus,
        ]
    )
    const allSummaryResolutionKey = JSON.stringify([effectiveDateTo, requestFilters, summaryRefreshToken])
    const [allSummaryResolution, setAllSummaryResolution] = useState<{
        key: string
        from?: string
        error?: string
    } | null>(null)
    const resolvedAll =
        isAllPreset && allSummaryResolution?.key === allSummaryResolutionKey ? allSummaryResolution : null
    const rangeResolutionLoading = isAllPreset && !resolvedAll
    const rangeResolutionError = resolvedAll?.error
    const rangeEmpty = resolvedAll !== null && !resolvedAll.from && !rangeResolutionError
    const effectiveDateFrom = isAllPreset ? (resolvedAll?.from ?? '') : dateRange.from
    const effectiveRangeReady = !isAllPreset || Boolean(resolvedAll?.from)
    const hourWindowHours = calcHourWindow(effectiveDateFrom, effectiveDateTo)
    const summaryGranularity: 'hourly' | 'daily' = (hourWindowHours ?? 0) > 7 * 24 ? 'daily' : 'hourly'
    const hasSelectionFilters = Boolean(
        requestFilters.model ||
        requestFilters.credential ||
        requestFilters.api_key ||
        requestFilters.speed ||
        requestFilters.requested_speed ||
        requestFilters.status
    )
    const failuresOnly = requestFilters.status === 'failure'

    useEffect(() => {
        if (!isAllPreset || !usageStatsTabActive) {
            return
        }
        const controller = new AbortController()

        void usageApi
            .getEvents(
                {
                    from: ALL_PRESET_PLACEHOLDER_FROM,
                    to: effectiveDateTo,
                    page: 1,
                    page_size: 1,
                    api_key_identity: requestFilters.api_key_identity,
                    model: requestFilters.model,
                    source: requestFilters.credential,
                    api_key: requestFilters.api_key,
                    status: requestFilters.status,
                    speed: requestFilters.speed,
                    requested_speed: requestFilters.requested_speed,
                    sort: 'timestamp',
                    order: 'asc',
                    view: 'compact',
                },
                { signal: controller.signal }
            )
            .then(response => {
                if (!controller.signal.aborted) {
                    const timestamp = response.events[0]?.timestamp
                    if (response.total > 0 && (!timestamp || !Number.isFinite(Date.parse(timestamp)))) {
                        throw new Error(
                            t('usage_stats.range_start_unavailable', {
                                defaultValue: 'Could not find the first request time',
                            })
                        )
                    }
                    setAllSummaryResolution({ key: allSummaryResolutionKey, from: timestamp })
                }
            })
            .catch((failure: unknown) => {
                if (!controller.signal.aborted) {
                    setAllSummaryResolution({
                        key: allSummaryResolutionKey,
                        error: failure instanceof Error ? failure.message : String(failure),
                    })
                }
            })

        return () => controller.abort()
    }, [isAllPreset, usageStatsTabActive, allSummaryResolutionKey, effectiveDateTo, requestFilters, t])

    const summaryParams = useMemo(
        () => ({
            ...requestFilters,
            from: effectiveDateFrom,
            to: effectiveDateTo,
            granularity: summaryGranularity,
            groups: chartDimension === 'total' ? ('none' as const) : ('all' as const),
        }),
        [requestFilters, effectiveDateFrom, effectiveDateTo, summaryGranularity, chartDimension]
    )
    const {
        summary,
        loading: summaryLoading,
        error: summaryError,
    } = useUsageSummary(summaryParams, {
        enabled: overviewActive && effectiveRangeReady,
        refreshToken: summaryRefreshToken,
    })

    const performanceParams = useMemo(
        () => ({
            ...requestFilters,
            from: effectiveDateFrom,
            to: effectiveDateTo,
            granularity: summaryGranularity,
            ...(chartDimension === 'total' ? {} : { group_by: chartDimension }),
        }),
        [requestFilters, effectiveDateFrom, effectiveDateTo, summaryGranularity, chartDimension]
    )
    const hasRange = Boolean(effectiveDateFrom && effectiveDateTo)
    const performanceEnabled = overviewActive && effectiveRangeReady && hasRange && !failuresOnly
    const {
        performance,
        loading: performanceLoading,
        error: performanceError,
    } = useUsagePerformance(performanceParams, {
        enabled: performanceEnabled,
        refreshToken: summaryRefreshToken,
    })

    const liveSummaryRange = useMemo(
        () => ({
            from: new Date(liveWindowAnchorMs - HOUR_MS).toISOString(),
            to: new Date(liveWindowAnchorMs).toISOString(),
        }),
        [liveWindowAnchorMs]
    )

    const liveSummaryParams = useMemo(
        () => ({
            ...requestFilters,
            ...liveSummaryRange,
            granularity: 'hourly' as const,
            groups: chartDimension === 'total' ? ('none' as const) : ('all' as const),
        }),
        [requestFilters, liveSummaryRange, chartDimension]
    )
    const livePerformanceParams = useMemo(
        () => ({ ...requestFilters, ...liveSummaryRange, granularity: 'hourly' as const }),
        [requestFilters, liveSummaryRange]
    )
    const {
        performance: livePerformance,
        loading: livePerformanceLoading,
        error: livePerformanceError,
    } = useUsagePerformance(livePerformanceParams, {
        enabled: performanceEnabled,
        refreshToken: summaryRefreshToken,
    })
    const reuseSummaryForLive = usageSummaryRequestKey(summaryParams) === usageSummaryRequestKey(liveSummaryParams)
    const {
        summary: requestedLiveSummary,
        loading: requestedLiveSummaryLoading,
        error: requestedLiveSummaryError,
    } = useUsageSummary(liveSummaryParams, {
        enabled: overviewActive && effectiveRangeReady && !reuseSummaryForLive,
        refreshToken: summaryRefreshToken,
    })
    const liveSummary = reuseSummaryForLive ? summary : requestedLiveSummary
    const liveSummaryLoading = reuseSummaryForLive ? summaryLoading : requestedLiveSummaryLoading
    const liveSummaryError = reuseSummaryForLive ? summaryError : requestedLiveSummaryError

    // Filtered usage: date range → model/credential selection
    const timeFilteredUsage = useMemo(
        () => (usage && effectiveRangeReady ? filterUsageByDateRange(usage, effectiveDateFrom, effectiveDateTo) : null),
        [usage, effectiveRangeReady, effectiveDateFrom, effectiveDateTo]
    )
    const filteredUsage = useMemo(() => {
        if (!timeFilteredUsage) {
            return null
        }
        return filterUsageBySelections(
            timeFilteredUsage,
            selectedModels,
            selectedCredentials,
            selectedApiKeys
        ) as UsagePayload
    }, [timeFilteredUsage, selectedModels, selectedCredentials, selectedApiKeys])

    // Unfiltered summary used to populate the filter dropdowns so that selecting one
    // option does not cause the other options to disappear.
    const filterOptionsParams = useMemo(
        () => ({
            from: effectiveDateFrom,
            to: effectiveDateTo,
            granularity: summaryGranularity,
            api_key_identity: 'canonical' as const,
            groups: 'none' as const,
        }),
        [effectiveDateFrom, effectiveDateTo, summaryGranularity]
    )
    const needsFilterOptions = activeTab === 'events' || hasSelectionFilters
    const {
        summary: filterOptionsSummary,
        loading: optionsLoading,
        error: optionsError,
        reload: reloadOptions,
    } = useUsageSummary(filterOptionsParams, {
        enabled: usageStatsTabActive && effectiveRangeReady && needsFilterOptions,
        refreshToken: summaryRefreshToken,
    })

    const heatmapPage = getHeatmapPage(effectiveDateFrom, effectiveDateTo, heatmapPageOffset)
    const { from: heatmapFrom, to: heatmapTo, pageCount: heatmapPageCount } = heatmapPage
    const heatmapSummaryParams = useMemo(
        () => ({
            ...requestFilters,
            from: heatmapFrom,
            to: heatmapTo,
            granularity: 'hourly' as const,
            groups: 'none' as const,
        }),
        [requestFilters, heatmapFrom, heatmapTo]
    )
    const reuseSummaryForHeatmap =
        usageSummaryRequestKey(summaryParams) === usageSummaryRequestKey(heatmapSummaryParams)
    const {
        summary: requestedHeatmapSummary,
        loading: requestedHeatmapSummaryLoading,
        error: requestedHeatmapSummaryError,
    } = useUsageSummary(heatmapSummaryParams, {
        enabled: overviewActive && effectiveRangeReady && !reuseSummaryForHeatmap,
        refreshToken: summaryRefreshToken,
    })
    const heatmapSummary = reuseSummaryForHeatmap ? summary : requestedHeatmapSummary
    const heatmapSummaryLoading = reuseSummaryForHeatmap ? summaryLoading : requestedHeatmapSummaryLoading
    const heatmapSummaryError = reuseSummaryForHeatmap ? summaryError : requestedHeatmapSummaryError

    const eventsDateRange = useMemo(
        () => ({ from: effectiveDateFrom, to: effectiveDateTo }),
        [effectiveDateFrom, effectiveDateTo]
    )
    const handleVisibleRangeChange = useCallback(
        (range: UsageDateRange) => {
            setEventsVisibleDateRange({ base: eventsDateRange, range })
        },
        [eventsDateRange]
    )
    const visibleDateRange =
        activeTab === 'events' && eventsVisibleDateRange?.base === eventsDateRange
            ? eventsVisibleDateRange.range
            : eventsDateRange

    const setActiveTab = useCallback(
        (next: UsageTab) => {
            if (next === 'overview' && onBack) {
                onBack()
                return
            }
            if (activeTab === 'events' && dateRange.preset === '24h' && visibleDateRange.to !== dateRange.to) {
                setDateRange({ ...visibleDateRange, preset: '24h' })
            }
            setActiveTabState(next)
            setEventsVisibleDateRange(null)
            if (next === 'overview') {
                setLiveWindowAnchorMs(Date.now())
            }
            try {
                localStorage.setItem(ACTIVE_TAB_STORAGE_KEY, next)
            } catch {
                /* ignore */
            }
        },
        [activeTab, dateRange, onBack, visibleDateRange]
    )

    const combinedSummaryLoading = (usageStatsTabActive && rangeResolutionLoading) || summaryLoading
    const combinedSummaryError = rangeResolutionError ?? summaryError
    const combinedPerformanceLoading = rangeResolutionLoading || performanceLoading
    const currentOptionsSummary = needsFilterOptions ? filterOptionsSummary : summary
    const [lastRangeResults, setLastRangeResults] = useState<{
        range: typeof dateRange
        options: UsageSummary | null
        charts: {
            summary: UsageSummary | null
            liveSummary: UsageSummary | null
            performance: UsagePerformance | null
            livePerformance: UsagePerformance | null
            dimension: ChartDimension
            groupKeys?: readonly string[]
            granularity: 'hourly' | 'daily'
        }
    } | null>(null)
    const retained = lastRangeResults?.range === dateRange ? lastRangeResults : null
    const chartsLoading = [
        combinedSummaryLoading,
        combinedPerformanceLoading,
        liveSummaryLoading,
        livePerformanceLoading,
    ].some(Boolean)
    // Keep both rows on the same selection while the matching range and live reads finish.
    const previousRange = retained?.charts
    const hasPriorData = previousRange?.summary || previousRange?.performance
    const missingData = !summary || !liveSummary || (performanceEnabled && (!performance || !livePerformance))
    const chartError = [combinedSummaryError, performanceError, liveSummaryError, livePerformanceError].some(Boolean)
    const keepPrevious = !rangeEmpty && missingData && (chartsLoading || chartError)
    const previousCharts = keepPrevious && hasPriorData ? previousRange : null
    const charts = previousCharts ?? {
        summary,
        liveSummary,
        performance,
        livePerformance,
        dimension: chartDimension,
        groupKeys:
            chartDimension === 'total'
                ? undefined
                : { model: selectedModels, api_key: selectedApiKeys, credential: selectedCredentials }[chartDimension],
        granularity: summary?.period?.granularity ?? summaryGranularity,
    }
    const retainVisibleResults = () => {
        setLastRangeResults({ range: dateRange, options: currentOptionsSummary ?? retained?.options ?? null, charts })
    }

    const changeSummarySelection = <T,>(setSelection: (values: T) => void, values: T) => {
        retainVisibleResults()
        setSelection(values)
        setHeatmapPageOffset(0)
        setLiveWindowAnchorMs(Date.now())
    }

    const clearUsageFilters = () => {
        retainVisibleResults()
        setSelectedModels([])
        setSelectedCredentials([])
        setSelectedApiKeys([])
        setSelectedEventStatus('')
        setSelectedEventSpeeds([])
        setSelectedEventRequestedSpeeds([])
        setHeatmapPageOffset(0)
        setLiveWindowAnchorMs(Date.now())
    }

    const retainedChartsLoading = Boolean(previousCharts && chartsLoading)
    const combinedHeatmapLoading = (usageStatsTabActive && rangeResolutionLoading) || heatmapSummaryLoading
    const combinedHeatmapError = rangeResolutionError ?? heatmapSummaryError
    const resolvedOpenaiProviders = openaiProvidersForUsage ?? config?.openaiCompatibility ?? []

    const selection: UsageSelection = {
        tab: activeTab,
        dateRange,
        heatmapPageOffset,
        models: selectedModels,
        apiKeys: selectedApiKeys,
        credentials: selectedCredentials,
        status: selectedEventStatus,
        speeds: selectedEventSpeeds,
        requestedSpeeds: selectedEventRequestedSpeeds,
    }
    const openFailures: OpenFailures = (target, source) => {
        remember(source, selection, failureSelection(selection, eventsDateRange, target))
    }

    useLayoutEffect(() => {
        const page = pageRef.current
        if (!page || !active) {
            return
        }
        if (focusBackButton.current) {
            focusBackButton.current = false
            page.scrollIntoView({ block: 'start' })
            page.querySelector<HTMLButtonElement>('[data-usage-back]')?.focus({ preventScroll: true })
        }
    }, [active])

    useLayoutEffect(() => {
        const loadingData = chartsLoading || combinedHeatmapLoading || authFileMapLoading
        if (!overviewActive || loadingData) {
            return
        }
        if (!pendingRestore.current || !pageRef.current) {
            return
        }
        restoreUsagePosition(pageRef.current, pendingRestore.current)
        pendingRestore.current = undefined
    }, [overviewActive, chartsLoading, combinedHeatmapLoading, authFileMapLoading])

    const pendingRefresh = useRef<{
        token: number
        resolve: () => void
        reject: (error: Error) => void
    } | null>(null)
    const [eventsResult, setEventsResult] = useState<{ token: number; error?: Error } | null>(null)
    const onRefreshSettled = useCallback((token: number, failure?: Error) => {
        if (pendingRefresh.current) {
            setEventsResult({ token, error: failure })
        }
    }, [])
    const cancelHeaderRefresh = useCallback(() => {
        pendingRefresh.current?.reject(new DOMException('Usage refresh cancelled', 'AbortError'))
        pendingRefresh.current = null
    }, [])
    useLayoutEffect(() => cancelHeaderRefresh, [active, activeTab, cancelHeaderRefresh])
    const refreshFromHeader = useCallback(() => {
        cancelHeaderRefresh()
        return new Promise<void>((resolve, reject) => {
            pendingRefresh.current = { token: summaryRefreshToken + 1, resolve, reject }
            handleRefresh()
        })
    }, [cancelHeaderRefresh, handleRefresh, summaryRefreshToken])
    useHeaderRefresh(usageStatsTabActive ? refreshFromHeader : null)

    const eventsPending = activeTab === 'events' && effectiveRangeReady && eventsResult?.token !== eventsRefreshToken
    const refreshLoading = chartsLoading || combinedHeatmapLoading || optionsLoading || eventsPending
    const refreshError =
        combinedSummaryError ||
        liveSummaryError ||
        combinedHeatmapError ||
        performanceError ||
        livePerformanceError ||
        optionsError ||
        (activeTab === 'events' && effectiveRangeReady && eventsResult?.error?.message)
    useEffect(() => {
        const current = pendingRefresh.current
        if (!current || current.token > summaryRefreshToken || refreshLoading) {
            return
        }
        pendingRefresh.current = null
        if (refreshError) {
            current.reject(new Error(refreshError))
        } else {
            current.resolve()
        }
    }, [summaryRefreshToken, refreshLoading, refreshError])

    const canClearFilters = hasSelectionFilters && (activeTab === 'overview' || Boolean(rangeResolutionError))
    const failureHistory = activeTab === 'events' && onBack && selectedEventStatus === 'failure'
    const overviewUnavailable =
        rangeResolutionError || (summaryError && !summary && performanceError === summaryError && !performance)
    return (
        <div ref={pageRef} className={styles.container}>
            {loading && !usage && (
                <div className={styles.loadingOverlay} aria-busy="true">
                    <div className={styles.loadingOverlayContent}>
                        <LoadingSpinner size={28} className={styles.loadingOverlaySpinner} />
                        <span className={styles.loadingOverlayText}>{t('common.loading')}</span>
                    </div>
                </div>
            )}

            <div className={styles.header}>
                <h1 className={styles.pageTitle}>{t('usage_stats.title')}</h1>
                {onBack && (
                    <button type="button" className="btn btn-secondary" data-usage-back onClick={onBack}>
                        {t('usageui_tools.back_to_overview')}
                    </button>
                )}
            </div>

            <Tabs
                className={styles.usageTabs}
                items={(['overview', 'events', 'settings'] as const).map(tab => ({
                    value: tab,
                    label: t(`usage_stats.tab_${tab}`),
                }))}
                activeValue={activeTab}
                onChange={setActiveTab}
                ariaLabel={t('usage_stats.title')}
            />

            {activeTab !== 'settings' && (
                <FilterBar
                    usage={usage}
                    dateFrom={visibleDateRange.from}
                    dateTo={visibleDateRange.to}
                    activePreset={dateRange.preset || undefined}
                    onDateRangeChange={handleDateRangeChange}
                    selectedModels={selectedModels}
                    onSelectedModelsChange={values => changeSummarySelection(setSelectedModels, values)}
                    selectedCredentials={selectedCredentials}
                    onSelectedCredentialsChange={values => changeSummarySelection(setSelectedCredentials, values)}
                    selectedApiKeys={selectedApiKeys}
                    onSelectedApiKeysChange={values => changeSummarySelection(setSelectedApiKeys, values)}
                    selectedStatus={selectedEventStatus}
                    onSelectedStatusChange={value => changeSummarySelection(setSelectedEventStatus, value)}
                    selectedSpeeds={selectedEventSpeeds}
                    onSelectedSpeedsChange={values => changeSummarySelection(setSelectedEventSpeeds, values)}
                    selectedRequestedSpeeds={selectedEventRequestedSpeeds}
                    onSelectedRequestedSpeedsChange={values =>
                        changeSummarySelection(setSelectedEventRequestedSpeeds, values)
                    }
                    summary={summary}
                    optionsSummary={currentOptionsSummary ?? retained?.options}
                    aliases={aliases}
                    authFileMap={authFileMap}
                    onExport={() =>
                        handleExport({
                            from: visibleDateRange.from,
                            to: visibleDateRange.to,
                            model: selectedModels.length > 0 ? selectedModels.join(',') : undefined,
                            api_key: selectedApiKeys.length > 0 ? selectedApiKeys : undefined,
                            api_key_identity: 'canonical',
                            credential: selectedCredentials.length > 0 ? selectedCredentials.join(',') : undefined,
                            speed: selectedEventSpeeds,
                            requested_speed: selectedEventRequestedSpeeds,
                        })
                    }
                    exportDisabled={!effectiveRangeReady || !visibleDateRange.from || !visibleDateRange.to}
                    onClearFilters={canClearFilters ? clearUsageFilters : undefined}
                    onImport={handleImport}
                    onRefresh={handleRefresh}
                    loading={loading || rangeResolutionLoading}
                    exporting={exporting}
                    importing={importing}
                    lastRefreshedAt={lastRefreshedAt}
                />
            )}

            <input
                ref={importInputRef}
                type="file"
                accept=".json,.csv,application/json,text/csv"
                style={{ display: 'none' }}
                onChange={handleImportChange}
            />

            {backupPasswordDialog}

            {error && <div className={styles.errorBox}>{error}</div>}
            {failureHistory && <div className={styles.scopeHint}>{t('usageui_tools.failure_history')}</div>}
            {optionsError && (
                <div className={styles.errorBox} role="alert">
                    {t('usageui_tools.filter_options_error')}: {optionsError}
                    <button type="button" className="btn btn-secondary" onClick={() => reloadOptions()}>
                        {t('common.retry')}
                    </button>
                </div>
            )}
            {rangeResolutionError && (
                <div className={styles.errorBox} role="alert">
                    {t('notification.load_failed')}: {rangeResolutionError}
                    <button type="button" className="btn btn-secondary" onClick={handleRefresh}>
                        {t('common.retry')}
                    </button>
                </div>
            )}
            {liveSummaryError && !reuseSummaryForLive && liveSummaryError !== summaryError && (
                <div className={styles.errorBox} role="alert">
                    {t('usage_stats.unified_latest_label')}: {liveSummaryError}
                    {previousCharts?.liveSummary && <> · {t('usage_stats.previous_results_shown')}</>}
                    <button type="button" className="btn btn-secondary" onClick={handleRefresh}>
                        {t('common.retry')}
                    </button>
                </div>
            )}

            {activeTab === 'overview' && summaryError && (
                <div className={styles.errorBox} role="alert">
                    {summaryError}
                    {charts.summary && !overviewUnavailable && <> · {t('usage_stats.previous_results_shown')}</>}
                    <button type="button" className="btn btn-secondary" onClick={handleRefresh}>
                        {t('common.retry')}
                    </button>
                </div>
            )}
            {activeTab === 'overview' && rangeEmpty && <EmptyState title={t('service_health.no_requests')} />}
            {activeTab === 'overview' && !rangeEmpty && !overviewUnavailable && (
                <OverviewTab
                    usage={filteredUsage}
                    loading={combinedSummaryLoading || retainedChartsLoading}
                    usageLoading={loading || rangeResolutionLoading || combinedSummaryLoading}
                    summaryError={combinedSummaryError}
                    heatmapLoading={combinedHeatmapLoading}
                    heatmapError={combinedHeatmapError}
                    isMobile={isMobile}
                    onOpenFailures={effectiveRangeReady && !previousCharts ? openFailures : undefined}
                    onVisitPrices={source => remember(source, selection)}
                    chartDimension={charts.dimension}
                    trendGroupKeys={charts.groupKeys}
                    groupOptionsSummary={
                        previousCharts ? retained?.options : (currentOptionsSummary ?? retained?.options)
                    }
                    granularity={charts.granularity}
                    summary={charts.summary}
                    liveSummary={charts.liveSummary}
                    failuresOnly={failuresOnly}
                    performance={charts.performance}
                    livePerformance={charts.livePerformance}
                    performanceLoading={combinedPerformanceLoading || retainedChartsLoading}
                    performanceError={performanceError}
                    livePerformanceLoading={livePerformanceLoading || retainedChartsLoading}
                    livePerformanceError={livePerformanceError}
                    heatmapSummary={heatmapSummary}
                    heatmapPaging={{
                        page: heatmapPage.page,
                        pageCount: heatmapPageCount,
                        onPageChange: page => setHeatmapPageOffset(heatmapPageCount - page),
                    }}
                    fromMs={Date.parse(heatmapFrom)}
                    toMs={Date.parse(heatmapTo)}
                    modelPrices={modelPrices}
                    aliases={aliases}
                    onRefresh={handleRefresh}
                    refreshing={summaryLoading || heatmapSummaryLoading || liveSummaryLoading}
                    credentials={{
                        loading: authFileMapLoading,
                        geminiKeys: config?.geminiApiKeys || [],
                        claudeConfigs: config?.claudeApiKeys || [],
                        codexConfigs: config?.codexApiKeys || [],
                        vertexConfigs: config?.vertexApiKeys || [],
                        openaiProviders: resolvedOpenaiProviders,
                        authFileMap: authFileMap,
                    }}
                />
            )}

            {activeTab === 'events' && !rangeResolutionError && (
                <EventsTab
                    enabled={active && effectiveRangeReady}
                    rangeLoading={rangeResolutionLoading}
                    onClearFilters={clearUsageFilters}
                    refreshToken={eventsRefreshToken}
                    onRefreshSettled={onRefreshSettled}
                    geminiKeys={config?.geminiApiKeys || []}
                    claudeConfigs={config?.claudeApiKeys || []}
                    codexConfigs={config?.codexApiKeys || []}
                    vertexConfigs={config?.vertexApiKeys || []}
                    openaiProviders={resolvedOpenaiProviders}
                    authFileMap={authFileMap}
                    dateRange={eventsDateRange}
                    activePreset={dateRange.preset || undefined}
                    aliases={aliases}
                    autoRefreshConfigSeconds={config?.autoRefreshInterval}
                    pauseAutoRefresh={!active || Boolean(backupPasswordDialog)}
                    onVisibleDateRangeChange={handleVisibleRangeChange}
                    selectedModels={selectedModels}
                    selectedCredentials={selectedCredentials}
                    selectedApiKeys={selectedApiKeys}
                    selectedStatus={selectedEventStatus}
                    onSelectedStatusChange={setSelectedEventStatus}
                    selectedSpeeds={selectedEventSpeeds}
                    onSelectedSpeedsChange={setSelectedEventSpeeds}
                    selectedRequestedSpeeds={selectedEventRequestedSpeeds}
                    onSelectedRequestedSpeedsChange={setSelectedEventRequestedSpeeds}
                />
            )}

            {activeTab === 'settings' && <SettingsTab />}
        </div>
    )
}

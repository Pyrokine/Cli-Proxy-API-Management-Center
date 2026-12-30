import { usageSummaryRequestKey } from '@/components/usage/hooks/useUsageSummary'
import type { PerformanceTrends as PerformanceTrendsComponent } from '@/components/usage/PerformanceTrends'
import type { PerformanceParams, UsagePerformance, UsageSummary } from '@/services/api/usage'
import { HOUR_MS } from '@/utils/time/durations'
import { formatCompactNumber } from '@/utils/usage'
import { isolatedPointRadii } from '@/utils/usage/chartConfig'
import { buildPerformanceSeries, PERFORMANCE_STATS } from '@/utils/usage/performance'
import { expect, mock, test } from 'bun:test'
import React, { type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { elements } from './reactElements'
import { sourceCallback, sourceInitializer } from './sourceCallbacks'

const hookFile = 'components/usage/hooks/useUsagePerformance.ts'
const trendFile = 'components/usage/PerformanceTrends.tsx'
const pageFile = 'pages/UsagePage.tsx'
const params: PerformanceParams = {
    from: '2026-12-01T00:00:00Z',
    to: '2026-12-01T01:00:00Z',
    granularity: 'hourly',
    api_key_identity: 'canonical',
}
const metric = { count: 1, mean: 5, p50: 5, p95: 5, p99: 5 }
const performance: UsagePerformance = {
    available: true,
    period: { from: params.from!, to: params.to!, granularity: 'hourly' },
    buckets: [{ start: params.from!, end: params.to!, throughput: metric, ttft: metric, duration: metric }],
    summary: { throughput: metric, ttft: metric, duration: metric },
}
const noop = () => {}
const immediately = <T,>(read: () => T) => read()
const styles = new Proxy<Record<string, string>>({}, { get: (_, key) => String(key) })
const t = (key: string) => key
const hidden = () => null

type ReadState = { performance: UsagePerformance | null; loading: boolean; error: string }
type Result = (ReadState & { key: string }) | null

test('header refresh waits for this request, reports unread data and cancels stale work', async () => {
    const pendingRefresh = { current: null }
    const handleRefresh = mock(noop)
    const cancelHeaderRefresh = sourceCallback<() => void>(pageFile, 'cancelHeaderRefresh', { pendingRefresh })
    const start = sourceCallback<() => Promise<void>>(pageFile, 'refreshFromHeader', {
        pendingRefresh,
        cancelHeaderRefresh,
        handleRefresh,
        summaryRefreshToken: 5,
    })
    const settle = (token: number, overrides: Record<string, unknown> = {}) => {
        const state = {
            activeTab: 'overview',
            effectiveRangeReady: true,
            eventsResult: null,
            eventsRefreshToken: 2,
            chartsLoading: false,
            combinedHeatmapLoading: false,
            optionsLoading: false,
            combinedSummaryError: '',
            liveSummaryError: '',
            combinedHeatmapError: '',
            performanceError: '',
            livePerformanceError: '',
            optionsError: '',
            ...overrides,
        }
        const eventsPending = sourceInitializer<boolean>(pageFile, 'eventsPending', state)
        sourceCallback<() => void>(
            pageFile,
            'useEffect',
            {
                pendingRefresh,
                summaryRefreshToken: token,
                refreshLoading: sourceInitializer(pageFile, 'refreshLoading', { ...state, eventsPending }),
                refreshError: sourceInitializer(pageFile, 'refreshError', state),
            },
            'const current = pendingRefresh.current'
        )()
    }
    const first = start()
    settle(5)
    for (const field of ['chartsLoading', 'combinedHeatmapLoading', 'optionsLoading']) {
        settle(6, { [field]: true })
        expect(pendingRefresh.current).not.toBeNull()
    }
    settle(6, { livePerformanceError: 'live failed' })
    await expect(first).rejects.toThrow('live failed')
    const details = start()
    settle(6, { activeTab: 'events', eventsResult: { token: 1 } })
    expect(pendingRefresh.current).not.toBeNull()
    settle(6, { activeTab: 'events', eventsResult: { token: 2, error: new Error('event failed') } })
    await expect(details).rejects.toThrow('event failed')
    const stale = start()
    const empty = start()
    await expect(stale).rejects.toMatchObject({ name: 'AbortError' })
    settle(6, { activeTab: 'events', effectiveRangeReady: false })
    await empty
    expect(handleRefresh).toHaveBeenCalledTimes(4)
    expect(pendingRefresh.current).toBeNull()
})

function performanceReader() {
    let result: Result = null
    let reload: () => Promise<UsagePerformance | null>
    const inflightRef = { current: null as AbortController | null }
    const getPerformance = mock((_params?: PerformanceParams, _options?: { signal: AbortSignal }) =>
        Promise.resolve(performance)
    )
    const hook = sourceCallback<
        (params: PerformanceParams, options: { enabled: boolean; refreshToken: number }) => ReadState
    >(hookFile, 'useUsagePerformance', {
        usageSummaryRequestKey,
        useState: () => [
            result,
            (update: Result | ((previous: Result) => Result)) => {
                result = typeof update === 'function' ? update(result) : update
            },
        ],
        useRef: () => inflightRef,
        useCallback: (callback: typeof reload) => {
            reload = callback
            return callback
        },
        useUsageReload: sourceCallback('components/usage/hooks/useUsageSummary.ts', 'useUsageReload', {
            useEffect: noop,
        }),
        usageApi: { getPerformance },
    })
    const read = (selection = params, enabled = true, refreshToken = 1) => hook(selection, { enabled, refreshToken })
    return {
        getPerformance,
        read,
        reload: (selection = params, enabled = true) => {
            read(selection, enabled)
            return reload()
        },
    }
}

const PerformanceTrends = sourceCallback<typeof PerformanceTrendsComponent>(trendFile, 'PerformanceTrends', {
    React,
    useTranslation: () => ({ t, i18n: { language: 'en' } }),
    useThemeStore: () => 'light',
    useTimezoneStore: () => 'UTC',
    useMemo: immediately,
    useState: (value: unknown) => [value, noop],
    buildPerformanceSeries,
    buildChartOptions: () => ({}),
    PERFORMANCE_STATS,
    PERFORMANCE_METRICS: sourceInitializer(trendFile, 'PERFORMANCE_METRICS', {}),
    METRIC_ACCENTS: sourceInitializer(trendFile, 'METRIC_ACCENTS', {}),
    isolatedPointRadii,
    STAT_LABEL_KEYS: sourceInitializer(trendFile, 'STAT_LABEL_KEYS', {}),
    formatStatValue: sourceCallback(trendFile, 'formatStatValue', {}),
    formatCompactNumber,
    styles,
    Line: () => <span data-chart="performance" />,
    CardSkeleton: () => <span data-skeleton="performance" />,
})

const OverviewTab = sourceCallback<(props: Record<string, unknown>) => ReactElement>(
    'components/usage/OverviewTab.tsx',
    'OverviewTab',
    {
        React,
        useTranslation: () => ({ t }),
        useMemo: immediately,
        styles,
        PerformanceTrends,
        UnifiedTrendChart: hidden,
        ServiceHealthCard: hidden,
        CredentialStatsCard: hidden,
        TokenBreakdownChart: hidden,
    }
)

const FilterBar = () => null

function usagePageComponent(
    useUsagePerformance: (
        params: PerformanceParams,
        options: { enabled: boolean; refreshToken: number }
    ) => ReadState | undefined,
    overrides: Record<string, unknown> = {}
) {
    const view = sourceCallback<(props: object) => ReactElement>(pageFile, 'UsageView', {
        React,
        useTranslation: () => ({ t }),
        useRef: (current: unknown) => ({ current }),
        useLayoutEffect: noop,
        useMediaQuery: () => false,
        useConfigStore: () => undefined,
        useState: (initial: unknown) => [typeof initial === 'function' ? initial() : initial, noop],
        useMemo: immediately,
        useCallback: (callback: unknown) => callback,
        useEffect: noop,
        initDateRange: () => ({ ...params, preset: '' }),
        initActiveTab: () => 'overview',
        useAuthFileMap: () => ({ authFileMap: new Map(), authFileMapLoading: false }),
        useUsageData: () => ({ usage: null, loading: false, error: '', modelPrices: {} }),
        calcHourWindow: sourceCallback(pageFile, 'calcHourWindow', { HOUR_MS }),
        useUsageSummary: () => ({ summary: null, loading: false, error: '' }),
        useUsagePerformance,
        usageSummaryRequestKey: () => '',
        getHeatmapPage: sourceCallback(pageFile, 'getHeatmapPage', { HOUR_MS, HEATMAP_HOURS_PER_PAGE: 1600 }),
        useHeaderRefresh: noop,
        HOUR_MS,
        styles,
        Tabs: hidden,
        FilterBar,
        OverviewTab,
        ...overrides,
    })
    const page = sourceCallback<() => ReactElement<object>>(pageFile, 'UsagePage', {
        React,
        useTranslation: () => ({ t }),
        useUsageNavigation: () => ({ initial: {}, key: 'overview' }),
        usePageTransitionLayer: () => null,
        useSyncExternalStore: () => true,
        onVisibilityChange: noop,
        UsageView: view,
    })
    return () => view(page().props)
}

function usagePage(rangeState: ReadState, liveState: ReadState) {
    const reads = [rangeState, liveState]
    const useUsagePerformance = mock(
        (_params: PerformanceParams, _options: { enabled: boolean; refreshToken: number }) => reads.shift()
    )
    const tree = usagePageComponent(useUsagePerformance)()
    expect(useUsagePerformance).toHaveBeenCalledTimes(2)
    expect(useUsagePerformance.mock.calls[0]).toEqual([params, { enabled: true, refreshToken: 0 }])
    return tree
}

function alerts(tree: ReactNode) {
    return elements(tree)
        .filter(element => element.props.role === 'alert')
        .map(element => renderToStaticMarkup(element))
        .join('')
}

test('returning to all keeps candidates and old chart scope until matching responses arrive', () => {
    const point = {
        requests: 4,
        success: 3,
        failure: 1,
        tokens: { input: 8, output: 2, total: 10, cached: 0, reasoning: 0 },
        cost: 0,
    }
    const all: UsageSummary = {
        period: performance.period,
        totals: point,
        by_model: { Alpha: point, Beta: point },
        by_credential: {},
        by_api_key: {},
        time_series: [],
        time_series_by_model: {},
        time_series_by_credential: {},
        time_series_by_api_key: {},
    }
    const selected = { ...all, by_model: { Alpha: point } }
    type SummaryState = { summary: UsageSummary | null; loading: boolean; error: string }
    const loaded = (summary: UsageSummary): SummaryState => ({ summary, loading: false, error: '' })
    const pending = { summary: null, loading: true, error: '' }
    const noPerformance = { performance: null, loading: true, error: '' }
    let reads: SummaryState[] = []
    let durations: ReadState[] = []
    let stateIndex = 0
    const enabled: boolean[] = []
    const state: unknown[] = []
    const page = usagePageComponent(() => durations.shift(), {
        useState: (initial: unknown) => {
            const index = stateIndex
            ++stateIndex
            if (index === state.length) {
                state.push(typeof initial === 'function' ? initial() : initial)
            }
            return [
                state[index],
                (update: unknown) => (state[index] = typeof update === 'function' ? update(state[index]) : update),
            ]
        },
        useUsageSummary: (_params: unknown, options: { enabled: boolean }) => {
            enabled.push(options.enabled)
            return reads.shift()
        },
    })
    const render = (
        range: SummaryState,
        live: SummaryState,
        options: SummaryState,
        perf: ReadState,
        livePerf = perf
    ) => {
        reads = [range, live, options, pending]
        durations = [perf, livePerf]
        stateIndex = 0
        enabled.length = 0
        const tree = page()
        const filter = elements(tree).find(element => element.type === FilterBar)!
        const overview = elements(tree).find(element => element.type === OverviewTab)!
        return { filter: filter.props, overview: overview.props, alerts: alerts(tree) }
    }
    const initial = render(loaded(all), pending, pending, { performance, loading: false, error: '' })
    expect(enabled[2]).toBe(false)
    ;(initial.filter.onSelectedModelsChange as (values: string[]) => void)(['Alpha'])
    expect(render(pending, pending, pending, noPerformance).filter.optionsSummary).toBe(all)
    expect(render(loaded(selected), loaded(selected), loaded(all), noPerformance).overview).toMatchObject({
        chartDimension: 'total',
        summary: all,
        performance,
    })
    const grouped: UsagePerformance = { ...performance, group_by: 'model', groups: { Alpha: performance.buckets } }
    const filtered = render(
        loaded(selected),
        loaded(selected),
        loaded(all),
        { performance: grouped, loading: false, error: '' },
        { performance, loading: false, error: '' }
    )
    expect(enabled[2]).toBe(true)
    expect(filtered.overview).toMatchObject({
        chartDimension: 'model',
        trendGroupKeys: ['Alpha'],
        summary: selected,
        performance: grouped,
        livePerformance: performance,
    })
    ;(filtered.filter.onSelectedModelsChange as (values: string[]) => void)([])
    const cleared = render(pending, loaded(all), pending, noPerformance)
    expect(enabled[2]).toBe(false)
    expect(cleared.filter.optionsSummary).toBe(all)
    expect(cleared.filter.selectedModels).toEqual([])
    expect(cleared.overview).toMatchObject({
        chartDimension: 'model',
        trendGroupKeys: ['Alpha'],
        summary: selected,
        liveSummary: selected,
        loading: true,
        performance: grouped,
        performanceLoading: true,
    })
    expect(
        render(loaded(all), loaded(all), pending, { performance, loading: false, error: '' }, noPerformance).overview
    ).toMatchObject({
        chartDimension: 'model',
        trendGroupKeys: ['Alpha'],
        summary: selected,
        performance: grouped,
        performanceLoading: true,
    })
    const failed = render(
        { ...pending, loading: false, error: 'fixture summary failure' },
        loaded(all),
        pending,
        noPerformance
    )
    expect(failed.overview.summary).toBe(selected)
    expect(failed.alerts).toContain('usage_stats.previous_results_shown')
    expect(
        render(loaded(all), loaded(all), pending, { performance, loading: false, error: '' }).overview
    ).toMatchObject({
        chartDimension: 'total',
        summary: all,
        liveSummary: all,
        loading: false,
        performanceLoading: false,
    })
    ;(cleared.filter.onDateRangeChange as (from: string, to: string) => void)(
        '2026-12-02T00:00:00Z',
        '2026-12-02T01:00:00Z'
    )
    const newRange = render(pending, pending, pending, noPerformance)
    expect(newRange.filter.optionsSummary).toBeUndefined()
    expect(newRange.overview).toMatchObject({ summary: null, performance: null })
})

test('both rows use model, API key, then credential priority without another performance read', () => {
    const read = mock((_params: PerformanceParams) => ({ performance: null, loading: true, error: '' }))
    let cursor = 0
    const state: unknown[] = []
    const page = usagePageComponent(read, {
        useState: (initial: unknown) => {
            const index = cursor
            ++cursor
            if (index === state.length) {
                state.push(typeof initial === 'function' ? initial() : initial)
            }
            return [state[index], (next: unknown) => (state[index] = next)]
        },
    })
    const render = () => {
        read.mockClear()
        cursor = 0
        return elements(page())
    }
    let tree = render()
    const steps = [
        ['onSelectedCredentialsChange', 'credential', ['selected-credential']],
        ['onSelectedApiKeysChange', 'api_key', ['key-id-a', '(none)']],
        ['onSelectedModelsChange', 'model', ['Alpha', 'Beta']],
    ] as const
    for (const [control, dimension, keys] of steps) {
        const filter = tree.find(element => element.type === FilterBar)!
        ;(filter.props[control] as (keys: string[]) => void)([...keys])
        tree = render()
        expect(read).toHaveBeenCalledTimes(2)
        expect(read.mock.calls[0][0].group_by).toBe(dimension)
        expect(read.mock.calls[1][0].group_by).toBeUndefined()
        expect(tree.find(element => element.type === OverviewTab)?.props).toMatchObject({
            chartDimension: dimension,
            trendGroupKeys: [...keys],
        })
    }
    for (const [request] of read.mock.calls) {
        expect(request).toMatchObject({
            model: 'Alpha,Beta',
            api_key: ['key-id-a', '(none)'],
            credential: 'selected-credential',
        })
    }
})

test('an initial performance failure is announced and a successful retry clears it', async () => {
    const reader = performanceReader()
    reader.getPerformance.mockRejectedValueOnce(new Error('synthetic initial failure'))
    await reader.reload()
    expect(reader.read()).toEqual({ performance: null, loading: false, error: 'synthetic initial failure' })
    expect(alerts(PerformanceTrends(reader.read()))).toContain('synthetic initial failure')
    await reader.reload()
    expect(reader.read()).toEqual({ performance, loading: false, error: '' })
    expect(alerts(PerformanceTrends(reader.read()))).toBe('')
})

test('a failed same-range refresh preserves the chart, announces the retained result and recovers', async () => {
    const reader = performanceReader()
    await reader.reload()
    reader.getPerformance.mockRejectedValueOnce(new Error('synthetic range refresh failure'))
    const pending = reader.reload()
    expect(reader.read()).toEqual({ performance, loading: true, error: '' })
    expect(renderToStaticMarkup(PerformanceTrends(reader.read()))).toContain('common.loading')
    await pending
    expect(reader.read()).toEqual({ performance, loading: false, error: 'synthetic range refresh failure' })
    const tree = PerformanceTrends(reader.read())
    expect(alerts(tree)).toContain('synthetic range refresh failure')
    expect(alerts(tree)).toContain('usage_stats.previous_results_shown')
    expect(renderToStaticMarkup(tree)).toContain('data-chart="performance"')
    const recovered = { ...performance, summary: { ...performance.summary!, throughput: { ...metric, mean: 9 } } }
    reader.getPerformance.mockResolvedValueOnce(recovered)
    await reader.reload()
    expect(reader.read()).toEqual({ performance: recovered, loading: false, error: '' })
    expect(alerts(PerformanceTrends(reader.read()))).toBe('')
})

test('a shared read failure is shown once and does not hide independent performance results', () => {
    const error = 'missing details'
    const failed = { summary: null, loading: false, error }
    const page = (performanceError: string) =>
        usagePageComponent(
            () => ({ performance: performanceError ? null : performance, loading: false, error: performanceError }),
            {
                useUsageSummary: (_params: unknown, options: { enabled: boolean }) =>
                    options.enabled ? failed : { ...failed, error: '' },
            }
        )()
    const unavailable = page(error)
    expect(alerts(unavailable).split(error)).toHaveLength(2)
    expect(elements(unavailable).some(item => item.type === OverviewTab)).toBe(false)
    const partial = page('')
    const overview = elements(partial).find(item => item.type === OverviewTab)!
    expect(elements(OverviewTab(overview.props)).some(item => item.type === hidden)).toBe(false)
    expect(renderToStaticMarkup(partial)).toContain('data-chart="performance"')
})

test('retained empty or unavailable results still show a failed refresh', () => {
    for (const previous of [
        { ...performance, available: false },
        { ...performance, buckets: [] },
    ]) {
        expect(
            alerts(PerformanceTrends({ performance: previous, loading: false, error: 'synthetic read failure' }))
        ).toContain('synthetic read failure')
    }
})

test('a live-only failure and recovery reach the actual page, overview and performance consumer', async () => {
    const range = performanceReader()
    const live = performanceReader()
    await Promise.all([range.reload(), live.reload()])
    live.getPerformance.mockRejectedValueOnce(new Error('synthetic live failure'))
    await live.reload()
    const tree = usagePage(range.read(), live.read())
    const overview = elements(tree).find(element => element.type === OverviewTab)!
    expect(overview.props).toMatchObject({
        livePerformanceLoading: false,
        livePerformanceError: 'synthetic live failure',
    })
    const trends = elements(OverviewTab(overview.props)).find(element => element.type === PerformanceTrends)!
    expect(trends.props).toMatchObject({ liveLoading: false, liveError: 'synthetic live failure' })
    const html = renderToStaticMarkup(tree)
    expect(html).toContain('synthetic live failure')
    expect(html).toContain('usage_stats.previous_results_shown')
    expect(html).toContain('data-chart="performance"')
    expect(html).not.toContain('class="liveDot"')
    await live.reload()
    const recovered = renderToStaticMarkup(usagePage(range.read(), live.read()))
    expect(recovered).not.toContain('synthetic live failure')
    expect(recovered).toContain('class="liveDot"')
})

test('live loading is propagated and labels retained live values as loading', async () => {
    const live = performanceReader()
    await live.reload()
    const pending = live.reload()
    const tree = usagePage({ performance, loading: false, error: '' }, live.read())
    const overview = elements(tree).find(element => element.type === OverviewTab)!
    expect(overview.props.livePerformanceLoading).toBe(true)
    const trends = elements(OverviewTab(overview.props)).find(element => element.type === PerformanceTrends)!
    expect(trends.props.liveLoading).toBe(true)
    const html = renderToStaticMarkup(tree)
    expect(html).toContain('common.loading')
    expect(html).toContain('aria-busy="true"')
    expect(html).not.toContain('class="liveDot"')
    await pending
    expect(renderToStaticMarkup(usagePage({ performance, loading: false, error: '' }, live.read()))).not.toContain(
        'common.loading'
    )
})

test('live errors remain visible while range data is loading, empty or unavailable', () => {
    for (const range of [null, { ...performance, buckets: [] }, { ...performance, available: false }]) {
        const tree = usagePage(
            { performance: range, loading: range === null, error: '' },
            { performance: null, loading: false, error: 'synthetic separate live failure' }
        )
        expect(renderToStaticMarkup(tree)).toContain('synthetic separate live failure')
    }
})

test('refresh waits for this generation, and modes, status and exact bounds have separate identities', async () => {
    const reader = performanceReader()
    await reader.reload()
    expect(reader.read(params, true, 2)).toEqual({ performance, loading: true, error: '' })
    for (const delta of [
        { speed: ['unknown'] },
        { requested_speed: ['fast'] },
        { status: 'success' },
        { to: '2026-12-01T01:00:00.000000001Z' },
    ] as const) {
        expect(reader.read({ ...params, ...delta })).toEqual({ performance: null, loading: true, error: '' })
    }
    const empty = renderToStaticMarkup(
        PerformanceTrends({ performance, loading: false, failuresOnly: true, chartDimension: 'model' })
    )
    expect(empty).toContain('usage_stats.performance_no_success')
    expect(empty).not.toContain('data-chart')
})

test('aggregate and grouped performance have separate request identities', async () => {
    const reader = performanceReader()
    const ungrouped = { ...params, model: 'Alpha' }
    const grouped: PerformanceParams = { ...ungrouped, group_by: 'model' }
    await reader.reload(ungrouped)
    expect(reader.read(grouped)).toEqual({ performance: null, loading: true, error: '' })
    const groupedResult: UsagePerformance = { ...performance, group_by: 'model', groups: { Alpha: [] } }
    reader.getPerformance.mockResolvedValueOnce(groupedResult)
    await reader.reload(grouped)
    expect(reader.read(ungrouped)).toEqual({ performance: null, loading: true, error: '' })
    expect(reader.read(grouped).performance).toBe(groupedResult)
})

test('changed query identity drops retained results and aborted responses cannot replace the latest read', async () => {
    const reader = performanceReader()
    await reader.reload()
    const selection = { ...params, model: 'another-model' }
    expect(reader.read(selection)).toEqual({ performance: null, loading: true, error: '' })
    reader.getPerformance.mockRejectedValueOnce(new Error('synthetic changed-range failure'))
    await reader.reload(selection)
    expect(reader.read(selection)).toEqual({
        performance: null,
        loading: false,
        error: 'synthetic changed-range failure',
    })
    let resolveOld!: (value: UsagePerformance) => void
    reader.getPerformance.mockImplementationOnce(() => new Promise(resolve => (resolveOld = resolve)))
    const old = reader.reload()
    const callsBeforeRefresh = reader.getPerformance.mock.calls
    const oldSignal = callsBeforeRefresh[callsBeforeRefresh.length - 1][1]!.signal
    const latest = { ...performance, summary: { ...performance.summary!, duration: { ...metric, mean: 12 } } }
    reader.getPerformance.mockResolvedValueOnce(latest)
    await reader.reload(selection)
    expect(oldSignal.aborted).toBe(true)
    resolveOld(performance)
    await old
    expect(reader.read(selection)).toEqual({ performance: latest, loading: false, error: '' })
    const calls = reader.getPerformance.mock.calls.length
    await reader.reload(selection, false)
    expect(reader.getPerformance).toHaveBeenCalledTimes(calls)
    expect(reader.read(selection, false)).toEqual({ performance: null, loading: false, error: '' })
})

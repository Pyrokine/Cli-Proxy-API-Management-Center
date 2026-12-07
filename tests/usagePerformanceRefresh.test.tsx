import type { PerformanceTrends as PerformanceTrendsComponent } from '@/components/usage/PerformanceTrends'
import type { PerformanceParams, UsagePerformance } from '@/services/api/usage'
import { HOUR_MS } from '@/utils/time/durations'
import { formatCompactNumber, METRIC_COLORS } from '@/utils/usage'
import { buildPerformanceSeries, PERFORMANCE_STATS } from '@/utils/usage/performance'
import { expect, mock, test } from 'bun:test'
import React, { type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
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

function performanceReader() {
    let result: Result = null
    let reload: () => Promise<UsagePerformance | null>
    const inflightRef = { current: null as AbortController | null }
    const getPerformance = mock((_params?: PerformanceParams, _options?: { signal: AbortSignal }) =>
        Promise.resolve(performance)
    )
    const performanceTimeKey = sourceCallback(hookFile, 'performanceTimeKey', {})
    const performanceRequestKey = sourceCallback(hookFile, 'performanceRequestKey', { performanceTimeKey })
    const hook = sourceCallback<
        (params: PerformanceParams, options: { enabled: boolean; refreshToken: number }) => ReadState
    >(hookFile, 'useUsagePerformance', {
        performanceRequestKey,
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
        useEffect: noop,
        usageApi: { getPerformance },
    })
    const read = (selection = params, enabled = true) => hook(selection, { enabled, refreshToken: 1 })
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
    METRIC_ACCENTS: sourceInitializer(trendFile, 'METRIC_ACCENTS', { METRIC_COLORS }),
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

function usagePage(rangeState: ReadState, liveState: ReadState) {
    const reads = [rangeState, liveState]
    const useUsagePerformance = mock(
        (_params: PerformanceParams, _options: { enabled: boolean; refreshToken: number }) => reads.shift()
    )
    const page = sourceCallback<() => ReactElement>(pageFile, 'UsagePage', {
        React,
        useTranslation: () => ({ t }),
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
        FilterBar: hidden,
        OverviewTab,
    })
    const tree = page()
    expect(useUsagePerformance).toHaveBeenCalledTimes(2)
    expect(useUsagePerformance.mock.calls[0]).toEqual([params, { enabled: true, refreshToken: 0 }])
    return tree
}

function elements(tree: ReactNode): ReactElement<Record<string, unknown>>[] {
    if (Array.isArray(tree)) {
        return tree.flatMap(elements)
    }
    return React.isValidElement<Record<string, unknown>>(tree)
        ? [tree, ...elements(tree.props.children as ReactNode)]
        : []
}

function alerts(tree: ReactNode) {
    return elements(tree)
        .filter(element => element.props.role === 'alert')
        .map(element => renderToStaticMarkup(element))
        .join('')
}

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

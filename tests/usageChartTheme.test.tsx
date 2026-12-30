import { Select } from '@/components/ui/Select'
import { translations } from '@/i18n/locales'
import type { UsagePerformance, UsageSummary } from '@/services/api/usage'
import { useThemeStore } from '@/stores/useThemeStore'
import { formatUnixTimestamp, maskApiKey } from '@/utils/format'
import {
    buildChartDataFromSummary,
    buildTokenBreakdownChartData,
    formatCompactNumber,
    formatSummaryCredentialLabel,
    formatUsd,
    getSummaryDataStart,
    getSummaryTrendValue,
    METRIC_COLORS,
    trendGroupColors,
} from '@/utils/usage'
import { buildChartOptions, getHourChartMinWidth, isolatedPointRadii } from '@/utils/usage/chartConfig'
import { buildPerformanceSeries, PERFORMANCE_STATS } from '@/utils/usage/performance'
import {
    formatSummaryCost,
    summaryToApiKeyStats,
    summaryToCredentialEntries,
    summaryToModelStats,
} from '@/utils/usage/summaryHelpers'
import { expect, test } from 'bun:test'
import type { ChartOptions, TooltipItem, TooltipModel } from 'chart.js'
import React, { type ReactNode } from 'react'
import { compile } from 'sass'
import { type Element, elements } from './reactElements'
import { sourceCallback, sourceInitializer } from './sourceCallbacks'

const unifiedFile = 'components/usage/UnifiedTrendChart.tsx'
const performanceFile = 'components/usage/PerformanceTrends.tsx'
const t = (key: string, values?: { count?: number }) => (values?.count === undefined ? key : `${key} ${values.count}`)
const styles = new Proxy<Record<string, string>>({}, { get: (_, key) => String(key) })
const css = compile(new URL('../src/styles/themes.scss', import.meta.url).pathname).css.replace(/\/\*[\s\S]*?\*\//g, '')
const tokens = (selector: string) =>
    Object.fromEntries(
        [...css.matchAll(/(?<selectors>[^{}]+)\{(?<body>[^{}]+)}/g)]
            .filter(([, selectors]) => selectors.trim().endsWith(selector))
            .flatMap(([, , body]) =>
                [...body.matchAll(/(?<key>--[\w-]+):\s*(?<value>[^;]+);/g)].map(([, key, value]) => [key, value.trim()])
            )
    )
const lightTokens = tokens(':root')
const darkTokens = { ...lightTokens, ...tokens('[data-theme=dark]') }
const whiteTokens = { ...lightTokens, ...tokens('[data-theme=white]') }
const totals = {
    requests: 2,
    success: 2,
    failure: 0,
    cost: 0.002,
    tokens: { input: 10, output: 5, cached: 2, reasoning: 1, total: 18 },
}
const period = { from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z', granularity: 'daily' as const }
const summary: UsageSummary = {
    period,
    totals,
    by_model: {},
    by_credential: {},
    by_api_key: {},
    time_series: [{ ...totals, time: period.from, has_cost: true }],
    time_series_by_model: {},
    time_series_by_credential: {},
    time_series_by_api_key: {},
}
const stat = { count: 2, mean: 5, p50: 4, p95: 6, p99: 7 }
const performance: UsagePerformance = {
    period,
    available: true,
    buckets: [{ start: period.from, end: period.to, throughput: stat, ttft: stat, duration: stat }],
    summary: { throughput: stat, ttft: stat, duration: stat },
}

const chartScope = {
    React,
    styles,
    pageStyles: styles,
    useTranslation: () => ({ t, i18n: { language: 'en' } }),
    useId: () => 'coverage-id',
    useRef: () => ({ current: null }),
    Link: 'a',
    formatSummaryCost,
    useTimezoneStore: () => 'UTC',
    buildChartOptions,
    getHourChartMinWidth,
    isolatedPointRadii,
    buildChartDataFromSummary,
    buildTokenBreakdownChartData,
    summaryToApiKeyStats,
    formatCompactNumber,
    formatUsd,
    formatUnixTimestamp,
    getSummaryDataStart,
    getSummaryTrendValue,
    Select,
    buildPerformanceSeries,
    trendGroupColors,
    PERFORMANCE_STATS,
    PERFORMANCE_METRICS: ['throughput', 'ttft', 'duration'],
    STAT_LABEL_KEYS: sourceInitializer(performanceFile, 'STAT_LABEL_KEYS', {}),
    formatStatValue: sourceCallback(performanceFile, 'formatStatValue', {}),
    Line: 'line-chart',
}

function mount(file: string, name: string, props: object) {
    let cursor = 0
    const memos: Array<{ deps: readonly unknown[]; value: unknown }> = []
    const memoize = <T,>(build: () => T, deps: readonly unknown[]) => {
        const index = cursor
        ++cursor
        const previous = memos[index]
        if (
            !previous ||
            deps.length !== previous.deps.length ||
            deps.some((value, at) => !Object.is(value, previous.deps[at]))
        ) {
            memos[index] = { deps, value: build() }
        }
        return memos[index].value as T
    }
    let unsubscribe: (() => void) | undefined
    let tree: ReactNode
    let renders = 0
    const render = () => {
        cursor = 0
        ++renders
        tree = component(props)
    }
    const component = sourceCallback<(props: object) => ReactNode>(file, name, {
        ...chartScope,
        useThemeStore: (selector: (state: ReturnType<typeof useThemeStore.getState>) => unknown) => {
            unsubscribe ??= useThemeStore.subscribe((next, previous) => {
                if (!Object.is(selector(next), selector(previous))) {
                    render()
                }
            })
            return selector(useThemeStore.getState())
        },
        useMemo: memoize,
        useState: <T,>(initial: T) => {
            const state = memoize(() => ({ value: initial }), [])
            return [
                state.value,
                (next: T | ((previous: T) => T)) => {
                    state.value = typeof next === 'function' ? (next as (previous: T) => T)(state.value) : next
                    render()
                },
            ]
        },
        useCallback: <T,>(callback: T, deps: readonly unknown[]) => memoize(() => callback, deps),
        METRIC_ACCENTS: sourceInitializer(file, 'METRIC_ACCENTS', { METRIC_COLORS }),
    })
    render()
    return {
        render,
        elements: () => elements(tree),
        charts: () => elements(tree).filter(element => element.type === 'line-chart'),
        renders: () => renders,
        unmount: () => unsubscribe?.(),
    }
}

function themeEnvironment() {
    const previous = useThemeStore.getState()
    const descriptors = Object.fromEntries(
        ['document', 'window', 'getComputedStyle'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
    )
    let appliedTheme = ''
    const listeners = new Set<() => void>()
    const mediaQuery = {
        matches: false,
        addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
        removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    }
    const root = {
        setAttribute: (_name: string, value: string) => (appliedTheme = value),
        removeAttribute: () => (appliedTheme = ''),
    }
    const colors = () => {
        if (appliedTheme === 'dark') {
            return darkTokens
        }
        return appliedTheme === 'white' ? whiteTokens : lightTokens
    }
    Object.defineProperties(globalThis, {
        document: { configurable: true, value: { documentElement: root } },
        window: { configurable: true, value: { matchMedia: () => mediaQuery } },
        getComputedStyle: {
            configurable: true,
            value: () => ({ getPropertyValue: (key: string) => colors()[key] ?? '' }),
        },
    })
    useThemeStore.getState().setTheme('dark')
    const cleanup = useThemeStore.getState().initializeTheme()
    return {
        colors,
        systemTheme: (dark: boolean) => {
            mediaQuery.matches = dark
            listeners.forEach(listener => listener())
        },
        restore: () => {
            cleanup()
            useThemeStore.setState(previous)
            for (const [key, descriptor] of Object.entries(descriptors)) {
                if (descriptor) {
                    Object.defineProperty(globalThis, key, descriptor)
                } else {
                    Reflect.deleteProperty(globalThis, key)
                }
            }
        },
    }
}

function expectTheme(chart: Element, colors: Record<string, string>) {
    const options = chart.props.options as ChartOptions<'line'>
    for (const axis of ['x', 'y']) {
        expect(options.scales).toMatchObject({
            [axis]: {
                ticks: { color: colors['--chart-tick-color'] },
                grid: { color: colors['--chart-grid-color'] },
                border: { color: colors['--chart-axis-color'] },
            },
        })
    }
    expect(options.plugins).toMatchObject({
        tooltip: {
            backgroundColor: colors['--chart-tooltip-bg'],
            titleColor: colors['--chart-tooltip-title'],
            bodyColor: colors['--chart-tooltip-body'],
            footerColor: colors['--chart-tooltip-title'],
            borderColor: colors['--chart-tooltip-border'],
        },
    })
}

for (const metric of ['requests', 'tokens', 'cost', 'token_breakdown'] as const) {
    test(`${metric} chart refreshes theme colors without changing its data or labels`, () => {
        const env = themeEnvironment()
        const view = mount(unifiedFile, 'UnifiedTrendChart', {
            summary,
            loading: false,
            chartDimension: 'total',
            metric,
        })
        try {
            const data = view.charts()[0].props.data
            expectTheme(view.charts()[0], env.colors())
            for (const theme of ['white', 'light', 'dark', 'light', 'dark', 'auto'] as const) {
                useThemeStore.getState().setTheme(theme)
                expectTheme(view.charts()[0], env.colors())
                expect(view.charts()[0].props.data).toBe(data)
            }
            for (const dark of [true, false]) {
                env.systemTheme(dark)
                expectTheme(view.charts()[0], env.colors())
                expect(view.charts()[0].props.data).toBe(data)
            }
            expect(view.renders()).toBeGreaterThan(1)
        } finally {
            view.unmount()
            env.restore()
        }
    })
}

function tooltipLabel(chart: Element, dataIndex: number, datasetIndex: number) {
    return (chart.props.options as ChartOptions<'line'>).plugins?.tooltip?.callbacks?.label?.call(
        {} as TooltipModel<'line'>,
        { datasetIndex, dataIndex } as TooltipItem<'line'>
    )
}

function tooltipFooter(chart: Element, dataIndex: number, ...datasetIndices: number[]) {
    return (chart.props.options as ChartOptions<'line'>).plugins?.tooltip?.callbacks?.footer?.call(
        {} as TooltipModel<'line'>,
        datasetIndices.map(datasetIndex => ({ datasetIndex, dataIndex }) as TooltipItem<'line'>)
    )
}

function activityPoint(hour: number, values: Partial<UsageSummary['time_series'][number]>) {
    return { ...summary.time_series[0], time: `2026-12-01T0${hour}:00:00Z`, ...values }
}

test('request and success counts share one axis and each group keeps its own success rate', () => {
    const env = themeEnvironment()
    const failed = activityPoint(0, { requests: 1, success: 0, failure: 1 })
    const unrecorded = activityPoint(1, { requests: 0, success: 0, failure: 0 })
    const successful = activityPoint(2, { requests: 3, success: 3, failure: 0 })
    const view = mount(unifiedFile, 'UnifiedTrendChart', {
        summary: {
            ...summary,
            totals: { ...totals, requests: 5, success: 3, failure: 2 },
            time_series: [failed, unrecorded, { ...successful, requests: 4, failure: 1 }],
            time_series_by_model: { Alpha: [failed, successful], Beta: [{ ...failed, time: successful.time }] },
        },
        liveSummary: { ...summary, totals: failed },
        granularity: 'hourly',
        loading: false,
        chartDimension: 'model',
        metric: 'requests',
    })
    const legend = () =>
        view.elements().find(element => element.props.title === 'usage_stats.success_requests · Alpha')!
    try {
        expect(view.elements().some(element => element.type === Select)).toBe(false)
        expect(view.charts()).toHaveLength(1)
        const [chart] = view.charts()
        expect(chart.props.data).toMatchObject({
            datasets: [
                { data: [1, null, 3], spanGaps: false, pointRadius: [2, 0, 2], hidden: false },
                { data: [0, null, 3], borderDash: [5, 4], spanGaps: false, pointRadius: [2, 0, 2], hidden: false },
                { data: [null, null, 1] },
                { data: [null, null, 0] },
            ],
        })
        const options = chart.props.options as ChartOptions<'line'>
        expect(Object.keys(options.scales ?? {})).toEqual(['x', 'y'])
        expect(tooltipLabel(chart, 0, 1)).toBe('usage_stats.success_requests · Alpha: 0')
        expect(tooltipFooter(chart, 0, 1, 0)).toEqual(['usage_stats.success_rate · Alpha: 0%'])
        expect(tooltipFooter(chart, 2, 1, 0, 3, 2)).toEqual([
            'usage_stats.success_rate · Alpha: 100%',
            'usage_stats.success_rate · Beta: 0%',
        ])
        expect(legend().type).toBe('button')
        expect(legend().props['aria-pressed']).toBe(true)
        ;(legend().props.onClick as () => void)()
        expect(legend().props['aria-pressed']).toBe(false)
        expect(view.charts()[0].props.data).toMatchObject({
            datasets: [{ hidden: false }, { hidden: true }, { hidden: false }, { hidden: false }],
        })
        expect(tooltipFooter(view.charts()[0], 0, 0)).toEqual(['usage_stats.success_rate · Alpha: 0%'])
        const span = (className: string) => view.elements().find(element => element.props.className === className)!
        expect(React.Children.toArray(span(styles.summaryTotal).props.children)).toContain('5')
        expect(React.Children.toArray(span(styles.summaryLive).props.children)).toContain('1')
    } finally {
        view.unmount()
        env.restore()
    }
})

test('the cache read curve shows bucket values and hit rate in the tooltip', () => {
    const env = themeEnvironment()
    const paired = activityPoint(0, {
        tokens: {
            ...totals.tokens,
            input: 1000,
            total: 1018,
            cache_read: 80,
            cache_hit: { input_tokens: 60, cache_read_tokens: 15 },
        },
    })
    const legacy = activityPoint(1, { tokens: { ...totals.tokens, cache_read: 40, cache_write: 70 } })
    const zero = activityPoint(2, {
        tokens: { ...totals.tokens, cache_read: 0, cache_hit: { input_tokens: 10, cache_read_tokens: 0 } },
    })
    const unknown = activityPoint(3, { tokens: { ...totals.tokens, cache_read: 0, cached: 1000 } })
    const view = mount(unifiedFile, 'UnifiedTrendChart', {
        summary: { ...summary, totals: paired, time_series: [paired, legacy, zero, unknown] },
        liveSummary: { ...summary, totals: zero },
        granularity: 'hourly',
        loading: false,
        chartDimension: 'total',
        metric: 'tokens',
        isMobile: true,
    })
    try {
        expect(view.charts()).toHaveLength(1)
        const [chart] = view.charts()
        expect(chart.props.data).toMatchObject({
            datasets: [
                { label: 'usage_stats.total_tokens', data: [1018, 18, 18, 18], spanGaps: false, hidden: false },
                { label: 'usage_stats.cache_read_tokens', data: [80, 40, 0, null], spanGaps: false, hidden: false },
            ],
        })
        expect(tooltipLabel(chart, 0, 1)).toBe('usage_stats.cache_read_tokens: 80')
        expect(tooltipFooter(chart, 0, 0, 1)).toEqual(['usage_stats.cache_hit_rate: 25%'])
        expect(tooltipFooter(chart, 1, 0, 1)).toEqual([
            'usage_stats.cache_hit_rate: usage_stats.request_events_not_recorded',
        ])
        expect(tooltipLabel(chart, 2, 1)).toBe('usage_stats.cache_read_tokens: 0')
        expect(tooltipFooter(chart, 2, 0, 1)).toEqual(['usage_stats.cache_hit_rate: 0%'])
        expect(tooltipFooter(chart, 3, 0)).toEqual([
            'usage_stats.cache_read_tokens: usage_stats.request_events_not_recorded',
            'usage_stats.cache_hit_rate: usage_stats.request_events_not_recorded',
        ])
        const span = (className: string) => view.elements().find(element => element.props.className === className)!
        expect(React.Children.toArray(span(styles.summaryTotal).props.children)).toContain(formatCompactNumber(1018))
        expect(React.Children.toArray(span(styles.summaryLive).props.children)).toContain('18')
        expect(
            view
                .elements()
                .some(element => element.type === Select || element.type === 'details' || element.type === 'table')
        ).toBe(false)
    } finally {
        view.unmount()
        env.restore()
    }
})

test('cost disclosure expands outside the chart, preserving the plotted amount and missing price link', () => {
    const env = themeEnvironment()
    const count = (requests: number) => ({ requests, tokens: requests * 9 })
    const cost_coverage = { complete: count(0), partial: count(1), unpriced: count(1) }
    const view = mount(unifiedFile, 'UnifiedTrendChart', {
        summary: { ...summary, totals: { ...totals, cost_coverage } },
        loading: false,
        chartDimension: 'total',
        metric: 'cost',
    })
    try {
        const control = () => view.elements().find(node => node.props['data-usage-section'] === 'prices')!
        const panel = () => view.elements().find(node => node.props.id === control().props['aria-controls'])!
        const chart = view.charts()[0]
        expect(control().type).toBe('button')
        expect(control().props['aria-expanded']).toBe(false)
        expect(panel().props.hidden).toBe(true)
        expect(view.elements().filter(node => node.props.role === 'group')).toHaveLength(0)
        ;(control().props.onClick as () => void)()
        expect(control().props['aria-expanded']).toBe(true)
        expect(panel().props.hidden).toBe(false)
        expect(elements(panel()).some(node => node.props.to === '/models?unpriced=1')).toBe(true)
        expect(elements(panel()).some(node => node.type === 'line-chart')).toBe(false)
        expect(view.charts()[0].props.data).toBe(chart.props.data)
        const tooltip = (chart.props.options as ChartOptions<'line'>).plugins?.tooltip
        expect(
            tooltip?.callbacks?.footer?.call({} as TooltipModel<'line'>, [
                { parsed: { y: totals.cost } } as TooltipItem<'line'>,
            ])
        ).toBe('usage_stats.dimension_total: $0.002')
        ;(control().props.onClick as () => void)()
        expect(panel().props.hidden).toBe(true)
    } finally {
        view.unmount()
        env.restore()
    }
})

for (const metric of ['tokens', 'token_breakdown']) {
    test(`${metric} uses compact units and retains precise total and hourly counts`, () => {
        const env = themeEnvironment()
        const withTokens = (total: number) => ({
            ...summary,
            totals: { ...totals, tokens: { ...totals.tokens, total } },
        })
        const view = mount(unifiedFile, 'UnifiedTrendChart', {
            summary: withTokens(51_868_789_321),
            liveSummary: withTokens(70_201_134),
            loading: false,
            chartDimension: 'total',
            metric,
        })
        try {
            const options = view.charts()[0].props.options as {
                scales: { y: { ticks: { callback: (n: number) => string } } }
            }
            const tick = options.scales.y.ticks.callback
            expect([0, 1_500, 70_201_134, 999_999_999, 51_868_789_321, 1_234_567_890_123].map(tick)).toEqual([
                '0',
                '1.5K',
                '70.2M',
                '1.0B',
                '51.9B',
                '1.2T',
            ])
            const total = view.elements().find(node => node.props.className === styles.summaryTotal)!
            const live = view.elements().find(node => node.props.className === styles.summaryLive)!
            expect(total.props.title).toBe('51,868,789,321')
            expect(live.props.title).toBe('70,201,134')
            expect(React.Children.toArray(total.props.children)).toContain('51.9B')
            expect(React.Children.toArray(live.props.children)).toContain('70.2M')
            if (metric === 'token_breakdown') {
                expect(view.elements().some(node => node.props.className === styles.chartWrapper)).toBe(false)
                expect(view.elements().filter(node => node.props.className === styles.metricTitle)).toHaveLength(1)
            }
        } finally {
            view.unmount()
            env.restore()
        }
    })
}

test('the cache reading curve and tooltip have labels in all bundled locales', () => {
    for (const { usage_stats: labels } of Object.values(translations)) {
        expect(labels.cache_read_tokens).toBeTruthy()
        expect(labels.cache_hit_rate).toBeTruthy()
    }
})

test('a parent rerender with unchanged summary reads the current theme colors', () => {
    const env = themeEnvironment()
    const view = mount(unifiedFile, 'UnifiedTrendChart', { summary, loading: false, chartDimension: 'total' })
    try {
        const before = view.charts()[0].props.options
        useThemeStore.getState().setTheme('white')
        view.render()
        expectTheme(view.charts()[0], env.colors())
        expect(view.charts()[0].props.options).not.toBe(before)
    } finally {
        view.unmount()
        env.restore()
    }
})

const renderOverview = sourceCallback<(props: object) => ReactNode>('components/usage/OverviewTab.tsx', 'OverviewTab', {
    ...chartScope,
    useMemo: <T,>(read: () => T) => read(),
    summaryToModelStats,
    summaryToCredentialEntries,
    formatSummaryCredentialLabel,
    maskApiKey,
    UnifiedTrendChart: 'usage-trend',
    PerformanceTrends: 'performance-trends',
    ServiceHealthCard: 'health-card',
    ModelStatsCard: 'stats-card',
    TokenBreakdownChart: 'token-breakdown',
})

function overviewCharts(props: object) {
    const tree = elements(renderOverview({ loading: false, ...props }))
    return {
        usage: tree.filter(element => element.type === 'usage-trend'),
        performance: tree.find(element => element.type === 'performance-trends')!,
    }
}

test('both rows keep exact credential groups, gaps and the selected statistic', () => {
    const env = themeEnvironment()
    const selected = 'selected-filter'
    const missing = 'missing-filter'
    const display = 'codex:Fixture account [identity]'
    const other = 'other-filter'
    const credential = { success: 2, failure: 0, provider: 'codex', source_kind: 'identity' as const }
    const bucket = { ...performance.buckets[0], throughput: { ...stat, count: 3, mean: 19, p99: 56 } }
    const { usage, performance: performanceTrend } = overviewCharts({
        chartDimension: 'credential',
        trendGroupKeys: [selected, missing],
        summary: {
            ...summary,
            by_credential: {
                [display]: { ...credential, source: 'Fixture account', filter_key: selected },
                [missing]: { ...credential, source: 'Different account', filter_key: other },
            },
            time_series_by_credential: { [display]: summary.time_series, [missing]: summary.time_series },
        },
        groupOptionsSummary: {
            ...summary,
            by_credential: {
                'Missing account': { ...credential, source: 'Missing account', filter_key: missing },
            },
        },
        performance: {
            ...performance,
            group_by: 'credential',
            groups: { [selected]: [bucket], [other]: performance.buckets },
            summary: { throughput: { ...stat, count: 1 }, ttft: { ...stat, count: 0 }, duration: stat },
        },
        livePerformance: performance,
    })
    expect(usage).toHaveLength(3)
    expect(usage[0].props.selectedGroups).toBe(performanceTrend.props.selectedGroups)
    const upper = mount(unifiedFile, 'UnifiedTrendChart', usage[0].props)
    const lower = mount(performanceFile, 'PerformanceTrends', performanceTrend.props)
    try {
        expect(upper.charts()[0].props.data).toMatchObject({
            datasets: [
                { id: `credential:${selected}`, data: [2] },
                { id: `comparison:credential:${selected}`, data: [2] },
                { id: `credential:${missing}`, data: [null] },
                { id: `comparison:credential:${missing}`, data: [null] },
            ],
        })
        expect(upper.elements().filter(element => element.props.className === styles.legendStatus)).toHaveLength(2)
        expect(lower.charts()).toHaveLength(3)
        expect(lower.charts()[0].props.data).toMatchObject({
            datasets: [
                {
                    id: `credential:${selected}`,
                    label: display,
                    data: [19],
                    borderColor: trendGroupColors(selected)[2],
                },
                { id: `credential:${missing}`, label: 'Missing account', data: [null] },
            ],
        })
        const percentileButton = lower
            .elements()
            .find(element => element.props.children === 'usage_stats.performance_stat_p99')!
        ;(percentileButton.props.onClick as () => void)()
        const chart = lower.charts()[0]
        expect(chart.props.data).toMatchObject({ datasets: [{ data: [56], spanGaps: false }, { data: [null] }] })
        expect(chart.props.datasetIdKey).toBe('id')
        const label = (chart.props.options as ChartOptions<'line'>).plugins?.tooltip?.callbacks?.label
        expect(
            label?.call(
                {} as TooltipModel<'line'>,
                {
                    dataset: { label: display },
                    datasetIndex: 0,
                    dataIndex: 0,
                    parsed: { x: 0, y: 56 },
                } as TooltipItem<'line'>
            )
        ).toBe(`${display}: 56 tok/s · usage_stats.performance_samples 3`)
        expect(
            lower
                .elements()
                .filter(element => element.props.className === styles.samples)
                .map(element => element.props.children)
        ).toEqual([
            'usage_stats.performance_samples 1',
            'usage_stats.performance_samples 0',
            'usage_stats.performance_samples 2',
        ])
        const live = lower.elements().find(element => element.props.className === styles.summaryLive)!
        expect(React.Children.toArray(live.props.children)).toContain('7')
        expect(lower.elements().filter(element => element.type === 'li')).toHaveLength(6)
        expect(
            lower
                .elements()
                .filter(
                    ({ props }) =>
                        Array.isArray(props.children) &&
                        props.children.includes('usage_stats.request_events_not_recorded')
                )
        ).toHaveLength(3)
    } finally {
        upper.unmount()
        lower.unmount()
        env.restore()
    }
})

test('canonical API key groups remain distinct even when their aliases match', () => {
    const env = themeEnvironment()
    const keys = ['key-id-a', 'key-id-b', '(none)']
    const stats = { ...totals, alias: 'Same name' }
    const { usage, performance: performanceTrend } = overviewCharts({
        chartDimension: 'api_key',
        trendGroupKeys: keys,
        summary: {
            ...summary,
            by_api_key: { [keys[0]]: stats, [keys[1]]: stats, '(none)': totals },
            time_series_by_api_key: { [keys[0]]: summary.time_series, [keys[1]]: [] },
        },
        performance: {
            ...performance,
            group_by: 'api_key',
            groups: { [keys[0]]: performance.buckets, [keys[1]]: [], '(none)': performance.buckets },
        },
    })
    const upper = mount(unifiedFile, 'UnifiedTrendChart', usage[2].props)
    const lower = mount(performanceFile, 'PerformanceTrends', performanceTrend.props)
    try {
        const datasets = keys.map((key, index) => ({
            id: `api_key:${key}`,
            label: index < 2 ? 'Same name' : 'usage_stats.filter_api_key_none',
        }))
        expect(upper.charts()[0].props.data).toMatchObject({
            datasets: datasets.map((dataset, index) => ({ ...dataset, borderColor: trendGroupColors(keys[index])[0] })),
        })
        expect(lower.charts()[0].props.data).toMatchObject({
            datasets: datasets.map((dataset, index) => {
                const [total, subset, performanceColor] = trendGroupColors(keys[index])
                expect(performanceColor).not.toBe(total)
                expect(performanceColor).not.toBe(subset)
                return { ...dataset, borderColor: performanceColor }
            }),
        })
    } finally {
        upper.unmount()
        lower.unmount()
        env.restore()
    }
})

test('a server without the requested group contract shows a notice and no aggregate curve in grouped mode', () => {
    const env = themeEnvironment()
    const view = mount(performanceFile, 'PerformanceTrends', {
        performance,
        loading: false,
        chartDimension: 'model',
        selectedGroups: [{ id: 'Alpha', label: 'Alpha' }],
    })
    try {
        expect(view.charts()).toHaveLength(0)
        expect(view.elements().find(element => element.props.role === 'status')?.props.children).toBe(
            'usage_stats.performance_grouping_unavailable'
        )
        for (const { usage_stats: labels } of Object.values(translations)) {
            expect(labels.performance_grouping_unavailable).toBeTruthy()
        }
    } finally {
        view.unmount()
        env.restore()
    }
})

test('performance charts follow manual and system theme changes without refreshing data', () => {
    const env = themeEnvironment()
    const view = mount(performanceFile, 'PerformanceTrends', { performance, loading: false })
    try {
        expect(view.charts()).toHaveLength(3)
        const values = view.charts().map(chart => chart.props.data)
        for (const theme of ['white', 'light', 'dark', 'auto'] as const) {
            useThemeStore.getState().setTheme(theme)
            view.charts().forEach((chart, index) => {
                expectTheme(chart, env.colors())
                expect(chart.props.data).toEqual(values[index])
            })
        }
        for (const dark of [true, false]) {
            env.systemTheme(dark)
            view.charts().forEach(chart => expectTheme(chart, env.colors()))
        }
        expect(view.renders()).toBeGreaterThan(1)
    } finally {
        view.unmount()
        env.restore()
    }
})

import type { UsagePerformance, UsageSummary } from '@/services/api/usage'
import { useThemeStore } from '@/stores/useThemeStore'
import { formatUnixTimestamp } from '@/utils/format'
import {
    buildChartDataFromSummary,
    buildTokenBreakdownChartData,
    formatCompactNumber,
    formatUsd,
    getSummaryDataStart,
    METRIC_COLORS,
} from '@/utils/usage'
import { buildChartOptions, getHourChartMinWidth } from '@/utils/usage/chartConfig'
import { buildPerformanceSeries, PERFORMANCE_STATS } from '@/utils/usage/performance'
import { summaryToApiKeyStats } from '@/utils/usage/summaryHelpers'
import { expect, test } from 'bun:test'
import type { ChartOptions } from 'chart.js'
import React, { type ReactElement, type ReactNode } from 'react'
import { compile } from 'sass'
import { sourceCallback, sourceInitializer } from './sourceCallbacks'

const unifiedFile = 'components/usage/UnifiedTrendChart.tsx'
const performanceFile = 'components/usage/PerformanceTrends.tsx'
const noop = () => {}
const t = (key: string) => key
const styles = new Proxy<Record<string, string>>({}, { get: (_, key) => String(key) })
const css = compile(new URL('../src/styles/themes.scss', import.meta.url).pathname).css.replace(/\/\*[\s\S]*?\*\//g, '')
const tokens = (selector: string) =>
    Object.fromEntries(
        [...css.matchAll(/([^{}]+)\{([^{}]+)}/g)]
            .filter(match => match[1].trim().endsWith(selector))
            .flatMap(match =>
                [...match[2].matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, key, value]) => [key, value.trim()])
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

type Element = ReactElement<Record<string, unknown>>
function chartElements(tree: ReactNode): Element[] {
    if (Array.isArray(tree)) {
        return tree.flatMap(chartElements)
    }
    if (!React.isValidElement<Record<string, unknown>>(tree)) {
        return []
    }
    return tree.type === 'line-chart' ? [tree] : chartElements(tree.props.children as ReactNode)
}

const chartScope = {
    React,
    styles,
    pageStyles: styles,
    useTranslation: () => ({ t, i18n: { language: 'en' } }),
    useTimezoneStore: () => 'UTC',
    buildChartOptions,
    getHourChartMinWidth,
    buildChartDataFromSummary,
    buildTokenBreakdownChartData,
    summaryToApiKeyStats,
    formatCompactNumber,
    formatUsd,
    formatUnixTimestamp,
    getSummaryDataStart,
    buildPerformanceSeries,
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
        const index = cursor++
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
        useState: <T,>(initial: T) => [memoize(() => initial, []), noop],
        useCallback: <T,>(callback: T, deps: readonly unknown[]) => memoize(() => callback, deps),
        METRIC_ACCENTS: sourceInitializer(file, 'METRIC_ACCENTS', { METRIC_COLORS }),
    })
    render()
    return {
        render,
        charts: () => chartElements(tree),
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
    const colors = () => (appliedTheme === 'dark' ? darkTokens : appliedTheme === 'white' ? whiteTokens : lightTokens)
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

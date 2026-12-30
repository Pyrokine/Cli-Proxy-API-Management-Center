import {
    failureSelection,
    type FailureTarget,
    parseUsageLink,
    type UsageSelection,
    type useUsageNavigation,
} from '@/components/usage/hooks/useUsageNavigation'
import { usageSummaryRequestKey } from '@/components/usage/hooks/useUsageSummary'
import { OverviewTab } from '@/components/usage/OverviewTab'
import { UnifiedTrendChart } from '@/components/usage/UnifiedTrendChart'
import { translations } from '@/i18n/locales'
import { apiClient } from '@/services/api/client'
import { type EventsParams, usageApi, type UsageSummary } from '@/services/api/usage'
import { HOUR_MS } from '@/utils/time/durations'
import { buildCandidateUsageSourceIds, buildChartDataFromSummary, formatUsd } from '@/utils/usage'
import { expect, mock, spyOn, test } from 'bun:test'
import { createInstance } from 'i18next'
import React, { type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { MemoryRouter } from 'react-router'
import ts from 'typescript'
import { jsxAttribute, sourceCallback, sourceExpression } from './sourceCallbacks'

const page = 'pages/UsagePage.tsx'
const hook = 'components/usage/hooks/useUsageNavigation.ts'
const card = 'components/usage/RequestEventsDetailsCard.tsx'
const trend = 'components/usage/UnifiedTrendChart.tsx'
const model = 'group/synthetic + model'
const key = `sha256:${'1'.repeat(64)}`
const dateRange = { from: '2026-11-10T00:03:42.123456789Z', to: '2026-11-10T02:00:00.000002345Z', preset: '' }
const selection: UsageSelection = {
    tab: 'overview',
    dateRange,
    heatmapPageOffset: 2,
    models: [model, 'other'],
    apiKeys: [key, '(none)'],
    credentials: ['a:identity:one', 'b:identity:two'],
    status: 'success',
    speeds: ['standard'],
    requestedSpeeds: ['unknown'],
}
const t = (name: string) => name
const noop = () => {}

async function render(view: ReactNode) {
    const locale = createInstance()
    await locale.init({
        lng: 'en',
        fallbackLng: false,
        resources: { en: { translation: translations.en } },
    })
    const globals = ['document', 'getComputedStyle'].map(
        key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const
    )
    Object.defineProperties(globalThis, {
        document: { configurable: true, value: { documentElement: {} } },
        getComputedStyle: { configurable: true, value: () => ({ getPropertyValue: () => '' }) },
    })
    try {
        return renderToStaticMarkup(
            <I18nextProvider i18n={locale}>
                <MemoryRouter>{view}</MemoryRouter>
            </I18nextProvider>
        )
    } finally {
        for (const [key, descriptor] of globals) {
            if (descriptor) {
                Object.defineProperty(globalThis, key, descriptor)
            } else {
                Reflect.deleteProperty(globalThis, key)
            }
        }
    }
}

function summary(complete: number, partial: number, unpriced: number, cost: number): UsageSummary {
    const requests = complete + partial + unpriced
    const count = (value: number) => ({ requests: value, tokens: value * 3 })
    const totals = {
        requests,
        success: 0,
        failure: requests,
        cost,
        tokens: { input: requests, output: requests * 2, cached: 0, reasoning: 0, total: requests * 3 },
        cost_coverage: { complete: count(complete), partial: count(partial), unpriced: count(unpriced) },
    }
    return {
        period: { ...dateRange, granularity: 'hourly' },
        totals,
        by_model: { [model]: totals },
        by_credential: {
            display: {
                provider: 'a',
                source: 'alias',
                filter_key: selection.credentials[0],
                success: 0,
                failure: requests,
            },
        },
        by_api_key: { [key]: { ...totals, alias: 'Client' } },
        time_series: [{ time: dateRange.from, ...totals, has_cost: cost > 0 }],
        time_series_by_api_key: {},
        time_series_by_credential: {},
        time_series_by_model: {},
    }
}

function eventQuery(filters: Partial<UsageSelection>) {
    return sourceCallback<() => EventsParams>(card, 'eventsParams', {
        applyFilters: sourceCallback(card, 'applyFilters', {}),
        toBackendSortField: sourceCallback(card, 'toBackendSortField', {}),
        page: 1,
        pageSize: 25,
        sortField: 'timestampMs',
        sortDir: 'desc',
        effectiveDateRange: filters.dateRange,
        topModels: filters.models ?? [],
        topCredentials: filters.credentials ?? [],
        topApiKeys: filters.apiKeys ?? [],
        searchQuery: '',
        statusFilter: filters.status,
        speedFilters: filters.speeds,
        requestedSpeedFilters: filters.requestedSpeeds,
    })()
}

test('failure links narrow one dimension and keep both speed filters without changing the overview', () => {
    const cases: [FailureTarget, string, string[], string][] = [
        [{ model }, model, selection.apiKeys, selection.credentials.join(',')],
        [{ apiKey: key }, selection.models.join(','), [key], selection.credentials.join(',')],
        [{ apiKey: '(none)' }, selection.models.join(','), ['(none)'], selection.credentials.join(',')],
        [{ credentials: ['b:identity:two'] }, selection.models.join(','), selection.apiKeys, 'b:identity:two'],
    ]
    const before = structuredClone(selection)
    for (const [target, models, keys, source] of cases) {
        const details = failureSelection(selection, dateRange, target)
        expect(details).toMatchObject({
            tab: 'events',
            speeds: selection.speeds,
            requestedSpeeds: selection.requestedSpeeds,
            status: 'failure',
        })
        expect(eventQuery(details)).toEqual({
            speed: selection.speeds,
            requested_speed: selection.requestedSpeeds,
            page: 1,
            page_size: 25,
            from: dateRange.from,
            to: dateRange.to,
            view: 'compact',
            sort: 'timestamp',
            order: 'desc',
            status: 'failure',
            api_key_identity: 'canonical',
            model: models,
            api_key: keys,
            source,
        })
    }
    expect(selection).toEqual(before)
})

test('heatmap failures retain the exact first/last instants and never include a neighbouring hour', () => {
    const bucket = (hour: number) => {
        const startTime = Date.parse('2026-11-10T00:00:00Z') + hour * HOUR_MS
        return eventQuery(failureSelection(selection, dateRange, { startTime, endTime: startTime + HOUR_MS }))
    }
    expect(bucket(0)).toMatchObject({ from: dateRange.from, to: '2026-11-10T00:59:59.999999999Z' })
    expect(bucket(1)).toMatchObject({
        from: '2026-11-10T01:00:00.000Z',
        to: '2026-11-10T01:59:59.999999999Z',
        status: 'failure',
        source: selection.credentials.join(','),
        api_key: selection.apiKeys,
        model: selection.models.join(','),
    })
    expect(bucket(2)).toMatchObject({ from: '2026-11-10T02:00:00.000Z', to: dateRange.to })
})

test('overview only offers failures for nonzero counts, with safe aliases and keyboard buttons', async () => {
    const data = summary(2, 0, 0, 1)
    data.by_model.extra = { ...data.totals, success: 2, failure: 0 }
    const html = await render(
        <OverviewTab
            usage={null}
            isMobile={false}
            loading={false}
            chartDimension="total"
            summary={data}
            heatmapSummary={data}
            fromMs={Date.parse(dateRange.from)}
            toMs={Date.parse(dateRange.to)}
            onOpenFailures={noop}
            credentials={{
                loading: false,
                geminiKeys: [],
                claudeConfigs: [],
                codexConfigs: [],
                vertexConfigs: [],
                openaiProviders: [],
                authFileMap: new Map(),
            }}
        />
    )
    for (const name of ['model', 'apiKey', 'credential', 'health']) {
        expect(html.match(new RegExp(`<button[^>]+data-usage-section="${name}"`, 'g'))).toHaveLength(1)
    }
    expect(html).toContain('Client: View failed requests (2)')
    expect(html).not.toContain(key)
})

test('clicks use canonical filter identities instead of the row name or alias', () => {
    const file = 'components/usage/ModelStatsCard.tsx'
    const onOpenFailures = mock()
    const source = { currentTarget: {} }
    const FailureCount = sourceCallback<(props: object) => ReactElement<{ onClick: (event: object) => void }>>(
        file,
        'FailureCount',
        { React, useTranslation: () => ({ t }), styles: {} }
    )
    const cases: [string, object, FailureTarget][] = [
        [file, { model, failureCount: 4 }, { model }],
        [file, { model: 'alias', key, failureCount: 4 }, { apiKey: key }],
        [
            'components/usage/CredentialStatsCard.tsx',
            { displayName: 'alias', failure: 4, filterKeys: selection.credentials },
            { credentials: selection.credentials },
        ],
    ]
    for (const [path, row, expected] of cases) {
        const cell = sourceExpression<ReactElement<object>>(
            path,
            (node, tree) => ts.isJsxSelfClosingElement(node) && node.tagName.getText(tree) === 'FailureCount',
            { React, t, FailureCount, row, onOpenFailures }
        )
        FailureCount(cell.props).props.onClick(source)
        expect(onOpenFailures).toHaveBeenLastCalledWith(expected, source.currentTarget)
    }
    const bucket = { startTime: 0, endTime: HOUR_MS }
    const click = sourceExpression<(event: object) => void>(
        'components/usage/ServiceHealthCard.tsx',
        (node, tree) =>
            ts.isArrowFunction(node) &&
            jsxAttribute(node)?.name.getText(tree) === 'onClick' &&
            node.getText(tree).includes('onOpenFailures'),
        { detail: bucket, onOpenFailures }
    )
    click(source)
    expect(onOpenFailures).toHaveBeenLastCalledWith(bucket, source.currentTarget)
})

test('a provider row retains all original credential filter keys instead of its UI index', () => {
    const stats = 'components/usage/CredentialStatsCard.tsx'
    const provider = { name: 'Synthetic', prefix: 'group' }
    const [prefix] = buildCandidateUsageSourceIds(provider)
    const entries = [
        { provider: 'openai', filterKey: `openai:${prefix}`, success: 1, failure: 1 },
        { provider: '', normalizedSourceId: prefix, filterKey: 'old-group', success: 0, failure: 2 },
    ]
    const rows = sourceCallback<() => object[]>(stats, 'rows', {
        summary: { by_credential: {} },
        summaryToCredentialEntries: () => entries,
        usage: null,
        geminiKeys: [],
        claudeConfigs: [],
        codexConfigs: [],
        vertexConfigs: [],
        openaiProviders: [provider],
        authFileMap: new Map(),
        buildCandidateUsageSourceIds,
    })()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ key: 'openai:0', failure: 3, filterKeys: entries.map(entry => entry.filterKey) })
})

test('fast link reaches events as requested tier only, with URL-decoded model and original timestamps', async () => {
    const query = new URLSearchParams({ model, requested_speed: 'fast', from: dateRange.from, to: dateRange.to })
    const filters = parseUsageLink(`?${query}`)!
    expect(filters).toMatchObject({ tab: 'events', dateRange, models: [model], requestedSpeeds: ['fast'], speeds: [] })
    const get = spyOn(apiClient, 'get').mockResolvedValue({ events: [], total: 0, requested_speed_filter: 'fast' })
    try {
        await usageApi.getEvents(eventQuery(filters))
        const url = new URL(String(get.mock.calls[0][0]), 'https://fixture.invalid')
        expect(url.pathname).toBe('/usage/events')
        expect(url.searchParams.has('speed')).toBe(false)
        for (const [field, value] of query) {
            expect(url.searchParams.getAll(field)).toEqual([value])
        }
    } finally {
        get.mockRestore()
    }
    expect(parseUsageLink('?requested_speed=fast&speed=unknown')).toMatchObject({
        requestedSpeeds: ['fast'],
        speeds: ['unknown'],
    })
    const completed = parseUsageLink(`?model=example&status=success&from=${dateRange.from}&to=${dateRange.to}`)!
    expect(completed.tab).toBe('events')
    expect(eventQuery(completed)).toMatchObject({
        model: 'example',
        status: 'success',
        from: dateRange.from,
        to: dateRange.to,
    })
    expect(eventQuery(completed).requested_speed).toBeUndefined()
    expect(parseUsageLink('?requested_speed=invalid')).toBeNull()
    expect(parseUsageLink('?from=2026-02-30T10:00:00Z&to=2026-03-02T11:00:00Z')).toBeNull()
    expect(parseUsageLink(`?from=${dateRange.to}&to=${dateRange.from}`)).toBeNull()
    expect(parseUsageLink('?from=bad')).toBeNull()
})

test('history stores only the parent key and restores the precise overview within the original connection', () => {
    const navigate = mock()
    const position = { top: 940, left: 31, tableTop: 22, section: 'model' }
    let generation = 1
    let location: { key: string; state?: object } = { key: 'overview' }
    const navigation = sourceCallback<typeof useUsageNavigation>(hook, 'useUsageNavigation', {
        useAuthStore: () => generation,
        apiClient: { getAuthGeneration: () => generation },
        useLocation: () => location,
        useNavigate: () => navigate,
        previousView: undefined,
        capturePosition: () => position,
        parseUsageLink,
    })
    const details = failureSelection(selection, dateRange, { model })
    const remember = navigation().remember
    remember({} as HTMLElement, selection, details)
    expect(navigate).toHaveBeenCalledWith('/usage', { state: { usageFrom: 'overview' } })
    const events = { key: 'details', state: { usageFrom: 'overview' } }
    location = events
    expect(navigation().initial).toEqual(details)
    navigation().onBack!()
    expect(navigate).toHaveBeenLastCalledWith(-1)
    location = { key: 'overview' }
    expect(navigation()).toMatchObject({ position, initial: selection })
    generation++
    expect(navigation().position).toBeUndefined()
    expect(navigation().initial?.models).toEqual([])
    location = events
    expect(navigation().initial).toBeNull()
    remember({} as HTMLElement, selection, details)
    expect(navigate).toHaveBeenCalledTimes(2)
})

test('return restores both the main page and the inner scroller before focusing the failure button', () => {
    const controls: object[] = []
    const section = { scrollLeft: 81, scrollTop: 115, querySelectorAll: () => controls }
    const scrollTo = mock()
    const helpers = { pageScroller: () => ({ scrollTop: 780, scrollTo }), sectionScroller: () => section }
    const capture = sourceCallback<(button: object) => object>(hook, 'capturePosition', helpers)
    const restore = sourceCallback<(page: object, position: object) => void>(hook, 'restoreUsagePosition', helpers)
    const origin = {
        dataset: { usageSection: 'health' },
        getAttribute: () => 'hour',
        focus: mock(),
        scrollIntoView: mock(),
    }
    controls.push({ ...origin, focus: mock() }, origin)
    const state = capture(origin)
    section.scrollLeft = 0
    section.scrollTop = 0
    restore({ querySelectorAll: () => controls }, state)
    expect(section).toMatchObject({ scrollLeft: 81, scrollTop: 115 })
    expect(scrollTo).toHaveBeenCalledWith({ top: 780, behavior: 'auto' })
    expect(origin.focus).toHaveBeenCalledWith({ preventScroll: true })
})

test('the live window cannot reuse a total whose inclusive bound differs by a nanosecond', () => {
    const to = '2026-11-10T02:00:00.000Z'
    const key = usageSummaryRequestKey({ to })
    expect(usageSummaryRequestKey({ to: '2026-11-10T02:00:00.000000000Z' })).toBe(key)
    expect(usageSummaryRequestKey({ to: '2026-11-10T02:00:00.000000001Z' })).not.toBe(key)
})

test('each time window uses its own coverage and missing prices never masquerade as free requests', async () => {
    const cost = (range: UsageSummary, live: UsageSummary) =>
        render(
            <UnifiedTrendChart
                metric="cost"
                loading={false}
                chartDimension="total"
                summary={range}
                liveSummary={live}
            />
        )
    const allMissing = summary(0, 0, 7, 0)
    const mixed = summary(1, 2, 3, 1.25)
    const zero = summary(2, 0, 0, 0)
    const html = await cost(mixed, allMissing)
    expect(html).toContain(formatUsd(1.25))
    expect(html).toContain('Partially priced: 2 requests (6 tokens)')
    expect(html).toContain('Unpriced: 3 requests (9 tokens)')
    expect(html).toContain('Unpriced: 7 requests (21 tokens)')
    expect(html).toContain('href="/models?unpriced=1"')
    expect(html).not.toContain(formatUsd(0))
    const reversed = await cost(allMissing, zero)
    expect(reversed).toContain(translations.en.usage_stats.request_events_pricing_unpriced)
    expect(reversed.indexOf('Unpriced')).toBeLessThan(reversed.indexOf(formatUsd(0)))
    const incomplete = summary(0, 0, 0, 0)
    incomplete.totals.requests = 2
    const unknown = await cost(incomplete, summary(1, 0, 0, 0.0001))
    expect(unknown).toContain(translations.en.usage_stats.request_events_not_recorded)
    expect(unknown).toContain(`&lt;${formatUsd(0.01)}`)
    expect(unknown).not.toContain(formatUsd(0))
    const paid = await cost(zero, summary(0, 0, 0, 0))
    expect(paid).toContain(formatUsd(0))
    expect(paid).toContain(translations.en.service_health.no_requests)
    expect(paid).not.toContain('/models?unpriced=1')
    const series = (data: UsageSummary) =>
        sourceCallback<() => ReturnType<typeof buildChartDataFromSummary>>(trend, 'chartData', {
            summary: data,
            metric: 'cost',
            chartDimension: 'total',
            selectedGroups: undefined,
            aliases: {},
            timezone: 'UTC',
            granularity: 'hourly',
            t,
            buildChartDataFromSummary,
        })().datasets[0].data
    expect(series(allMissing)).toEqual([null])
    expect(series(zero)).toEqual([0])
    expect(series(mixed)).toEqual([1.25])
})

test('hidden pages suspend metrics, and an active Fast detail only loads filter options and events', () => {
    const state: unknown[] = []
    let index = 0
    const reads: object[] = []
    const read = (params: object, options: { enabled: boolean }) => {
        if (options.enabled) {
            reads.push(params)
        }
        return { summary: null, performance: null, error: '', loading: false }
    }
    const view = sourceCallback<(props: object) => ReactElement>(page, 'UsageView', {
        React,
        useTranslation: () => ({ t }),
        useMediaQuery: () => false,
        useConfigStore: noop,
        useRef: (current: unknown) => ({ current }),
        useLayoutEffect: noop,
        useEffect: noop,
        useState: (initial: unknown) => {
            const slot = index
            ++index
            if (state.length === slot) {
                state.push(typeof initial === 'function' ? initial() : initial)
            }
            return [
                state[slot],
                (next: unknown) => {
                    state[slot] = typeof next === 'function' ? next(state[slot]) : next
                },
            ]
        },
        useMemo: (read: () => unknown) => read(),
        useCallback: (callback: unknown) => callback,
        useAuthFileMap: () => ({ authFileMap: new Map() }),
        useUsageData: () => ({ usage: null }),
        calcHourWindow: sourceCallback(page, 'calcHourWindow', { HOUR_MS }),
        getHeatmapPage: sourceCallback(page, 'getHeatmapPage', { HOUR_MS, HEATMAP_HOURS_PER_PAGE: 1600 }),
        useUsageSummary: read,
        useUsagePerformance: read,
        usageSummaryRequestKey: JSON.stringify,
        HOUR_MS,
        useHeaderRefresh: noop,
        styles: {},
        Tabs: 'tabs',
        FilterBar: 'filters',
        EventsTab: 'events',
        OverviewTab: 'overview',
    })
    const now = spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-19T01:00:00Z'))
    try {
        view({ initial: selection, active: false })
        expect(reads).toHaveLength(0)
        now.mockReturnValue(Date.parse('2026-11-19T04:00:00Z'))
        index = 0
        view({ initial: selection, active: true })
        index = 0
        reads.length = 0
        view({ initial: selection, active: true })
        expect(reads).toContainEqual(
            expect.objectContaining({
                from: '2026-11-19T03:00:00.000Z',
                to: '2026-11-19T04:00:00.000Z',
            })
        )
    } finally {
        now.mockRestore()
    }
    index = 0
    state.length = 0
    reads.length = 0
    const initial = { ...parseUsageLink('?requested_speed=fast&model=example'), dateRange }
    const tree = view({ initial, active: true })
    const events = React.Children.toArray((tree.props as { children: ReactNode }).children).find(
        child => React.isValidElement(child) && child.type === 'events'
    ) as ReactElement
    expect(events.props).toMatchObject({
        enabled: true,
        selectedRequestedSpeeds: ['fast'],
        selectedSpeeds: [],
        selectedModels: ['example'],
    })
    expect(reads).toHaveLength(1)
    const children = (node: ReactElement) => React.Children.toArray((node.props as { children: ReactNode }).children)
    const propsFor = (node: ReactElement, type: string) =>
        (
            children(node).find(child => React.isValidElement(child) && child.type === type) as ReactElement<{
                onChange: (tab: string) => void
                onSelectedStatusChange: (status: string) => void
                onSelectedSpeedsChange: (speeds: string[]) => void
                onClearFilters: () => void
                failuresOnly?: boolean
            }>
        ).props
    const filters = propsFor(tree, 'filters')
    filters.onSelectedStatusChange('success')
    filters.onSelectedSpeedsChange(['unknown', 'standard'])
    propsFor(tree, 'tabs').onChange('overview')
    reads.length = 0
    index = 0
    const overview = view({ initial, active: true })
    expect(propsFor(overview, 'filters')).toMatchObject({
        selectedModels: ['example'],
        selectedStatus: 'success',
        selectedSpeeds: ['unknown', 'standard'],
        selectedRequestedSpeeds: ['fast'],
    })
    const scoped = reads.filter(row => 'model' in row)
    expect(scoped.length).toBeGreaterThanOrEqual(4)
    for (const query of scoped) {
        expect(query).toMatchObject({
            model: 'example',
            status: 'success',
            speed: ['unknown', 'standard'],
            requested_speed: ['fast'],
        })
    }
    expect(reads.filter(row => !('model' in row))).toHaveLength(1)
    propsFor(overview, 'filters').onSelectedStatusChange('failure')
    reads.length = 0
    index = 0
    const failures = view({ initial, active: true })
    expect(propsFor(failures, 'overview').failuresOnly).toBe(true)
    expect(reads.some(query => !('groups' in query))).toBe(false)
    propsFor(failures, 'filters').onClearFilters()
    propsFor(failures, 'tabs').onChange('events')
    index = 0
    const cleared = view({ initial, active: true })
    expect(propsFor(cleared, 'events')).toMatchObject({
        selectedStatus: '',
        selectedSpeeds: [],
        selectedRequestedSpeeds: [],
        selectedModels: [],
    })
})

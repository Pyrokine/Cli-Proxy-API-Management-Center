import { usageFilters } from './fixtures/usageFilters'
import { Button } from '@/components/ui/Button'
import {
    usageSummaryRequestKey,
    type useUsageReload,
    type useUsageSummary,
} from '@/components/usage/hooks/useUsageSummary'
import { REQUEST_SPEEDS, type UsageEvent, type UsageSummary } from '@/services/api/usage'
import { formatDateTime, formatNumber } from '@/utils/format'
import {
    extractLatencyMs,
    formatDurationMs,
    getSummaryTrendValue,
    isNoThinkingUsage,
    normalizeUsageThinking,
    resolveUsageTokenMetrics,
} from '@/utils/usage'
import { expect, mock, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import React, { type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { compile } from 'sass'
import ts from 'typescript'
import { contrast, minimumTextContrast } from './fixtures/contrast'
import { sourceCallback, sourceExpression, sourceInitializer } from './sourceCallbacks'

const noop = () => {}
const file = 'components/usage/RequestEventsDetailsCard.tsx'
const usagePage = 'pages/UsagePage.tsx'
type AllRangeResolution = { key: string; from?: string; error?: string } | null

function overviewRefresh(setDateRange: (update: (value: unknown) => unknown) => void = noop) {
    let token = 0
    const refresh = sourceCallback<() => void>(usagePage, 'handleRefresh', {
        activeTab: 'overview',
        setDateRange,
        setLiveWindowAnchorMs: noop,
        setSummaryRefreshToken: (update: (value: number) => number) => {
            token = update(token)
        },
    })
    return { refresh, token: () => token }
}

function retryAction(view: ReactElement<{ children: React.ReactNode }>, message: string) {
    const html = renderToStaticMarkup(view)
    expect(html).toContain('role="alert"')
    expect(html).toContain(message)
    expect(html).toContain('common.retry')
    const button = React.Children.toArray(view.props.children).find(
        (child): child is ReactElement<{ onClick: () => void }> =>
            React.isValidElement(child) && child.type === 'button'
    )
    if (!button) {
        throw new Error('Missing retry button')
    }
    return button.props.onClick
}

function allRangeEffect(scope: Record<string, unknown>) {
    return sourceCallback<() => (() => void) | undefined>(
        usagePage,
        'useEffect',
        {
            isAllPreset: true,
            usageStatsTabActive: true,
            t: (key: string) => key,
            ALL_PRESET_PLACEHOLDER_FROM: sourceInitializer<string>(usagePage, 'ALL_PRESET_PLACEHOLDER_FROM', {}),
            ...scope,
        },
        'void usageApi'
    )()
}

function resolvedAll(allSummaryResolution: AllRangeResolution, allSummaryResolutionKey: string) {
    return sourceInitializer<AllRangeResolution>(usagePage, 'resolvedAll', {
        isAllPreset: true,
        allSummaryResolution,
        allSummaryResolutionKey,
    })
}

test('all-range summary failures expose an error, release loading and recover on an explicit retry', async () => {
    let resolution: AllRangeResolution = null
    const getEvents = mock(async () => ({
        events: [{ timestamp: '2026-10-22T10:00:00Z' }],
        total: 1,
    })).mockRejectedValueOnce(new Error('Synthetic earliest-event failure'))
    const { refresh, token } = overviewRefresh()
    const effectiveDateTo = '2026-10-23T20:00:00.000Z'
    const filters = {
        effectiveDateTo,
        requestFilters: usageFilters(),
    }
    const key = () =>
        sourceInitializer<string>(usagePage, 'allSummaryResolutionKey', { ...filters, summaryRefreshToken: token() })
    const scope = {
        ...filters,
        setAllSummaryResolution: (result: AllRangeResolution) => {
            resolution = result
        },
        usageApi: { getEvents },
    }
    const cleanup = allRangeEffect({ ...scope, allSummaryResolutionKey: key() })
    await setImmediate()
    const result = resolvedAll(resolution, key())
    expect(result).toEqual({ key: key(), error: 'Synthetic earliest-event failure' })
    expect(
        sourceInitializer<boolean>(usagePage, 'rangeResolutionLoading', {
            isAllPreset: true,
            resolvedAll: result,
        })
    ).toBe(false)
    expect(
        sourceInitializer<boolean>(usagePage, 'effectiveRangeReady', {
            isAllPreset: true,
            resolvedAll: result,
        })
    ).toBe(false)
    const rangeError = sourceInitializer<string>(usagePage, 'rangeResolutionError', { resolvedAll: result })
    const errorView = sourceExpression<ReactElement<{ children: React.ReactNode }>>(
        'pages/UsagePage.tsx',
        (node, tree) =>
            ts.isBinaryExpression(node) &&
            node.left.getText(tree) === 'rangeResolutionError' &&
            ts.isJsxElement(ts.isParenthesizedExpression(node.right) ? node.right.expression : node.right),
        {
            React,
            styles: {},
            rangeResolutionError: rangeError,
            previousCharts: null,
            t: (key: string) => key,
            handleRefresh: refresh,
        }
    )
    const retry = retryAction(errorView, 'Synthetic earliest-event failure')
    cleanup?.()
    retry()
    expect(token()).toBe(1)
    expect(resolvedAll(resolution, key())).toBeNull()
    const recovered = allRangeEffect({ ...scope, allSummaryResolutionKey: key() })
    await setImmediate()
    expect(resolvedAll(resolution, key())).toEqual({ key: key(), from: '2026-10-22T10:00:00Z' })
    expect(getEvents).toHaveBeenCalledTimes(2)
    recovered?.()
})

test('a failed new live filter hides previous and late totals until retry recovers', async () => {
    const mainSummary = { totals: { requests: 100 }, time_series: [] }
    const previousSummary = { totals: { requests: 20 } } as UsageSummary
    const recoveredSummary = { totals: { requests: 0 } } as UsageSummary
    const hookFile = 'components/usage/hooks/useUsageSummary.ts'
    type Result = { key: string; summary: UsageSummary | null; loading: boolean; error: string } | null
    let result: Result = null
    let model = 'previous-model'
    const { refresh, token } = overviewRefresh()
    const getSummary = mock(async () => previousSummary)
    const inflightRef = { current: null }
    const readHook = (options?: Parameters<typeof useUsageSummary>[1], useReload: typeof useUsageReload = noop) =>
        sourceCallback<typeof useUsageSummary>(hookFile, 'useUsageSummary', {
            usageSummaryRequestKey,
            useState: () => [
                result,
                (update: Result | ((value: Result) => Result)) => {
                    result = typeof update === 'function' ? update(result) : update
                },
            ],
            useRef: () => inflightRef,
            useCallback: <T>(callback: T) => callback,
            useUsageReload: useReload,
            usageApi: { getSummary },
        })(
            { from: '2026-10-23T10:08Z', to: '2026-10-23T11:08Z', granularity: 'hourly', model },
            options ?? { refreshToken: token() }
        )
    const loadLive = async (refreshToken: number) => {
        const options = sourceExpression<{ enabled: boolean; refreshToken: number }>(
            usagePage,
            (node, tree) =>
                ts.isCallExpression(node) &&
                node.expression.getText(tree) === 'useUsageSummary' &&
                node.arguments[0]?.getText(tree) === 'liveSummaryParams',
            {
                overviewActive: true,
                effectiveRangeReady: true,
                reuseSummaryForLive: false,
                summaryRefreshToken: refreshToken,
                liveSummaryParams: {},
                useUsageSummary: (_params: unknown, options: unknown) => options,
            }
        )
        expect(options).toEqual({ enabled: true, refreshToken })
        let pending: Promise<unknown> | undefined
        const schedule = sourceCallback<typeof useUsageReload>(hookFile, 'useUsageReload', {
            useEffect: (effect: () => void, dependencies: unknown[]) => {
                expect(dependencies).toContain(refreshToken)
                effect()
            },
        })
        readHook(options, (enabled, token, reload, ref) => {
            expect(ref).toBe(inflightRef)
            schedule(
                enabled,
                token,
                () => {
                    pending = reload()
                    return pending
                },
                ref
            )
        })
        await Promise.resolve()
        expect(pending).toBeDefined()
        await pending
    }
    await loadLive(0)
    expect(readHook().summary).toBe(previousSummary)
    const pending = Promise.withResolvers<UsageSummary>()
    getSummary.mockReturnValueOnce(pending.promise)
    const late = readHook().reload()
    model = 'current-model'
    expect(readHook()).toMatchObject({ summary: null, loading: true, error: '' })
    getSummary.mockRejectedValueOnce(new Error('Synthetic live-summary failure'))
    await loadLive(0)
    pending.resolve(previousSummary)
    expect(await late).toBeNull()
    const liveSummaryError = 'Synthetic live-summary failure'
    expect(readHook()).toMatchObject({ summary: null, loading: false, error: liveSummaryError })
    const view = sourceExpression<ReactElement<{ children: React.ReactNode }>>(
        'pages/UsagePage.tsx',
        (node, tree) =>
            ts.isBinaryExpression(node) &&
            node.left.getText(tree).includes('liveSummaryError') &&
            ts.isJsxElement(ts.isParenthesizedExpression(node.right) ? node.right.expression : node.right),
        {
            React,
            styles: {},
            liveSummaryError,
            summaryError: '',
            previousCharts: null,
            reuseSummaryForLive: false,
            t: (key: string) => key,
            handleRefresh: refresh,
        }
    )
    const retry = retryAction(view, liveSummaryError)
    const values = () =>
        sourceCallback<() => { total: string; live: string }>(
            'components/usage/UnifiedTrendChart.tsx',
            'summaryValues',
            {
                summary: mainSummary,
                liveSummary: readHook().summary,
                metric: 'requests',
                getSummaryTrendValue,
                formatCompactNumber: String,
            }
        )()
    expect(values()).toEqual({ total: '100', live: '--' })
    getSummary.mockResolvedValueOnce(recoveredSummary)
    retry()
    expect(token()).toBe(1)
    await loadLive(token())
    expect(getSummary).toHaveBeenCalledTimes(4)
    expect(readHook()).toMatchObject({ summary: recoveredSummary, error: '', loading: false })
    expect(values()).toEqual({ total: '100', live: '0' })
})

test('all-range retry schedules summary reload before deferred React state updaters execute', () => {
    const deferred: Array<(value: unknown) => unknown> = []
    const { refresh, token } = overviewRefresh(update => deferred.push(update))
    refresh()
    expect(token()).toBe(1)
    expect(deferred).toHaveLength(1)
})

test('all-range selection and sequential filter clearing replace the resolved earliest event', async () => {
    const to = '2026-10-23T09:00:00.000Z'
    let range = { from: '2026-10-22T09:00:00.000Z', to, preset: '24h' }
    const select = sourceCallback<(from: string, to: string, preset: string) => void>(
        usagePage,
        'handleDateRangeChange',
        {
            setDateRange: (value: typeof range) => {
                range = value
            },
            setHeatmapPageOffset: noop,
            setLiveWindowAnchorMs: noop,
        }
    )
    select('', to, 'all')
    expect(range).toEqual({ from: '', to, preset: 'all' })
    let resolution: AllRangeResolution = { key: 'previous-window', from: '2026-10-22T09:00:00Z' }
    for (const [selectedModels, selectedApiKeys, selectedCredentials, timestamp] of [
        [['model'], ['client-key'], ['credential'], '2026-10-20T00:00:00.123456789Z'],
        [[], ['client-key'], ['credential'], '2026-10-18T00:00:00Z'],
        [[], [], ['credential'], '2026-10-15T00:00:00Z'],
        [[], [], [], '2019-10-01T00:00:00Z'],
    ] as const) {
        const selection = {
            requestFilters: usageFilters({ selectedModels, selectedApiKeys, selectedCredentials }),
            effectiveDateTo: range.to,
        }
        const key = sourceInitializer<string>(usagePage, 'allSummaryResolutionKey', {
            ...selection,
            summaryRefreshToken: 0,
        })
        expect(resolvedAll(resolution, key)).toBeNull()
        let query: Record<string, unknown> | undefined
        const cleanup = allRangeEffect({
            ...selection,
            allSummaryResolutionKey: key,
            setAllSummaryResolution: (result: AllRangeResolution) => {
                resolution = result
            },
            usageApi: {
                getEvents: async (params: Record<string, unknown>) => {
                    query = params
                    return { events: [{ timestamp }], total: 1 }
                },
            },
        })
        await Promise.resolve()
        expect(query).toMatchObject({
            from: '1677-09-21T00:12:43.145224192Z',
            to,
            order: 'asc',
            sort: 'timestamp',
            page: 1,
            page_size: 1,
            api_key_identity: 'canonical',
            view: 'compact',
        })
        expect(query?.model).toBe(selectedModels.length ? selectedModels.join(',') : undefined)
        expect(query?.api_key).toEqual(selectedApiKeys.length ? selectedApiKeys : undefined)
        expect(query?.source).toBe(selectedCredentials.length ? selectedCredentials.join(',') : undefined)
        const result = resolvedAll(resolution, key)
        expect(result).toEqual({ key, from: timestamp })
        expect(
            sourceInitializer<string>(usagePage, 'effectiveDateFrom', {
                isAllPreset: true,
                resolvedAll: result,
            })
        ).toBe(timestamp)
        cleanup?.()
    }
})

test('event rows and expanded pricing details retain amounts and cost explanations', () => {
    const numberFromValue = sourceCallback(file, 'numberFromValue', {})
    const scope: Record<string, unknown> = {
        formatDateTime,
        formatNumber,
        // noinspection JSUnusedGlobalSymbols
        extractLatencyMs: extractLatencyMs,
        formatDurationMs,
        // noinspection JSUnusedGlobalSymbols
        isNoThinkingUsage: isNoThinkingUsage,
        normalizeUsageThinking,
        // noinspection JSUnusedGlobalSymbols
        resolveUsageTokenMetrics: resolveUsageTokenMetrics,
        resolveSourceDisplay: () => ({ displayName: 'Fixture credential', type: 'codex' }),
        displayApiKey: () => 'masked',
        channelLabel: (value: string) => value,
        normalizeRequestLogState: () => 'not_recorded',
        resolveModelAliasRelations: () => [],
        numberFromValue,
        nonNegativeNumber: sourceCallback(file, 'nonNegativeNumber', { numberFromValue }),
        formatEventCost: sourceCallback(file, 'formatEventCost', {}),
        formatPricingReason: sourceCallback(file, 'formatPricingReason', {}),
        formatPercent: () => '-',
        formatThroughput: () => '-',
        formatTokenValue: String,
        formatRequestThinkingLabel: () => '-',
        sanitizeUpstreamUrl: sourceCallback(file, 'sanitizeUpstreamUrl', {}),
        observedRequestSpeed: sourceCallback(file, 'observedRequestSpeed', {
            normalizeSpeedValue: sourceCallback(file, 'normalizeSpeedValue', {}),
            requestSpeedFromValue: sourceCallback(file, 'requestSpeedFromValue', { REQUEST_SPEEDS }),
        }),
    }
    scope.readRequestEventFields = sourceCallback(file, 'readRequestEventFields', scope)
    const convert = sourceCallback<
        (
            event: UsageEvent,
            index: number,
            sources: object,
            files: Map<string, unknown>,
            lang: string,
            noKey: string,
            missing: string,
            aliases: Map<string, unknown>,
            t: (key: string) => string
        ) => {
            costLabel: string
            costReason: string
            pricingReceiptTitle: string
        }
    >(file, 'eventToRow', scope)
    const t = (key: string) => (key.endsWith('unpriced') ? 'Unpriced' : key)
    for (const status of ['unpriced', 'partial'] as const) {
        const row = convert(
            {
                timestamp: '2026-10-23T10:00:00Z',
                model: 'fixture',
                source: '',
                auth_index: '',
                api_key: 'synthetic',
                tokens: {
                    input_tokens: 0,
                    output_tokens: 0,
                    cached_tokens: 0,
                    reasoning_tokens: 0,
                    total_tokens: 0,
                },
                failed: false,
                cost: 0,
                cost_status: status,
                cost_reason: 'Price not configured',
            },
            0,
            {},
            new Map(),
            'en',
            '',
            '-',
            new Map(),
            t
        )
        expect(row.costReason).toBe('Price not configured')
        const expectedCost = status === 'unpriced' ? 'Unpriced' : '$0.00'
        expect(row.costLabel).toBe(expectedCost)
        const cell = sourceExpression<ReactElement>(
            file,
            (node, tree) =>
                ts.isJsxElement(node) &&
                node.openingElement.tagName.getText(tree) === 'span' &&
                node.getText(tree).includes('{row.costLabel}'),
            { React, styles: {}, row }
        )
        expect(renderToStaticMarkup(cell)).toContain(expectedCost)
        const details = sourceExpression<ReactElement>(
            file,
            (node, tree) =>
                ts.isJsxElement(node) &&
                node.openingElement.tagName.getText(tree) === 'section' &&
                node.openingElement.getText(tree).includes('styles.requestPricingSection'),
            { React, styles: { requestEventsCostReason: 'cost-reason' }, row, t }
        )
        const html = renderToStaticMarkup(details)
        expect(html).toContain('<p class="cost-reason">Price not configured</p>')
        expect(html).toContain(expectedCost)
    }
})

const css = (file: string) =>
    compile(new URL(`../src/${file}`, import.meta.url).pathname, { logger: { warn: noop, debug: noop } }).css
const body = (content: string, selector: RegExp): string => content.match(selector)?.[1] ?? ''

test('compiled white-theme quota warning and error states have distinct readable colors', () => {
    const theme = css('styles/themes.scss')
    const white = body(theme, /\[data-theme=['"]?white['"]?]\s*\{(?<body>[^}]+)}/)
    const warning = white.match(/--warning-color:\s*(?<color>#[0-9a-f]{6})/i)?.[1]
    const error = theme.match(/--error-color:\s*(?<color>#[0-9a-f]{6})/i)?.[1]
    expect(warning).toBeDefined()
    expect(error).toBeDefined()
    expect(warning).not.toBe(error)
    expect(contrast(warning!, '#ffffff')).toBeGreaterThan(minimumTextContrast)
    const card = css('components/credentials/CredentialCard.module.scss')
    expect(body(card, /\.barMedium\s*\{(?<body>[^}]+)}/)).toContain('var(--warning-color)')
    expect(body(card, /\.barLow\s*\{(?<body>[^}]+)}/)).toContain('var(--error-color)')
})

test('compiled payload inputs, Select triggers and policy delete controls share the medium height', () => {
    const shared = css('styles/components.scss')
    const select = css('components/ui/Select.module.scss')
    const visual = css('components/config/VisualConfigEditor.module.scss')
    const inputHeight = body(shared, /\.input,\s*textarea\s*\{(?<body>[^}]+)}/).match(
        /(?:^|\s)(?:min-)?height:\s*(?<value>[^;]+);/
    )?.[1]
    const selectHeight = body(select, /\.trigger\s*\{(?<body>[^}]+)}/).match(/(?:^|\s)height:\s*(?<value>[^;]+);/)?.[1]
    expect(inputHeight).toBeDefined()
    expect(inputHeight).toBe(selectHeight)
    expect(body(visual, /\.visualEditor :global\(\.input\)\s*\{(?<body>[^}]+)}/)).not.toContain('min-height: 48px')
    const button = sourceExpression<ReactElement<{ size: string }>>(
        'components/config/VisualConfigEditorBlocks.tsx',
        (node, tree) => {
            if (!ts.isJsxElement(node) || node.openingElement.tagName.getText(tree) !== 'Button') {
                return false
            }
            const text = node.getText(tree)
            return text.includes('setLimitDrafts') && text.includes('limit.id')
        },
        {
            React,
            Button,
            limit: { id: 'fixture' },
            disabled: false,
            setLimitDrafts: noop,
            visualT: (key: string) => key,
        }
    )
    expect(button.props.size).toBe('md')
})

test('system capacity limits share the second equal-width desktop column beside their retention fields', () => {
    const path = new URL('../src/components/config/VisualConfigEditor.tsx', import.meta.url)
    const source = readFileSync(path, 'utf8')
    const tree = ts.createSourceFile(path.pathname, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const grids: ts.JsxElement[] = []
    const visit = (node: ts.Node) => {
        if (ts.isJsxElement(node) && node.openingElement.getText(tree).includes('styles.systemFieldGrid')) {
            grids.push(node)
        }
        ts.forEachChild(node, visit)
    }
    visit(tree)
    expect(grids).toHaveLength(1)
    const fields = grids[0].children.filter(node => ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node))
    const index = (field: string) => fields.findIndex(node => node.getText(tree).includes(`values.${field}`))
    expect(index('logsMaxTotalSizeMb')).toBe(1)
    expect(index('usageRetentionMaxDbSizeMb')).toBe(4)
    expect(index('usageRetentionDays')).toBe(3)
    expect(index('imageArtifactCacheMaxTotalSizeMb')).toBe(2)
    expect(index('imageArtifactCacheRetentionDays')).toBe(5)
    expect(
        body(css('components/config/VisualConfigEditor.module.scss'), /\.systemFieldGrid\s*\{(?<body>[^}]+)}/)
    ).toContain('grid-template-columns: repeat(3, minmax(0, 1fr))')
})

test('compiled Events card, loading shell and table consume the remaining flex height', () => {
    const page = css('pages/UsagePage.module.scss')
    const events = css('components/usage/RequestEventsDetailsCard.module.scss')
    expect(body(page, /\.container\s*\{(?<body>[^}]+)}/)).toContain('flex: 1')
    expect(body(events, /\.eventsCard\s*\{(?<body>[^}]+)}/)).toContain('flex: 1')
    expect(body(events, /\.cardLoadingShell\s*\{(?<body>[^}]+)}/)).toContain('flex: 1')
    expect(body(events, /\.eventsSheet\s*\{(?<body>[^}]+)}/)).toContain('flex: 1')
})

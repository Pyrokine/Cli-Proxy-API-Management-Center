import { SpeedObservations } from '@/components/usage/SpeedObservations'
import '@/i18n'
import { expect, test } from 'bun:test'
import React, { type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { sourceCallback } from './sourceCallbacks'

const file = 'components/usage/SpeedObservations.tsx'
const model = 'vendor/a+b'
const report = {
    available: true,
    model,
    from: '2026-12-25T05:00:00Z',
    to: '2026-12-26T05:00:00Z',
    groups: [
        {
            provider: 'codex',
            speed: 'fast',
            sent: 63,
            confirmed: 0,
            different: 63,
            missing: 0,
            unrecognized: 0,
            reference: 63,
            min_multiplier: 2,
            max_multiplier: 2,
        },
    ],
}

test('model rows stay idle; closing the report or changing servers discards outstanding samples', async () => {
    expect(renderToStaticMarkup(<SpeedObservations model={model} />)).not.toContain('<table')
    let generation = 1
    const received: unknown[] = []
    let response: unknown = report
    let signal: AbortSignal | undefined
    const load = sourceCallback<() => () => void>(file, 'useEffect', {
        apiClient: {
            getAuthGeneration: () => generation,
            get: (url: string, query: { params: unknown; signal: AbortSignal }) => {
                expect(url).toBe('/usage/speed-observations')
                expect(query.params).toEqual({ model })
                signal = query.signal
                return Promise.resolve(response)
            },
        },
        model,
        setReport: (value: unknown) => received.push(value),
    })
    load()()
    expect(signal?.aborted).toBe(true)
    const close = load()
    generation++
    await Promise.resolve()
    close()
    expect(received).toEqual([])
    for (response of [report, { ...report, model: 'another' }, { ...report, to: '' }, { available: false }]) {
        const cancel = load()
        await Promise.resolve()
        cancel()
    }
    expect(received).toEqual([report, null, null, { available: false }])
})

test('fast conflicts keep the reference rate separate from confirmation and link the exact interval', () => {
    let href = ''
    const queries: object[] = []
    const TierRow = sourceCallback<(props: object) => ReactElement>(file, 'TierRow', {
        React,
        useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
        useMemo: (fn: () => unknown) => fn(),
        useUsagePerformance: (params: object) => {
            queries.push(params)
            return {
                performance: {
                    available: true,
                    summary: {
                        throughput: { count: 7, mean: 32.67 },
                        ttft: { count: 0, mean: null },
                        duration: { count: 8, mean: 623 },
                    },
                },
            }
        },
        styles: {},
    })
    const render = (value: unknown, compare = false) => {
        const component = sourceCallback<(props: { model: string }) => ReactElement>(file, 'SpeedReport', {
            React,
            useState: (initial: unknown) => [initial === false ? compare : (initial ?? value), () => {}],
            TierRow,
            useEffect: () => {},
            useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
            formatDateTime: (date: string) => date,
            styles: {},
            Modal: React.Fragment,
            Button: ({ children }: React.PropsWithChildren) => <button>{children}</button>,
            Link: ({ to }: { to: string }) => {
                href = to
                return null
            },
        })
        return renderToStaticMarkup(component({ model }))
    }
    expect(render(null)).toContain('common.retry')
    expect(render({ available: false })).toContain('speed_tools.unavailable')
    expect(render({ ...report, groups: [] })).toContain('speed_tools.empty')
    const html = render(report)
    expect(html).toContain('codex · Fast')
    expect(html).toContain('<td>63</td><td>0</td><td>63</td>')
    expect(html).toContain('×2')
    expect(queries).toHaveLength(0)
    const comparison = render(report, true)
    expect(comparison).toContain('32.7 (7)')
    expect(comparison).toContain('— (0)')
    expect(comparison).toContain('623 (8)')
    expect(queries).toEqual(
        ['fast', 'standard'].map(tier => ({
            model,
            from: report.from,
            to: '2026-12-26T04:59:59.999999999Z',
            status: 'success',
            requested_speed: [tier],
        }))
    )
    const link = new URL(href, 'https://panel.invalid')
    expect(link.pathname).toBe('/usage')
    expect(Object.fromEntries(link.searchParams)).toEqual({
        model,
        from: report.from,
        to: '2026-12-26T04:59:59.999999999Z',
        status: 'success',
    })
})

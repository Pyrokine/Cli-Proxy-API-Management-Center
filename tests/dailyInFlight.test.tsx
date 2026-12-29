import type { InFlightSnapshot, updateApi } from '@/services/api/update'
import { formatDurationMs } from '@/utils/usage'
import { expect, mock, test } from 'bun:test'
import { setImmediate } from 'node:timers/promises'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { sourceCallback, sourceInitializer } from './sourceCallbacks'

const service = 'services/api/update.ts'
const file = 'components/system/VersionHistoryModalInFlight.tsx'
const readInFlightSnapshot = sourceCallback<(raw: unknown, now: number) => InFlightSnapshot | null>(
    service,
    'readInFlightSnapshot',
    {}
)
const now = Date.parse('2026-06-01T12:00:00Z')
const raw = {
    observable: true,
    in_flight: 3,
    oldest_started_at: '2026-06-01T11:58:35Z',
    by_provider: { codex: 2, '': 1 },
}

test('reads the in-flight status with a bounded, cancellable GET and uses the response clock', async () => {
    const getRaw = mock(async () => ({ data: raw, headers: { date: new Date(now).toUTCString() } }))
    const api = sourceInitializer<typeof updateApi>(service, 'updateApi', {
        apiClient: { getRaw },
        readInFlightSnapshot,
    })
    const { signal } = new AbortController()
    const snapshot = await api.inFlight(signal)
    expect(getRaw).toHaveBeenCalledWith('/observability/requests/in-flight', { signal, timeout: 5000 })
    expect(snapshot).toEqual({
        count: 3,
        providers: [
            ['codex', 2],
            ['', 1],
        ],
        longestMs: 85_000,
    })
    expect(readInFlightSnapshot({ ...raw, oldest_started_at: 'invalid' }, now)?.longestMs).toBeNull()
    expect(readInFlightSnapshot({ ...raw, oldest_started_at: '2026-06-01T12:30:00Z' }, now)?.longestMs).toBeNull()
})

test('a real zero is distinct from Home, unsupported, invalid or inconsistent counts', () => {
    const empty = { in_flight: 0, by_provider: {} }
    expect(readInFlightSnapshot({ ...empty, observable: true }, now)).toEqual({
        count: 0,
        providers: [],
        longestMs: null,
    })
    for (const data of [
        null,
        empty,
        { ...empty, observable: false },
        { ...raw, observable: 'false' },
        { ...raw, in_flight: 2 },
        { ...raw, in_flight: -1 },
        { ...raw, by_provider: { codex: '3' } },
        { ...raw, by_provider: null },
        { ...raw, by_provider: [] },
    ]) {
        expect(readInFlightSnapshot(data, now)).toBeNull()
    }
})

function observe(inFlight: (signal: AbortSignal) => Promise<InFlightSnapshot | null>) {
    let generation = 1
    let timer: (() => Promise<void>) | undefined
    const setObservation = mock()
    const cleanup = sourceCallback<() => () => void>(file, 'useEffect', {
        apiClient: { getAuthGeneration: () => generation },
        authGeneration: 1,
        updateApi: { inFlight },
        setObservation,
        setTimeout: (fn: () => Promise<void>) => {
            timer = fn
            return 1
        },
        clearTimeout: () => {
            timer = undefined
        },
    })()
    return {
        cleanup,
        setObservation,
        next: () => timer?.(),
        change: () => {
            ++generation
        },
    }
}

test('a timeout replaces stale counts and a later observation recovers without overlapping requests', async () => {
    const snapshot = readInFlightSnapshot(raw, now)
    const pending = Promise.withResolvers<InFlightSnapshot | null>()
    const load = mock(async () => snapshot).mockImplementationOnce(() => pending.promise)
    const view = observe(load)
    expect(view.next()).toBeUndefined()
    pending.reject({ code: 'ECONNABORTED' })
    await setImmediate()
    expect(view.setObservation).toHaveBeenLastCalledWith('timeout')
    await view.next()
    expect(view.setObservation).toHaveBeenLastCalledWith(snapshot)
    view.change()
    await view.next()
    expect(load).toHaveBeenCalledTimes(2)
    view.cleanup()
    expect(view.next()).toBeUndefined()
})

test('close aborts pending reads; unsupported and unauthorized servers do not get another request', async () => {
    const pending = Promise.withResolvers<InFlightSnapshot | null>()
    const load = mock((_signal: AbortSignal) => pending.promise)
    const view = observe(load)
    view.cleanup()
    expect(load.mock.calls[0][0].aborted).toBe(true)
    pending.resolve(readInFlightSnapshot(raw, now))
    await setImmediate()
    expect(view.setObservation).not.toHaveBeenCalled()
    for (const status of [401, 403, 404, null]) {
        const unknown = observe(() => (status ? Promise.reject({ status }) : Promise.resolve(null)))
        await setImmediate()
        expect(unknown.setObservation).toHaveBeenCalledWith('unknown')
        expect(unknown.next()).toBeUndefined()
        unknown.cleanup()
    }
})

test('renders the longest request and provider counts without presenting unknown activity as zero', () => {
    const render = (observation: unknown) => {
        const component = sourceCallback<(props: { authGeneration: number }) => React.ReactElement>(
            file,
            'VersionHistoryModalInFlight',
            {
                React,
                styles: {},
                useEffect: () => {},
                useState: () => [observation, mock()],
                formatDurationMs,
                useTranslation: () => ({
                    t: (key: string, values?: { duration?: string }) => values?.duration ?? key,
                    i18n: { language: 'en' },
                }),
            }
        )
        return renderToStaticMarkup(component({ authGeneration: 1 }))
    }
    const markup = render(readInFlightSnapshot(raw, now))
    expect(markup).toContain('1m 25s')
    expect(markup).toContain('codex: 2')
    expect(markup).toContain('daily_tools.awaiting_route: 1')
    for (const state of ['loading', 'timeout', 'failed', 'unknown']) {
        expect(render(state)).toContain(`daily_tools.in_flight_${state}`)
        expect(render(state)).not.toContain('>0<')
    }
})

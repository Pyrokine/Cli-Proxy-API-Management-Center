import { RequestDiagnosisDetails } from '@/components/usage/RequestEventsDetailsCardDiagnosis'
import { type Diagnosis, diagnosisSummary, generationSpeed } from '@/components/usage/RequestEventsDetailsCardMetrics'
import { translations } from '@/i18n/locales'
import { parseRouteDecisionTrace } from '@/pages/hooks/routeDecisionTrace'
import { expect, test } from 'bun:test'
import { createInstance } from 'i18next'
import { renderToStaticMarkup } from 'react-dom/server'
import { sourceCallback } from './sourceCallbacks'

const local = createInstance()
await local.init({ lng: 'en', fallbackLng: false, resources: { en: { translation: translations.en } } })
const translate = local.t.bind(local)

const decision = (attempt: number, channel: string) => ({
    action: 'route.decision',
    attempt,
    decision: {
        strategy: 'round_robin',
        candidates: [{ provider: channel, auth_index: '0123456789abcdef', selected: true }],
        selected: { provider: channel, auth_index: '0123456789abcdef' },
    },
})

const trace = (...events: object[]) => ['=== ROUTE TRACE ===', ...events.map(event => JSON.stringify(event))].join('\n')

test('decisions remain in trace order across retries and truncated terminal evidence', () => {
    const content = trace(
        decision(1, 'alpha'),
        { action: 'attempt.failed', attempt: 1, http_status: 429, retry_after_ms: 2500, reason: 'private' },
        { action: 'result.recorded', attempt: 1, http_status: 429 },
        { action: 'cooldown.wait', attempt: 1, retry_after_ms: 900 },
        decision(2, 'beta'),
        { action: 'attempt.completed', attempt: 2, http_status: 200 },
        { truncated_events: 3 }
    )
    const parsed = parseRouteDecisionTrace(content, true)
    expect(parsed.decision?.selected?.provider).toBe('beta')
    expect(parsed.steps.map(step => step.provider)).toEqual(['alpha', '', '', 'beta', ''])
    expect(parsed.steps[0].decision?.candidates[0].provider).toBe('alpha')
    expect(parsed.steps[1]).toMatchObject({ status: 429, wait: 2500, attempt: 1 })
    expect(parsed.steps[2].wait).toBe(900)
    expect(parsed.steps[4].status).toBeNull()
    expect(parsed.omittedEvents).toBe(3)
    expect(JSON.stringify(parsed)).not.toContain('private')
    const malformed = parseRouteDecisionTrace(`${content}\n{"action":"route.decision","decision":{}}`, false)
    expect(malformed.status).toBe('invalid')
    expect(malformed.decision).toBeNull()
    expect(malformed.steps).toHaveLength(5)
})

test('selection rejection is not a completed upstream attempt and invalid status values stay unknown', () => {
    const parsed = parseRouteDecisionTrace(
        trace({
            action: 'route.selection_failed',
            attempt: 1,
            dispatch_phase: 'not_sent',
            http_status: 777,
            retry_after_ms: -10,
        }),
        false
    )
    expect(parsed.steps).toHaveLength(1)
    expect(parsed.steps[0]).toMatchObject({ notSent: true, status: null, wait: null })
    const label = diagnosisSummary(
        { not_dispatched: true, category: 'cooldown', retry_after_ms: 0, stage: 'routing' },
        true,
        'en',
        translate
    )
    expect(label).toContain('Not sent upstream')
    expect(label).toContain('Waiting for cooldown')
    expect(label).not.toContain('Attempts:')
    expect(diagnosisSummary({ status_code: 900, category: 'private' }, true, 'en', translate)).toBe('Cause unknown')
})

test('long requests keep exact ID matching and chronological attempt order outside the log window', async () => {
    const file = 'pages/hooks/useTraceResolver.ts'
    const calls: { request_id: string; from: string; view: string }[] = []
    const id = '0123456789abcdef'
    const timestamp = Date.parse('2026-12-27T02:00:00Z')
    const first = { request_id: id, __timestampMs: timestamp - 300_000 }
    const last = { request_id: id, __timestampMs: timestamp - 200_000 }
    const lookup = sourceCallback<
        (timestamp: number, id: string, current: () => boolean) => Promise<{ events: (typeof first)[] }>
    >(file, 'lookupTraceEvents', {
        TRACE_LOOKUP_WINDOW_MS: 120_000,
        TRACE_MAX_CANDIDATES: 5,
        usageApi: {
            getEvents: async (query: (typeof calls)[number]) => {
                calls.push(query)
                return { request_id_filter: id, events: calls.length === 1 ? [] : [last, first] }
            },
        },
    })
    const result = await lookup(timestamp, id, () => true)
    expect(calls).toHaveLength(2)
    expect(calls.every(query => query.request_id === id && query.view === 'compact')).toBe(true)
    expect(Date.parse(calls[1].from)).toBeLessThan(first.__timestampMs)
    const candidates = sourceCallback<() => { detail: typeof first }[]>(file, 'traceCandidates', {
        TRACE_MAX_CANDIDATES: 5,
        traceLogLine: { requestId: id },
        extractModelFromMessage: () => undefined,
        traceUsageDetails: result.events,
    })()
    expect(candidates.map(candidate => candidate.detail)).toEqual([first, last])
})

test('attempt history keeps HTTP and WebSocket separate and excludes unsafe URL parts', () => {
    const diagnosis: Diagnosis = {
        attempts: [
            {
                provider: 'alpha',
                transport: 'websocket',
                outcome: 'failed',
                category: 'rate_limited',
                status_code: 429,
                retry_after_ms: 2500,
                retry_at: '2026-12-27T02:00:00Z',
                upstream_url: 'wss://user:private@alpha.example/messages?key=private',
            },
            {
                provider: 'beta',
                transport: 'http',
                outcome: 'completed',
                status_code: 200,
                upstream_url: 'https://beta.example/v1/responses',
                response_url: 'https://final.example/result#private',
                response_url_source: 'http_response_request_url',
                first_output_ms: 400,
                generation_ms: 2000,
                duration_ms: 4000,
            },
        ],
    }
    const html = renderToStaticMarkup(
        <RequestDiagnosisDetails diagnosis={diagnosis} failed={false} lang="en" t={translate} />
    )
    expect(html).toContain('Attempts: 2')
    expect(html).toContain('HTTP 429')
    expect(html).toContain('WebSocket')
    expect(html).toContain('Retry at')
    expect(html).toContain('https://final.example/result')
    expect(html).not.toContain('private')
    expect(html.indexOf('alpha')).toBeLessThan(html.indexOf('beta'))
    expect(generationSpeed(diagnosis, 10)).toBe(5)
    expect(
        generationSpeed({ attempts: [{ outcome: 'failed', first_output_ms: 400, generation_ms: 2000 }] }, 10)
    ).toBeNull()
    expect(generationSpeed({ attempts: [{ outcome: 'completed', generation_ms: 2000 }] }, 10)).toBeNull()
    expect(generationSpeed({}, 10)).toBeNull()
})

test('optional columns can be hidden and restored while keeping the model, result and expansion action', () => {
    const file = 'components/usage/RequestEventsDetailsCard.tsx'
    const columns = (hiddenColumns: string[]) =>
        sourceCallback<() => { key: string }[]>(file, 'requestEventColumns', {
            t: translate,
            renderSortableHeader: () => null,
            identityLabel: 'Caller',
            apiKeyLabel: 'API key',
            styles: {},
            hiddenColumns,
        })().map(column => column.key)
    expect(columns(['timestamp', 'identity', 'tokens'])).toEqual(['model', 'result', 'details'])
    expect(columns([])).toEqual(['timestamp', 'model', 'identity', 'result', 'tokens', 'details'])
    const read = (columnPreference: unknown) =>
        sourceCallback<() => string[]>(file, 'hiddenColumns', { columnPreference })()
    expect(read(['timestamp', 'result', 'details', 'invalid'])).toEqual(['timestamp'])
    expect(read(null)).toEqual([])
})

test('diagnostics render from all four locales without falling back to key names', async () => {
    for (const [lang, translation] of Object.entries(translations)) {
        const instance = createInstance()
        await instance.init({ lng: lang, fallbackLng: false, resources: { [lang]: { translation } } })
        const label = diagnosisSummary(
            { not_dispatched: true, category: 'no_route', stage: 'routing' },
            true,
            lang,
            instance.t.bind(instance)
        )
        expect(label).toContain(translation.diagnosis_tools.not_dispatched)
        expect(label).not.toContain('diagnosis_tools.')
    }
})

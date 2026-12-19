import { parseLogLine } from '@/pages/hooks/logParsing'
import type { HttpMethod, StatusGroup } from '@/pages/hooks/logTypes'
import {
    buildLogPathOptions,
    countLogFilters,
    matchesLogFilters,
    normalizeLogPathFilters,
    searchLogLines,
} from '@/pages/hooks/useLogFilters'
import { describe, expect, test } from 'bun:test'

const prefix = '[2026-09-30 12:34:56] [a1b2c3d4] [info ] [gin_logger.go:110]'

describe('fork request log parsing', () => {
    test('parses a quoted request path with spaces and pipes without losing error details', () => {
        const raw = `${prefix} 429 | 1h2m3s | ::1 | POST "/v1/chat completions?q=a|b" [credits] | exhausted`
        expect(parseLogLine(raw)).toMatchObject({
            timestamp: '2026-09-30 12:34:56',
            requestId: 'a1b2c3d4',
            source: 'gin_logger.go:110',
            statusCode: 429,
            latency: '1h2m3s',
            ip: '::1',
            method: 'POST',
            path: '/v1/chat completions?q=a|b',
            message: '[credits] | exhausted',
        })
    })

    test('keeps the full escaped path and matches it in the path filter', () => {
        const path = String.raw`/v1/report \"Q3 | Q4\" \\`
        const raw = `${prefix} 200 | 1ms | 127.0.0.1 | GET "${path}" [credits] | details`
        const parsed = parseLogLine(raw)
        expect(parsed).toMatchObject({ raw, method: 'GET', path, message: '[credits] | details' })
        expect(
            matchesLogFilters(parsed, '', {
                methodFilterSet: new Set(),
                statusFilterSet: new Set(),
                pathFilterSet: new Set([path]),
            })
        ).toBe(true)
    })

    test('keeps the request ID separate from the query and message text', () => {
        const path = '/v1/models?request_id=query-reference'
        const message = 'related request_id=message-reference'
        const fields = `200 | 1ms | 127.0.0.1 | GET "${path}" | ${message}`
        expect(parseLogLine(`${prefix} ${fields}`)).toMatchObject({ requestId: 'a1b2c3d4', path, message })
        expect(parseLogLine(`${prefix.replace('a1b2c3d4', '--------')} ${fields}`).requestId).toBeUndefined()
    })

    test('keeps request fields out of the summary without repeating forwarded headers', () => {
        const id = '0123456789abcdef0123456789abcdef'
        const inner = `[2026-11-20T05:58:43.89411996Z] [${id}] [info] [gin_logger.go:91]`
        const raw = `${prefix} ${inner} 200 | 6.847s | 127.0.0.1 | POST "/v1/messages?beta=true"`
        expect(parseLogLine(raw)).toMatchObject({
            raw,
            timestamp: '2026-09-30 12:34:56',
            requestId: id,
            level: 'info',
            source: 'gin_logger.go:91',
            statusCode: 200,
            latency: '6.847s',
            ip: '127.0.0.1',
            method: 'POST',
            path: '/v1/messages?beta=true',
            message: '',
        })
        expect(parseLogLine(`${prefix} info message | error details`).message).toBe('info message | error details')
        expect(parseLogLine(`${prefix} [credits] note`).message).toBe('[credits] note')
        expect(parseLogLine(`${prefix} 2026-11-20T05:58:43Z scheduled maintenance`).message).toBe(
            '2026-11-20T05:58:43Z scheduled maintenance'
        )
    })

    test.each(['12ns', '500µs', '1h0m0s', '2m3s'])('parses Go duration %s', duration => {
        expect(parseLogLine(`${prefix} 200 | ${duration} | 127.0.0.1 | GET "/healthz"`).latency).toBe(duration)
    })

    test.each(['::', '::1', '2001:db8::1', '2001:db8:0:0:0:0:0:1'])('parses IPv6 address %s', ip => {
        expect(parseLogLine(`${prefix} 200 | 1ms | ${ip} | GET "/v1/models"`).ip).toBe(ip)
    })

    test('keeps unknown source labels and annotations in the message', () => {
        // noinspection LongLine
        const raw = `${
            prefix
        } [credits] note | elapsed=1h2m3s extra | peer=::1 extra | request_id=abc extra | GET "/v1/models" [credits] custom`
        const parsed = parseLogLine(raw)
        expect(parsed.message).toBe(
            '[credits] note | elapsed=1h2m3s extra | peer=::1 extra | request_id=abc extra | [credits] custom'
        )
        expect(parsed.requestId).toBe('abc')
        expect(parsed.ip).toBe('::1')
        expect(parsed.path).toBe('/v1/models')
    })

    test('preserves a full request_id and treats panic as fatal', () => {
        expect(parseLogLine('request_id=12345678-1234-4321-abcd-123456789abc').requestId).toBe(
            '12345678-1234-4321-abcd-123456789abc'
        )
        const panic = parseLogLine('[2026-09-30 12:34:56] [--------] [panic] stopped')
        expect(panic.level).toBe('fatal')
        expect(panic.requestId).toBeUndefined()
        expect(panic.message).toBe('stopped')
    })

    test('does not mistake a time or unrelated method name for a request', () => {
        expect(parseLogLine('task ran at 12:34:56').ip).toBeUndefined()
        expect(parseLogLine(`${prefix} operation GET failed | detail`).message).toBe('operation GET failed | detail')
    })
})

describe('log level selection', () => {
    test('filters parsed levels and composes with method, status, and path', () => {
        const info = parseLogLine(`${prefix} 200 | 1ms | ::1 | GET "/v1/models"`)
        const warn = parseLogLine('[2026-09-30 12:34:56] [abcd1234] [warning] GET "/v1/models"')
        const unknown = parseLogLine('unclassified message')
        const filters = {
            methodFilterSet: new Set<HttpMethod>(['GET']),
            statusFilterSet: new Set<StatusGroup>(['2xx']),
            pathFilterSet: new Set(['/v1/models']),
        }

        expect(matchesLogFilters(info, 'info', filters)).toBe(true)
        expect(matchesLogFilters(info, 'warn', filters)).toBe(false)
        expect(matchesLogFilters(warn, 'warn', filters)).toBe(false)
        expect(matchesLogFilters(unknown, 'info', filters)).toBe(false)
        expect(
            matchesLogFilters(unknown, '', {
                methodFilterSet: new Set<HttpMethod>(),
                statusFilterSet: new Set<StatusGroup>(),
                pathFilterSet: new Set<string>(),
            })
        ).toBe(true)
    })

    test('matches normalized panic and warning levels', () => {
        const noFilters = {
            methodFilterSet: new Set<HttpMethod>(),
            statusFilterSet: new Set<StatusGroup>(),
            pathFilterSet: new Set<string>(),
        }
        expect(matchesLogFilters(parseLogLine('[panic] stopped'), 'fatal', noFilters)).toBe(true)
        expect(matchesLogFilters(parseLogLine('[warning] delayed'), 'warn', noFilters)).toBe(true)
        expect(matchesLogFilters(parseLogLine('[warning] delayed'), 'error', noFilters)).toBe(false)
    })
})

describe('log path filter selection', () => {
    test('normalizes quoted persisted paths and deduplicates them', () => {
        expect(normalizeLogPathFilters(['"/v1/models"', '/v1/models', '/rare'])).toEqual(['/v1/models', '/rare'])
    })

    test('keeps selected paths outside the top 12 and after the log window empties', () => {
        const parsedLines = Array.from({ length: 14 }, (_, index) =>
            parseLogLine(`${prefix} 200 | 1ms | ::1 | GET "/path/${String(index).padStart(2, '0')}"`)
        )
        const selected = ['/path/13', '/missing', '/path/00']
        const counts = countLogFilters(parsedLines)
        expect(counts.methodCounts).toEqual({ GET: 14 })
        expect(counts.statusCounts).toEqual({ '2xx': 14 })
        const options = buildLogPathOptions(counts, selected)
        expect(options).toHaveLength(14)
        expect(options).toContainEqual({ path: '/path/13', count: 1 })
        expect(options).toContainEqual({ path: '/missing', count: 0 })
        expect(options.filter(({ path }) => path === '/path/00')).toHaveLength(1)
        expect(buildLogPathOptions(countLogFilters([]), ['/v1/models'])).toEqual([{ path: '/v1/models', count: 0 }])
    })
})

test('searches a retained log window without masking similarly named public routes', () => {
    const lines = [
        '/v0/management',
        '/v0/management?k=x',
        '/v0/management/logs',
        '/v0/management-old',
        '/v1/models',
    ].map(path => parseLogLine(`${prefix} 200 | GET "${path}"`))
    expect(searchLogLines(lines, true, '  MANAGe  ')).toEqual([lines[3]])
    expect(searchLogLines(lines, false, 'manage')).toEqual(lines.slice(0, 4))
    expect(searchLogLines(lines, true, '')).toEqual(lines.slice(3))
    expect(searchLogLines(lines, false, '')).toBe(lines)
})

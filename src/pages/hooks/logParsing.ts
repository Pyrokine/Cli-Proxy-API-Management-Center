import { HTTP_METHODS, type HttpMethod, type LogLevel, type LogState, type ParsedLogLine } from './logTypes'

const HTTP_METHOD_REGEX = new RegExp(`\\b(?<method>${HTTP_METHODS.join('|')})\\b`)

const LOG_TIMESTAMP_REGEX =
    /^\[?(?<ts>\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:[Zz]|[+-]\d{2}:?\d{2})?)]?/

const LOG_LEVEL_REGEX = /^\[?(?<level>trace|debug|info|warn|warning|error|fatal|panic)\s*]?(?=\s|\[|$)\s*/i

const LOG_SOURCE_REGEX = /^\[(?<source>[^\]\s]+\.go:\d+)]/

const LOG_LATENCY_REGEX = /\b\d+(?:\.\d+)?\s*(?:ns|µs|us|ms|s|m|h)(?:\s*\d+(?:\.\d+)?\s*(?:ns|µs|us|ms|s|m|h))*\b/i

const LOG_IPV4_REGEX = /\b(?:\d{1,3}\.){3}\d{1,3}\b/

const LOG_IPV6_REGEX = /(?<![\w:])(?:[a-f0-9]{0,4}:){2,7}[a-f0-9]{0,4}(?![\w:])/i

const LOG_REQUEST_ID_REGEX = /^(?<id>[a-f0-9]{32}|[a-f0-9]{8}|--------)$/i

const LOG_REQUEST_ID_PREFIX_REGEX = /^\[(?<id>[a-f0-9]{32}|[a-f0-9]{8}|--------)]\s*/i

const LOG_NAMED_REQUEST_ID_REGEX = /\brequest[_-]?id=(?<id>[A-Za-z0-9][A-Za-z0-9._:-]{0,127})\b/i

const GIN_TIMESTAMP_SEGMENT_REGEX =
    /^\[GIN]\s+(?<year>\d{4})\/(?<month>\d{2})\/(?<day>\d{2})\s*-\s*(?<time>\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?)\s*$/

const HTTP_STATUS_TEXTS = [
    'OK',
    'Created',
    'Accepted',
    'No Content',
    'Moved',
    'Found',
    'Bad Request',
    'Unauthorized',
    'Forbidden',
    'Not Found',
    'Method Not Allowed',
    'Internal Server Error',
    'Bad Gateway',
    'Service Unavailable',
    'Gateway Timeout',
]

const HTTP_STATUS_PATTERNS: RegExp[] = [
    /\|\s*(?<code>[1-5]\d{2})\s*\|/,
    /\b(?<code>[1-5]\d{2})\s*-/,
    new RegExp(`\\b(?<method>${HTTP_METHODS.join('|')})\\s+\\S+\\s+(?<code>[1-5]\\d{2})\\b`),
    /\b(?:status|code|http)[:\s]+(?<code>[1-5]\d{2})\b/i,
    new RegExp(`\\b(?<code>[1-5]\\d{2})\\s+(?<statusText>${HTTP_STATUS_TEXTS.join('|')})\\b`, 'i'),
]

const detectHttpStatusCode = (text: string): number | undefined => {
    for (const pattern of HTTP_STATUS_PATTERNS) {
        const code = text.match(pattern)?.groups?.code
        if (code) {
            return Number(code)
        }
    }
    return undefined
}

const extractIp = (text: string): string | undefined => {
    const ipv4Match = text.match(LOG_IPV4_REGEX)
    if (ipv4Match) {
        return ipv4Match[0]
    }

    const ipv6Match = text.match(LOG_IPV6_REGEX)
    if (!ipv6Match) {
        return undefined
    }

    const candidate = ipv6Match[0]

    // Without compression, require eight hextets to exclude values such as "12:34:56".
    if (!candidate.includes('::') && candidate.split(':').length !== 8) {
        return undefined
    }

    return candidate
}

const normalizeTimestampToSeconds = (value: string): string => {
    const trimmed = value.trim()
    const match = trimmed.match(/^(?<date>\d{4}-\d{2}-\d{2})[ T](?<time>\d{2}:\d{2}:\d{2})/)
    if (!match?.groups) {
        return trimmed
    }
    return `${match.groups.date} ${match.groups.time}`
}

const extractLatency = (text: string): string | undefined => {
    const match = text.match(LOG_LATENCY_REGEX)
    if (!match) {
        return undefined
    }
    return match[0].replace(/\s+/g, '')
}

const extractLogLevel = (value: string): LogLevel | undefined => {
    const normalized = value.trim().toLowerCase()
    if (normalized === 'warning' || normalized === 'warn') {
        return 'warn'
    }
    if (normalized === 'info') {
        return 'info'
    }
    if (normalized === 'error') {
        return 'error'
    }
    if (normalized === 'fatal' || normalized === 'panic') {
        return 'fatal'
    }
    if (normalized === 'debug') {
        return 'debug'
    }
    if (normalized === 'trace') {
        return 'trace'
    }
    return undefined
}

const inferLogLevel = (line: string): LogLevel | undefined => {
    const lowered = line.toLowerCase()
    if (/\b(?:fatal|panic)\b/.test(lowered)) {
        return 'fatal'
    }
    if (/\berror\b/.test(lowered)) {
        return 'error'
    }
    if (/\bwarn(?:ing)?\b/.test(lowered) || line.includes('警告')) {
        return 'warn'
    }
    if (/\binfo\b/.test(lowered)) {
        return 'info'
    }
    if (/\bdebug\b/.test(lowered)) {
        return 'debug'
    }
    if (/\btrace\b/.test(lowered)) {
        return 'trace'
    }
    return undefined
}

const findClosingDoubleQuote = (text: string, start: number): number => {
    let index = start + 1
    while (index < text.length) {
        const char = text[index]
        if (char === '"') {
            return index
        }
        index += char === '\\' ? 2 : 1
    }
    return -1
}

const extractNamedRequestId = (text: string): string | undefined => {
    const id = text.match(LOG_NAMED_REQUEST_ID_REGEX)?.groups?.id
    return id && !/^-+$/.test(id) ? id : undefined
}

const extractHttpMethodAndPath = (text: string) => {
    const match = text.match(HTTP_METHOD_REGEX)
    if (!match) {
        return undefined
    }

    const after = text.slice((match.index ?? 0) + match[0].length).trimStart()
    const closingQuote = after.startsWith('"') ? findClosingDoubleQuote(after, 0) : -1
    const token = closingQuote >= 0 ? after.slice(0, closingQuote + 1) : after.match(/^(?:'[^']*'|`[^`]*`|\/\S*)/)?.[0]
    if (!token) {
        return undefined
    }
    const path = token.startsWith('/') ? token : token.slice(1, -1)
    if (!path) {
        return undefined
    }
    return {
        method: match.groups!.method as HttpMethod,
        path,
        remainder: match.index === 0 ? after.slice(token.length).trim() : text,
    }
}

const splitLogSegments = (text: string): string[] => {
    const segments: string[] = []
    let start = 0
    let index = 0
    while (index < text.length) {
        const char = text[index]
        if (char === '"') {
            const closingQuote = findClosingDoubleQuote(text, index)
            if (closingQuote < 0) {
                break
            }
            index = closingQuote + 1
        } else {
            if (char === '|') {
                segments.push(text.slice(start, index).trim())
                start = index + 1
            }
            ++index
        }
    }
    segments.push(text.slice(start).trim())
    return segments.filter(Boolean)
}

const parseLogHeader = (raw: string) => {
    let remaining = raw.trim()

    let timestamp: string | undefined
    let requestId: string | undefined
    let level: LogLevel | undefined
    let source: string | undefined

    // A forwarded log can repeat its structured header before the request fields.
    while (remaining) {
        const tsMatch = remaining.match(LOG_TIMESTAMP_REGEX)
        if (tsMatch) {
            timestamp ??= tsMatch.groups!.ts
            remaining = remaining.slice(tsMatch[0].length).trim()
        }

        const requestIdMatch = remaining.match(LOG_REQUEST_ID_PREFIX_REGEX)
        if (requestIdMatch) {
            const id = requestIdMatch.groups!.id
            if (!/^-+$/.test(id)) {
                requestId = id
            }
            remaining = remaining.slice(requestIdMatch[0].length).trim()
        }

        const lvlMatch = remaining.match(LOG_LEVEL_REGEX)
        if (lvlMatch) {
            level = extractLogLevel(lvlMatch.groups!.level)
            remaining = remaining.slice(lvlMatch[0].length).trim()
        }

        const sourceMatch = remaining.match(LOG_SOURCE_REGEX)
        if (sourceMatch) {
            source = sourceMatch.groups!.source
            remaining = remaining.slice(sourceMatch[0].length).trim()
        }

        const nestedTimestamp = remaining.match(LOG_TIMESTAMP_REGEX)
        if (!nestedTimestamp) {
            break
        }
        const nestedHeader = remaining.slice(nestedTimestamp[0].length).trim()
        if (!LOG_REQUEST_ID_PREFIX_REGEX.test(nestedHeader) && !LOG_LEVEL_REGEX.test(nestedHeader)) {
            break
        }
    }

    return { remaining, timestamp, requestId, level, source }
}

export const parseLogLine = (raw: string): ParsedLogLine => {
    const header = parseLogHeader(raw)
    const { remaining } = header
    let { timestamp, requestId, source } = header
    const level = header.level ?? inferLogLevel(raw)
    let statusCode: number | undefined
    let latency: string | undefined
    let ip: string | undefined
    let method: HttpMethod | undefined
    let path: string | undefined
    let message = remaining

    if (remaining.includes('|')) {
        const details: string[] = []
        let seenGin = false
        let seenId = false
        let seenSource = false
        for (const segment of splitLogSegments(remaining)) {
            const gin = !seenGin && segment.startsWith('[GIN]') && segment.match(GIN_TIMESTAMP_SEGMENT_REGEX)?.groups
            if (gin) {
                seenGin = true
                const ginTimestamp = `${gin.year}-${gin.month}-${gin.day} ${gin.time}`
                timestamp ??= ginTimestamp
                if (normalizeTimestampToSeconds(timestamp) !== normalizeTimestampToSeconds(ginTimestamp)) {
                    details.push(segment)
                }
                continue
            }
            if (!seenId) {
                const id = segment.match(LOG_REQUEST_ID_REGEX)?.groups?.id
                if (id) {
                    seenId = true
                    if (id !== '--------') {
                        requestId = id
                    }
                    continue
                }
                const namedId = segment.match(LOG_NAMED_REQUEST_ID_REGEX)
                if (namedId?.index === 0) {
                    seenId = true
                    requestId = namedId.groups!.id
                    if (/^request[_-]?id=\S+$/i.test(segment)) {
                        continue
                    }
                }
            }
            if (statusCode === undefined && /^[1-5]\d{2}$/.test(segment)) {
                statusCode = Number(segment)
                continue
            }
            if (!latency) {
                latency = extractLatency(segment)
                if (latency && latency === segment.replace(/\s+/g, '')) {
                    continue
                }
            }
            if (!ip) {
                ip = extractIp(segment)
                if (ip === segment) {
                    continue
                }
            }
            const parsed = method ? undefined : extractHttpMethodAndPath(segment)
            if (parsed) {
                method = parsed.method
                path = parsed.path
            }
            const remainder = parsed?.remainder ?? segment
            const origin = !seenSource && remainder.startsWith('[') && remainder.match(LOG_SOURCE_REGEX)
            if (origin) {
                seenSource = true
                source = origin.groups!.source
            }
            const detail = origin ? remainder.slice(origin[0].length).trim() : remainder
            if (detail) {
                details.push(detail)
            }
        }
        message = details.join(' | ')
    } else {
        statusCode = detectHttpStatusCode(remaining)

        latency = extractLatency(remaining)
        ip = extractIp(remaining)

        const parsed = extractHttpMethodAndPath(remaining)
        method = parsed?.method
        path = parsed?.path
        requestId ||= extractNamedRequestId(remaining)
    }

    if (message) {
        const match = message.match(GIN_TIMESTAMP_SEGMENT_REGEX)
        if (match?.groups) {
            const ginTimestamp = `${match.groups.year}-${match.groups.month}-${match.groups.day} ${match.groups.time}`
            timestamp ??= ginTimestamp
            if (normalizeTimestampToSeconds(timestamp) === normalizeTimestampToSeconds(ginTimestamp)) {
                message = ''
            }
        }
    }

    return {
        raw,
        timestamp,
        level,
        source,
        requestId,
        statusCode,
        latency,
        ip,
        method,
        path,
        message,
    }
}

export function createLogParserCache() {
    type Entry = ParsedLogLine & { id: number }
    let previous = new Map<number, Entry>()
    return (state: LogState): Entry[] => {
        const next = new Map<number, Entry>()
        const parsed = state.buffer.map((raw, index) => {
            const id = state.bufferStart + index
            const cached = previous.get(id)
            const entry = cached?.raw === raw ? cached : { ...parseLogLine(raw), id }
            next.set(id, entry)
            return entry
        })
        previous = next
        return parsed
    }
}

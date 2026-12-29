import {
    apiClient,
    authFilesApi,
    logsApi,
    parseRequestLogState,
    type RequestLogPreview,
    usageApi,
    type UsageEvent,
} from '@/services/api'
import type { AuthFileItem, Config } from '@/types'
import type { CredentialInfo, SourceInfo } from '@/types/sourceInfo'
import { parseLogTimestamp } from '@/utils/format'
import { getErrorMessage } from '@/utils/helpers'
import { buildSourceInfoMap, resolveSourceDisplay } from '@/utils/sourceResolver'
import { normalizeAuthIndex, type UsageDetailWithEndpoint } from '@/utils/usage'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ParsedLogLine } from './logTypes'
import {
    createRouteDecisionTraceState,
    parseRouteDecisionTrace,
    requestLogStateToRouteDecisionStatus,
    type RouteDecisionTraceState,
} from './routeDecisionTrace'

type TraceDetail = UsageDetailWithEndpoint & Pick<UsageEvent, 'diagnosis' | 'cache_read_reported'>

type TraceCandidate = {
    detail: TraceDetail
    modelMatched: boolean
    requestIdMatched: boolean
    timeDeltaMs: number | null
}

const TRACE_AUTH_CACHE_MS = 60 * 1000
const TRACE_MAX_CANDIDATES = 5
const TRACE_LOOKUP_WINDOW_MS = 2 * 60 * 1000
const TRACE_EVENT_PAGE_SIZE = 500
const TRACE_REQUEST_LOG_LINES = 300

const TRACEABLE_EXACT_PATHS = new Set(['/v1/chat/completions', '/v1/messages', '/v1/responses'])
const TRACEABLE_PREFIX_PATHS = ['/v1beta/models']

const normalizeTracePath = (value?: string) =>
    String(value ?? '')
        .replace(/^"+|"+$/g, '')
        .split('?')[0]
        .trim()

const normalizeTraceablePath = (value?: string): string => {
    const normalized = normalizeTracePath(value)
    if (!normalized || normalized === '/') {
        return normalized
    }
    return normalized.replace(/\/+$/, '')
}

export const isTraceableRequestPath = (value?: string): boolean => {
    const normalizedPath = normalizeTraceablePath(value)
    if (!normalizedPath) {
        return false
    }
    if (TRACEABLE_EXACT_PATHS.has(normalizedPath)) {
        return true
    }
    return TRACEABLE_PREFIX_PATHS.some(prefix => normalizedPath.startsWith(prefix))
}

const MODEL_EXTRACT_REGEX = /\bmodel[=:]\s*"?(?<model>[a-zA-Z0-9._\-/]+)"?/i

const extractModelFromMessage = (message?: string): string | undefined => {
    if (!message) {
        return undefined
    }
    const match = message.match(MODEL_EXTRACT_REGEX)
    return match?.groups?.model || undefined
}

const buildEndpointLabel = (line: ParsedLogLine, logPath: string): string => {
    if (line.method && logPath) {
        return `${line.method} ${logPath}`
    }
    return logPath || line.method || '-'
}

const eventToTraceDetail = (event: UsageEvent, line: ParsedLogLine, logPath: string): TraceDetail => {
    const timestampMs = parseLogTimestamp(event.timestamp)
    return {
        timestamp: event.timestamp,
        source: event.source,
        auth_index: event.auth_index,
        request_id: event.request_id,
        latency_ms: event.latency_ms,
        time_to_first_byte_ms: event.time_to_first_byte_ms,
        total_duration_ms: event.total_duration_ms,
        completed: event.metadata_recorded === true ? event.completed : null,
        diagnosis: event.diagnosis,
        cache_read_reported: event.cache_read_reported,
        metadata_recorded: event.metadata_recorded,
        reasoning_effort: event.reasoning_effort,
        thinking: event.thinking,
        tokens: event.tokens,
        failed: event.failed,
        __modelName: event.model,
        __timestampMs: Number.isNaN(timestampMs) ? 0 : timestampMs,
        __apiKey: event.api_key,
        __endpoint: buildEndpointLabel(line, logPath),
        __endpointMethod: line.method,
        __endpointPath: logPath,
    }
}

async function lookupTraceEvents(
    timestampMs: number,
    requestId: string,
    isCurrent: () => boolean
): Promise<{ events: UsageEvent[]; exactLookupUnavailable: boolean }> {
    const rangeParams = {
        from: new Date(timestampMs - TRACE_LOOKUP_WINDOW_MS).toISOString(),
        to: new Date(timestampMs + TRACE_LOOKUP_WINDOW_MS).toISOString(),
        page: 1,
        sort: 'timestamp',
        order: 'desc' as const,
        view: 'compact' as const,
    }
    let exactLookupUnavailable = false
    if (requestId) {
        const exact = await usageApi.getEvents({
            ...rangeParams,
            page_size: TRACE_MAX_CANDIDATES,
            request_id: requestId,
        })
        const matches = exact.events.filter(event => event.request_id === requestId)
        if (matches.length > 0 || !isCurrent()) {
            return { events: matches, exactLookupUnavailable: false }
        }
        exactLookupUnavailable = exact.request_id_filter !== requestId
        if (!exactLookupUnavailable) {
            const earlier = await usageApi.getEvents({
                ...rangeParams,
                from: new Date(0).toISOString(),
                page_size: TRACE_MAX_CANDIDATES,
                request_id: requestId,
            })
            const longRequests = earlier.events.filter(event => event.request_id === requestId)
            if (longRequests.length || !isCurrent()) {
                return { events: longRequests, exactLookupUnavailable }
            }
        }
    }
    const nearby = await usageApi.getEvents({ ...rangeParams, page_size: TRACE_EVENT_PAGE_SIZE })
    return { events: nearby.events, exactLookupUnavailable }
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null

const requestLogFailureState = (err: unknown): RouteDecisionTraceState => {
    const apiError = asRecord(err)
    const data = asRecord(apiError?.data ?? apiError?.details)
    const requestLogState = parseRequestLogState(data?.request_log_state)
    const message = getErrorMessage(err)
    const fallbackStatus = apiError?.status === 404 ? 'not_found' : 'unavailable'
    const status = requestLogState ? requestLogStateToRouteDecisionStatus(requestLogState) : fallbackStatus
    return createRouteDecisionTraceState(status, { requestLogState, message })
}

const requestLogPreviewState = (preview: RequestLogPreview): RouteDecisionTraceState => {
    if (preview.requestLogState && preview.requestLogState !== 'available') {
        return createRouteDecisionTraceState(requestLogStateToRouteDecisionStatus(preview.requestLogState), {
            requestLogState: preview.requestLogState,
            message: preview.message,
            requestLogTruncated: preview.truncated,
        })
    }
    const parsed = parseRouteDecisionTrace(preview.content, preview.truncated)
    return {
        ...parsed,
        requestLogState: preview.requestLogState,
        message: preview.message,
    }
}

interface UseTraceResolverOptions {
    traceScopeKey: string
    connectionStatus: string
    config: Config | null
    requestLogDownloading: boolean
}

interface UseTraceResolverReturn {
    traceLogLine: ParsedLogLine | null
    traceLoading: boolean
    traceError: string
    traceExactLookupUnavailable: boolean
    traceCandidates: TraceCandidate[]
    routeDecisionTrace: RouteDecisionTraceState
    requestLogHomeIp: string | null
    resolveTraceSourceInfo: (sourceRaw: string, authIndex: unknown) => SourceInfo
    loadTraceUsageDetails: () => Promise<void>
    refreshTraceUsageDetails: () => Promise<void>
    openTraceModal: (line: ParsedLogLine, requestLogHomeIp?: string) => void
    closeTraceModal: () => void
}

export function useTraceResolver(options: UseTraceResolverOptions): UseTraceResolverReturn {
    const { traceScopeKey, connectionStatus, config, requestLogDownloading } = options
    const { t } = useTranslation()

    const [traceLogLine, setTraceLogLine] = useState<ParsedLogLine | null>(null)
    const [traceUsageDetails, setTraceUsageDetails] = useState<TraceDetail[]>([])
    const [traceAuthFileMap, setTraceAuthFileMap] = useState<Map<string, CredentialInfo>>(new Map())
    const [traceLoading, setTraceLoading] = useState(false)
    const [traceError, setTraceError] = useState('')
    const [traceExactLookupUnavailable, setTraceExactLookupUnavailable] = useState(false)
    const [requestLogHomeIp, setRequestLogHomeIp] = useState<string | null>(null)
    const [routeDecisionTrace, setRouteDecisionTrace] = useState<RouteDecisionTraceState>(
        createRouteDecisionTraceState('idle')
    )

    const traceAuthLoadedAtRef = useRef(0)
    const traceScopeKeyRef = useRef('')
    const latestTraceScopeKeyRef = useRef(traceScopeKey)
    const traceRequestIdRef = useRef(0)
    const traceRequestHomeIpRef = useRef('')

    latestTraceScopeKeyRef.current = traceScopeKey

    const traceSourceInfoMap = useMemo(() => buildSourceInfoMap(config ?? {}), [config])

    const loadTraceUsageDetailsInternal = useCallback(
        async (line: ParsedLogLine | null, requestHomeIp = traceRequestHomeIpRef.current) => {
            if (traceScopeKeyRef.current !== traceScopeKey) {
                traceScopeKeyRef.current = traceScopeKey
                traceAuthLoadedAtRef.current = 0
                setTraceAuthFileMap(new Map())
                setTraceUsageDetails([])
                setTraceError('')
                setTraceExactLookupUnavailable(false)
                setRouteDecisionTrace(createRouteDecisionTraceState('idle'))
            }

            if (!line) {
                return
            }

            const currentRequestId = traceRequestIdRef.current + 1
            traceRequestIdRef.current = currentRequestId
            const authGeneration = apiClient.getAuthGeneration()
            const requestIsCurrent = () => {
                const currentScope =
                    latestTraceScopeKeyRef.current === traceScopeKey && traceScopeKeyRef.current === traceScopeKey
                return (
                    currentScope &&
                    traceRequestIdRef.current === currentRequestId &&
                    apiClient.getAuthGeneration() === authGeneration
                )
            }
            const logTimestampMs = line.timestamp ? parseLogTimestamp(line.timestamp) : Number.NaN
            const requestId = line.requestId?.trim() ?? ''
            const now = Date.now()
            const authFresh =
                traceAuthLoadedAtRef.current > 0 && now - traceAuthLoadedAtRef.current < TRACE_AUTH_CACHE_MS
            const logPath = normalizeTracePath(line.path)

            setTraceLoading(true)
            setTraceError('')
            setRouteDecisionTrace(createRouteDecisionTraceState(requestId ? 'loading' : 'missing_request_id'))

            try {
                if (requestId) {
                    void logsApi
                        .previewRequestLogById(requestId, TRACE_REQUEST_LOG_LINES, requestHomeIp || undefined)
                        .then(preview => {
                            if (requestIsCurrent()) {
                                const resolvedHomeIp = preview.requestLogHomeIp.trim()
                                if (resolvedHomeIp) {
                                    traceRequestHomeIpRef.current = resolvedHomeIp
                                    setRequestLogHomeIp(resolvedHomeIp)
                                }
                                setRouteDecisionTrace(requestLogPreviewState(preview))
                            }
                        })
                        .catch((err: unknown) => {
                            if (requestIsCurrent()) {
                                setRouteDecisionTrace(requestLogFailureState(err))
                            }
                        })
                }

                // Wait for both reads together to keep them concurrent.
                // noinspection ES6MissingAwait
                const [eventsResult, authResult] = await Promise.allSettled([
                    Number.isNaN(logTimestampMs)
                        ? null
                        : lookupTraceEvents(logTimestampMs, requestId, requestIsCurrent),
                    authFresh ? null : authFilesApi.list(),
                ] as const)

                if (!requestIsCurrent()) {
                    return
                }

                if (Number.isNaN(logTimestampMs)) {
                    setTraceUsageDetails([])
                    setTraceError(
                        t('logs.trace_timestamp_required', { defaultValue: '日志时间缺失，不能安全匹配 usage 事件' })
                    )
                } else if (eventsResult.status === 'fulfilled' && eventsResult.value) {
                    setTraceUsageDetails(
                        eventsResult.value.events.map(event => eventToTraceDetail(event, line, logPath))
                    )
                    setTraceExactLookupUnavailable(eventsResult.value.exactLookupUnavailable)
                } else if (eventsResult.status === 'rejected') {
                    setTraceError(getErrorMessage(eventsResult.reason) || t('logs.trace_usage_load_error'))
                }

                if (authResult.status === 'fulfilled' && authResult.value !== null) {
                    const files = Array.isArray(authResult.value)
                        ? authResult.value
                        : (authResult.value as { files?: AuthFileItem[] })?.files
                    if (Array.isArray(files)) {
                        const map = new Map<string, CredentialInfo>()
                        files.forEach(file => {
                            const key = normalizeAuthIndex(file['auth_index'] ?? file.authIndex)
                            if (!key) {
                                return
                            }
                            map.set(key, {
                                name: file.name || key,
                                type: (file.type || file.provider || '').toString(),
                            })
                        })
                        setTraceAuthFileMap(map)
                        traceAuthLoadedAtRef.current = Date.now()
                    }
                } else if (authResult.status === 'rejected') {
                    console.warn('Could not refresh credential names for request details')
                }
            } catch {
                if (requestIsCurrent()) {
                    setTraceError(t('logs.trace_usage_load_error'))
                }
            } finally {
                if (requestIsCurrent()) {
                    setTraceLoading(false)
                }
            }
        },
        [t, traceScopeKey]
    )

    const refreshTraceUsageDetails = useCallback(
        () => loadTraceUsageDetailsInternal(traceLogLine),
        [loadTraceUsageDetailsInternal, traceLogLine]
    )

    useEffect(() => {
        ++traceRequestIdRef.current
        const resetRequestId = traceRequestIdRef.current
        traceScopeKeyRef.current = traceScopeKey
        traceAuthLoadedAtRef.current = 0
        traceRequestHomeIpRef.current = ''
        queueMicrotask(() => {
            if (traceRequestIdRef.current !== resetRequestId) {
                return
            }
            setTraceLogLine(null)
            setTraceAuthFileMap(new Map())
            setTraceUsageDetails([])
            setTraceLoading(false)
            setTraceError('')
            setTraceExactLookupUnavailable(false)
            setRequestLogHomeIp(null)
            setRouteDecisionTrace(createRouteDecisionTraceState('idle'))
        })
    }, [connectionStatus, traceScopeKey])

    const traceCandidates = useMemo(() => {
        if (!traceLogLine) {
            return []
        }

        const logTimestampMs = traceLogLine.timestamp ? parseLogTimestamp(traceLogLine.timestamp) : Number.NaN
        const requestId = traceLogLine.requestId?.trim()
        const requestMatched = requestId ? traceUsageDetails.filter(detail => detail.request_id === requestId) : []
        const logModel = extractModelFromMessage(traceLogLine.message)?.toLowerCase()
        const matchesModel = (detail: UsageDetailWithEndpoint) =>
            Boolean(logModel && detail.__modelName?.toLowerCase() === logModel)
        const modelMatched = traceUsageDetails.filter(matchesModel)
        const nearby = modelMatched.length > 0 ? modelMatched : traceUsageDetails
        const source = requestMatched.length > 0 ? requestMatched : nearby

        return source
            .map(detail => {
                const timeDeltaMs =
                    !Number.isNaN(logTimestampMs) && detail.__timestampMs > 0
                        ? Math.abs(logTimestampMs - detail.__timestampMs)
                        : null
                return {
                    detail,
                    modelMatched: matchesModel(detail),
                    requestIdMatched: requestMatched.includes(detail),
                    timeDeltaMs,
                } satisfies TraceCandidate
            })
            .sort((a, b) => {
                if (a.requestIdMatched !== b.requestIdMatched) {
                    return a.requestIdMatched ? -1 : 1
                }
                if (a.requestIdMatched && b.requestIdMatched) {
                    return a.detail.__timestampMs - b.detail.__timestampMs
                }
                const aDelta = a.timeDeltaMs ?? Number.MAX_SAFE_INTEGER
                const bDelta = b.timeDeltaMs ?? Number.MAX_SAFE_INTEGER
                if (aDelta !== bDelta) {
                    return aDelta - bDelta
                }
                return (b.detail.__timestampMs || 0) - (a.detail.__timestampMs || 0)
            })
            .slice(0, TRACE_MAX_CANDIDATES)
    }, [traceLogLine, traceUsageDetails])

    const resolveTraceSourceInfo = useCallback(
        (sourceRaw: string, authIndex: unknown): SourceInfo =>
            resolveSourceDisplay(sourceRaw, authIndex, traceSourceInfoMap, traceAuthFileMap),
        [traceAuthFileMap, traceSourceInfoMap]
    )

    const openTraceModal = useCallback(
        (line: ParsedLogLine, requestLogHomeIp = '') => {
            if (!isTraceableRequestPath(line.path)) {
                return
            }
            const frozenHomeIp = requestLogHomeIp.trim()
            traceRequestHomeIpRef.current = frozenHomeIp
            setRequestLogHomeIp(frozenHomeIp || null)
            setTraceError('')
            setTraceExactLookupUnavailable(false)
            setTraceUsageDetails([])
            setRouteDecisionTrace(createRouteDecisionTraceState('loading'))
            setTraceLogLine(line)
            void loadTraceUsageDetailsInternal(line, frozenHomeIp)
        },
        [loadTraceUsageDetailsInternal]
    )

    const closeTraceModal = useCallback(() => {
        if (requestLogDownloading) {
            return
        }
        ++traceRequestIdRef.current
        traceRequestHomeIpRef.current = ''
        setTraceLogLine(null)
        setRequestLogHomeIp(null)
        setTraceUsageDetails([])
        setTraceLoading(false)
        setTraceError('')
        setTraceExactLookupUnavailable(false)
        setRouteDecisionTrace(createRouteDecisionTraceState('idle'))
    }, [requestLogDownloading])

    return {
        traceLogLine,
        traceLoading,
        traceError,
        traceExactLookupUnavailable,
        traceCandidates,
        routeDecisionTrace,
        requestLogHomeIp,
        resolveTraceSourceInfo,
        loadTraceUsageDetails: refreshTraceUsageDetails,
        refreshTraceUsageDetails,
        openTraceModal,
        closeTraceModal,
    }
}

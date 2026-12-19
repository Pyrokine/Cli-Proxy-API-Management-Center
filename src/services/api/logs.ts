/**
 * 日志相关 API
 */

import type { ApiError } from '@/types/api'
import { LOGS_TIMEOUT_MS } from '@/utils/constants'
import { HttpStatusCode } from 'axios'
import { apiClient } from './client'
import type { RequestLogState } from './usage'

type LogCursor = number | string

const maxCompleteHomeLogRows = 10000
const maxCompleteHomeLogPageRequests = 32
const maxPreviewBytes = 2 * 1024 * 1024

export interface LogsQuery {
    after?: LogCursor
    cursor?: string
    limit?: number
    offset?: number
}

interface LogsResponse {
    lines: string[]
    lineCount: number
    latestAfter?: LogCursor
    nextCursor?: string
    cursorReset?: boolean
    logBackendKind: 'file' | 'home-db' | 'unknown'
    requestLogHomeIpById?: Record<string, string>
    total?: number
    limit?: number
    offset?: number
}

export interface ErrorLogFile {
    name: string
    size?: number
    modified?: number
}

interface ErrorLogsResponse {
    files: ErrorLogFile[]
}

interface LogSizeResponse {
    total_bytes: number
    file_count: number
}

interface ErrorLogPreview {
    content: string
    truncated: boolean
    total_lines: number
}

export interface RequestLogPreview extends ErrorLogPreview {
    requestLogState: RequestLogState | ''
    requestLogHomeIp: string
    message: string
}

export class PendingRequestLogError extends Error {
    constructor(readonly preview: RequestLogPreview) {
        super(preview.message || 'Request log is still being published')
        this.name = 'PendingRequestLogError'
    }
}

type RawLogRecord = Record<string, unknown>

const requestLogStates = new Set<RequestLogState>([
    'pending',
    'available',
    'disabled',
    'not_captured',
    'publish_failed',
    'expired',
    'legacy_unknown',
])

function asRecord(value: unknown): RawLogRecord | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as RawLogRecord) : null
}

function numberValue(value: unknown): number | undefined {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value
    }
    if (typeof value === 'string' && value.trim() !== '') {
        const parsed = Number(value)
        return Number.isFinite(parsed) ? parsed : undefined
    }
    return undefined
}

function stringValue(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

export function parseRequestLogState(value: unknown): RequestLogState | '' {
    const state = stringValue(value)
    return state && requestLogStates.has(state as RequestLogState) ? (state as RequestLogState) : ''
}

function booleanValue(value: unknown): boolean {
    if (typeof value === 'boolean') {
        return value
    }
    return typeof value === 'string' && value.trim().toLowerCase() === 'true'
}

function rawLines(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((line): line is string => typeof line === 'string') : []
}

function logTimestampValue(record: RawLogRecord): LogCursor | undefined {
    const value = record.timestamp ?? record.created_at
    const numeric = numberValue(value)
    if (numeric !== undefined) {
        return numeric
    }
    return stringValue(value)
}

function timestampRank(value: LogCursor | undefined): number {
    if (typeof value === 'number') {
        return value
    }
    if (typeof value === 'string') {
        const numeric = Number(value)
        if (Number.isFinite(numeric)) {
            return numeric
        }
        const parsed = Date.parse(value)
        if (Number.isFinite(parsed)) {
            return parsed
        }
    }
    return 0
}

function latestLogTimestamp(records: RawLogRecord[]): LogCursor | undefined {
    let latest: LogCursor | undefined
    let latestRank = 0
    for (const record of records) {
        const value = logTimestampValue(record)
        const rank = timestampRank(value)
        if (rank > latestRank) {
            latest = value
            latestRank = rank
        }
    }
    return latest
}

function normalizeCPALogs(raw: RawLogRecord): LogsResponse {
    const lines = rawLines(raw.lines)
    const lineCount = numberValue(raw['line-count']) ?? lines.length
    const latestAfter = numberValue(raw['latest-timestamp']) ?? stringValue(raw['latest-timestamp'])
    const nextCursor = typeof raw['next-cursor'] === 'string' ? raw['next-cursor'] : undefined
    return {
        lines,
        lineCount,
        latestAfter,
        nextCursor,
        cursorReset: booleanValue(raw['cursor-reset']),
        logBackendKind: 'file',
    }
}

function normalizeHomeLogs(raw: RawLogRecord): LogsResponse {
    const rawLogs = Array.isArray(raw.logs)
        ? raw.logs.map(asRecord).filter((item): item is RawLogRecord => item !== null)
        : []
    const records = [...rawLogs].reverse()
    const lines = records
        .map(record => stringValue(record.line))
        .filter((line): line is string => typeof line === 'string')
    const requestLogHomeIpById: Record<string, string> = {}
    for (const record of rawLogs) {
        const requestId = stringValue(record.request_id ?? record.requestId)
        const homeIp = stringValue(record.home_ip ?? record.homeIp)
        if (requestId && homeIp) {
            requestLogHomeIpById[requestId] = homeIp
        }
    }
    return {
        lines,
        lineCount: numberValue(raw.total) ?? lines.length,
        latestAfter: latestLogTimestamp(rawLogs),
        logBackendKind: 'home-db',
        requestLogHomeIpById,
        total: numberValue(raw.total),
        limit: numberValue(raw.limit),
        offset: numberValue(raw.offset),
    }
}

function normalizeLogsResponse(raw: unknown): LogsResponse {
    const record = asRecord(raw)
    if (!record) {
        throw new Error('Invalid logs response')
    }
    if (Array.isArray(record.logs)) {
        return normalizeHomeLogs(record)
    }
    if (Array.isArray(record.lines)) {
        return normalizeCPALogs(record)
    }
    throw new Error('Invalid logs response')
}

function normalizeRequestLogPreview(raw: unknown): RequestLogPreview {
    const record = asRecord(raw)
    return {
        content: typeof record?.content === 'string' ? record.content : '',
        truncated: booleanValue(record?.truncated),
        total_lines: numberValue(record?.total_lines) ?? 0,
        requestLogState: parseRequestLogState(record?.request_log_state),
        requestLogHomeIp: stringValue(record?.request_log_home_ip) ?? '',
        message: stringValue(record?.error) ?? '',
    }
}

function normalizeErrorLogsResponse(raw: unknown): ErrorLogsResponse {
    const record = asRecord(raw)
    if (!Array.isArray(record?.files)) {
        throw new Error('Invalid error log list response')
    }
    return {
        files: record.files.map((item: unknown): ErrorLogFile => {
            const file = asRecord(item)
            if (
                !file ||
                typeof file.name !== 'string' ||
                !file.name.trim() ||
                typeof file.size !== 'number' ||
                !Number.isFinite(file.size) ||
                file.size < 0 ||
                typeof file.modified !== 'number' ||
                !Number.isFinite(file.modified) ||
                file.modified < 0
            ) {
                throw new Error('Invalid error log file metadata')
            }
            return { name: file.name, size: file.size, modified: file.modified }
        }),
    }
}

async function parseLogErrorBody(body: unknown): Promise<RawLogRecord | null> {
    if (body instanceof Blob || typeof body === 'string') {
        try {
            return asRecord(JSON.parse(body instanceof Blob ? await body.text() : body))
        } catch {
            return null
        }
    }
    return asRecord(body)
}

function logErrorMessage(record: RawLogRecord | null): string | undefined {
    return stringValue(record?.error) ?? stringValue(asRecord(record?.error)?.message) ?? stringValue(record?.message)
}

async function readPreviewJson(body: ReadableStream<Uint8Array>): Promise<unknown> {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let size = 0
    let json = ''
    let complete = false
    try {
        while (true) {
            const { done, value } = await reader.read()
            if (done) {
                complete = true
                break
            }
            size += value.byteLength
            if (size > maxPreviewBytes) {
                throw new Error('Log preview exceeds 2 MiB')
            }
            json += decoder.decode(value, { stream: true })
        }
    } finally {
        if (!complete) {
            void reader.cancel().catch(() => undefined)
        }
        reader.releaseLock()
    }
    return JSON.parse(json + decoder.decode()) as unknown
}

async function fetchLogPreview(
    path: string,
    params: { lines: number; home_ip?: string },
    signal?: AbortSignal
): Promise<ErrorLogPreview & Record<string, unknown>> {
    const generation = apiClient.getAuthGeneration()
    const body = await apiClient
        .get<ReadableStream<Uint8Array>>(path, {
            adapter: 'fetch',
            responseType: 'stream',
            params,
            timeout: LOGS_TIMEOUT_MS,
            signal,
        })
        .catch(async (error: unknown) => {
            const failure = error as ApiError
            if (failure?.data instanceof ReadableStream) {
                const record = await readPreviewJson(failure.data).then(asRecord, () => null)
                if (record) {
                    failure.data = record
                    failure.details = record
                    failure.message = logErrorMessage(record) ?? failure.message
                    failure.backendCode = stringValue(record.code) ?? stringValue(asRecord(record.error)?.code)
                }
            }
            throw error
        })
    const record = asRecord(await readPreviewJson(body))
    signal?.throwIfAborted()
    if (generation !== apiClient.getAuthGeneration()) {
        throw new DOMException('Log preview is no longer active', 'AbortError')
    }
    if (!record) {
        throw new TypeError('Invalid log preview response')
    }
    return {
        ...record,
        content: typeof record.content === 'string' ? record.content : '',
        truncated: booleanValue(record.truncated),
        total_lines: numberValue(record.total_lines) ?? 0,
    }
}

async function downloadLog(path: string, options?: { signal?: AbortSignal }, params?: { home_ip: string }) {
    const response = await apiClient
        .getRaw(path, {
            params,
            responseType: 'blob',
            timeout: LOGS_TIMEOUT_MS,
            signal: options?.signal,
        })
        .catch(async (error: unknown) => {
            if (error instanceof Error) {
                const apiError = error as ApiError
                const body = apiError.data instanceof Blob ? apiError.data : apiError.details
                if (body instanceof Blob) {
                    const record = await parseLogErrorBody(body)
                    apiError.message = logErrorMessage(record) ?? apiError.message
                    const backendCode = stringValue(record?.code) ?? stringValue(asRecord(record?.error)?.code)
                    if (backendCode) {
                        apiError.backendCode = backendCode
                    }
                }
            }
            throw error
        })

    const fileBody = response.data instanceof Blob || typeof response.data === 'string'
    const contentType = String(
        response.headers?.['content-type'] ?? (response.data instanceof Blob ? response.data.type : '')
    )
        .split(';')[0]
        .trim()
    const attachment = /^attachment(?:\s*;|$)/i.test(String(response.headers?.['content-disposition'] ?? ''))
    const downloadable = attachment || !/[/+]json$|^text\/html$/i.test(contentType)
    if (response.status === HttpStatusCode.Ok && fileBody && downloadable) {
        return response
    }

    const record = await parseLogErrorBody(response.data)
    if (response.status === HttpStatusCode.Accepted) {
        throw new PendingRequestLogError({ ...normalizeRequestLogPreview(record), requestLogState: 'pending' })
    }
    throw new Error(logErrorMessage(record) ?? 'Invalid log download response')
}

async function fetchCompleteHomeLogs(
    firstPage: unknown,
    params: LogsQuery,
    signal: AbortSignal | undefined,
    ensureActive: () => void
): Promise<unknown> {
    const firstRecord = asRecord(firstPage)
    if (!firstRecord || !Array.isArray(firstRecord.logs)) {
        return firstPage
    }

    const firstLogs = firstRecord.logs
    const total = numberValue(firstRecord.total)
    const offset = numberValue(firstRecord.offset) ?? params.offset ?? 0
    const requestedCountRaw = params.limit && params.limit > 0 ? params.limit : maxCompleteHomeLogRows
    const requestedCount = Math.min(requestedCountRaw, maxCompleteHomeLogRows)
    const targetEnd = total && requestedCount ? Math.min(total, offset + requestedCount) : total
    if (!total || !targetEnd || firstLogs.length <= 0 || offset + firstLogs.length >= targetEnd) {
        return firstPage
    }

    const pageParamsBase = { ...params }
    delete pageParamsBase.cursor

    const logs = [...firstLogs]
    let nextOffset = offset + firstLogs.length
    let pageRequests = 0
    while (nextOffset < targetEnd && pageRequests < maxCompleteHomeLogPageRequests) {
        ensureActive()
        const nextLimit = Math.min(maxCompleteHomeLogRows, targetEnd - nextOffset)
        const page = asRecord(
            await apiClient.get('/logs', {
                params: { ...pageParamsBase, limit: nextLimit, offset: nextOffset },
                timeout: LOGS_TIMEOUT_MS,
                signal,
            })
        )
        ensureActive()
        if (!Array.isArray(page?.logs)) {
            throw new Error('Invalid supplemental Home logs response')
        }
        const pageLogs = page.logs
        if (pageLogs.length === 0) {
            break
        }
        logs.push(...pageLogs)
        nextOffset += pageLogs.length
        pageRequests += 1
    }
    if (nextOffset < targetEnd) {
        console.warn('[Logs] home-db pagination stopped before the announced total was reached')
    }
    return { ...firstRecord, logs }
}

export const logsApi = {
    fetchLogSize: (options?: { signal?: AbortSignal }): Promise<LogSizeResponse> =>
        apiClient.get('/log-size', { signal: options?.signal }),

    fetchLogs: async (params: LogsQuery = {}, options?: { signal?: AbortSignal }): Promise<LogsResponse> => {
        const authGeneration = apiClient.getAuthGeneration()
        const ensureActive = () => {
            if (options?.signal?.aborted || authGeneration !== apiClient.getAuthGeneration()) {
                throw new DOMException('Log request is no longer active', 'AbortError')
            }
        }
        ensureActive()
        const raw = await apiClient.get('/logs', {
            params,
            timeout: LOGS_TIMEOUT_MS,
            signal: options?.signal,
        })
        ensureActive()
        const complete = await fetchCompleteHomeLogs(raw, params, options?.signal, ensureActive)
        ensureActive()
        return normalizeLogsResponse(complete)
    },

    clearLogs: (options?: { signal?: AbortSignal }) =>
        apiClient.delete('/logs', {
            ...{ signal: options?.signal },
            mutationReadback: () => logsApi.fetchLogs({ limit: 1 }),
        }),

    fetchErrorLogs: async (options?: { signal?: AbortSignal }): Promise<ErrorLogsResponse> =>
        normalizeErrorLogsResponse(
            await apiClient.get('/request-error-logs', {
                timeout: LOGS_TIMEOUT_MS,
                signal: options?.signal,
            })
        ),

    downloadErrorLog: (filename: string, options?: { signal?: AbortSignal }) =>
        downloadLog(`/request-error-logs/${encodeURIComponent(filename)}`, options),

    previewErrorLog: (filename: string, lines = 200, options?: { signal?: AbortSignal }): Promise<ErrorLogPreview> =>
        fetchLogPreview(`/request-error-logs/${encodeURIComponent(filename)}`, { lines }, options?.signal),

    downloadRequestLogById: (id: string, homeIp?: string, options?: { signal?: AbortSignal }) =>
        downloadLog(`/request-log-by-id/${encodeURIComponent(id)}`, options, homeIp ? { home_ip: homeIp } : undefined),

    previewRequestLogById: async (
        id: string,
        lines = 200,
        homeIp?: string,
        options?: { signal?: AbortSignal }
    ): Promise<RequestLogPreview> => {
        const raw = await fetchLogPreview(
            `/request-log-by-id/${encodeURIComponent(id)}`,
            homeIp ? { lines, home_ip: homeIp } : { lines },
            options?.signal
        )
        return normalizeRequestLogPreview(raw)
    },
}

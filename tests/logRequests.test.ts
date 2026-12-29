import { createLogRequestGuard, createLogRequestQueue } from '@/pages/hooks/logRequests'
import { apiClient } from '@/services/api/client'
import { logsApi } from '@/services/api/logs'
import { AxiosHeaders } from 'axios'
import { describe, expect, mock, spyOn, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import { expectSourceToContain } from './sourceContractAssertions'

describe('log request guard', () => {
    test('only allows the latest request in the current authentication generation to publish', () => {
        const guard = createLogRequestGuard()
        const first = guard.begin(4)
        const next = guard.begin(4)

        expect(first.controller.signal.aborted).toBe(true)
        expect(guard.isCurrent(first, 4)).toBe(false)
        expect(guard.isCurrent(next, 4)).toBe(true)
        expect(guard.isCurrent(next, 5)).toBe(false)
        expect(guard.finish(first)).toBe(false)
        expect(guard.finish(next)).toBe(true)
    })

    test('invalidates captured confirmation scopes on session changes', () => {
        const guard = createLogRequestGuard()
        const session = guard.capture(7)

        expect(guard.isCurrent(session, 7)).toBe(true)
        guard.invalidate()
        expect(guard.isCurrent(session, 7)).toBe(false)
    })

    test('close during asynchronous decoding prevents a late result from publishing', async () => {
        const guard = createLogRequestGuard()
        const request = guard.begin(2)
        let resolve!: (value: string) => void
        const decoding = new Promise<string>(done => {
            resolve = done
        })
        let published = ''
        const completion = decoding.then(value => {
            if (guard.isCurrent(request, 2)) {
                published = value
            }
        })

        guard.invalidate()
        resolve('obsolete content')
        await completion

        expect(request.controller.signal.aborted).toBe(true)
        expect(published).toBe('')
    })
})

describe('log read and clear queue', () => {
    test('serializes reads, drops polling overlap and coalesces full reloads', () => {
        const queue = createLogRequestQueue()
        const first = queue.startRead(true, 3)!

        expect(queue.startRead(true, 3)).toBeNull()
        expect(queue.startRead(false, 3)).toBeNull()
        expect(queue.startRead(false, 3)).toBeNull()
        expect(first.controller.signal.aborted).toBe(true)
        expect(queue.isCurrent(first, 3)).toBe(false)
        expect(queue.finish(first, 3)).toEqual({ finished: true, reload: true })

        const next = queue.startRead(false, 3)!
        expect(queue.finish(next, 3)).toEqual({ finished: true, reload: false })
    })

    test('clear supersedes an old read and blocks new reads until deletion settles', () => {
        const queue = createLogRequestQueue()
        const reading = queue.startRead(false, 9)!
        const clearing = queue.startClear(9)!

        expect(reading.controller.signal.aborted).toBe(true)
        expect(queue.isCurrent(reading, 9)).toBe(false)
        expect(queue.finish(reading, 9)).toEqual({ finished: false, reload: false })
        expect(queue.startRead(true, 9)).toBeNull()
        expect(queue.startRead(false, 9)).toBeNull()
        expect(queue.finish(clearing, 9)).toEqual({ finished: true, reload: true })
    })

    test('failed clear requests a recovery reload without letting stale finally drain it', () => {
        const queue = createLogRequestQueue()
        const reading = queue.startRead(false, 1)!
        const clearing = queue.startClear(1)!

        expect(queue.finish(clearing, 1, true)).toEqual({ finished: true, reload: true })
        const recovery = queue.startRead(false, 1)!
        expect(queue.finish(reading, 1)).toEqual({ finished: false, reload: false })
        expect(queue.isCurrent(recovery, 1)).toBe(true)
        expect(queue.finish(recovery, 1)).toEqual({ finished: true, reload: false })
    })

    test('authentication changes discard queued work and allow a fresh request', () => {
        const queue = createLogRequestQueue()
        const oldGeneration = 10
        const currentGeneration = oldGeneration + 1
        const old = queue.startRead(false, oldGeneration)!
        queue.startRead(false, oldGeneration)

        expect(queue.finish(old, currentGeneration)).toEqual({ finished: false, reload: false })
        const fresh = queue.startRead(false, currentGeneration)!
        expect(queue.isCurrent(fresh, currentGeneration)).toBe(true)
    })
})

describe('log API cancellation', () => {
    test('propagates AbortSignal through clear, list, preview and download requests', async () => {
        const originalGet = apiClient.get
        const originalDelete = apiClient.delete
        const originalGetRaw = apiClient.getRaw
        const seenSignals = new Map<string, AbortSignal | undefined>()
        apiClient.get = (async (url: string, config?: { signal?: AbortSignal }) => {
            seenSignals.set(`get:${url}`, config?.signal)
            if (url === '/request-error-logs') {
                return { files: [] }
            }
            return Response.json({ content: '', truncated: false, total_lines: 0 }).body
        }) as typeof apiClient.get
        apiClient.delete = (async (url: string, config?: { signal?: AbortSignal }) => {
            seenSignals.set(`delete:${url}`, config?.signal)
            return undefined
        }) as typeof apiClient.delete
        apiClient.getRaw = (async (url: string, config?: { signal?: AbortSignal }) => {
            seenSignals.set(`raw:${url}`, config?.signal)
            return { data: new Blob([]), headers: {}, status: 200 }
        }) as typeof apiClient.getRaw

        const controller = new AbortController()
        try {
            const options = { signal: controller.signal }
            await logsApi.clearLogs(options)
            await logsApi.fetchErrorLogs(options)
            await logsApi.previewErrorLog('error.log', 500, options)
            await logsApi.downloadErrorLog('error.log', options)
            await logsApi.previewRequestLogById('request/id', 300, '192.0.2.4', options)
            await logsApi.downloadRequestLogById('request/id', '192.0.2.4', options)

            expect(Array.from(seenSignals.values()).every(signal => signal === controller.signal)).toBe(true)
            expect(seenSignals.size).toBe(6)
        } finally {
            apiClient.get = originalGet
            apiClient.delete = originalDelete
            apiClient.getRaw = originalGetRaw
        }
    })
})

describe('log API response handling', () => {
    test('decodes a split UTF-8 preview and cancels once its response exceeds the byte limit', async () => {
        const bytes = new TextEncoder().encode(JSON.stringify({ content: '日', truncated: true, total_lines: 3 }))
        const split = bytes.indexOf(0xe6) + 1
        const first = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(bytes.slice(0, split))
                controller.enqueue(bytes.slice(split))
                controller.close()
            },
        })
        const cancel = mock(() => {})
        const oversized = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(new Uint8Array(2 * 1024 * 1024))
                controller.enqueue(new Uint8Array(1))
            },
            cancel,
        })
        const get = spyOn(apiClient, 'get').mockResolvedValueOnce(first).mockResolvedValueOnce(oversized)
        try {
            await expect(logsApi.previewErrorLog('error.log')).resolves.toEqual({
                content: '日',
                truncated: true,
                total_lines: 3,
            })
            await expect(logsApi.previewRequestLogById('synthetic-id')).rejects.toThrow('Log preview exceeds 2 MiB')
            expect(get.mock.calls[0]?.[1]).toMatchObject({ adapter: 'fetch', responseType: 'stream' })
            expect(cancel).toHaveBeenCalledTimes(1)
            expect(first.locked).toBe(false)
            expect(oversized.locked).toBe(false)
        } finally {
            get.mockRestore()
        }
    })

    test('accepts an empty list and validates file metadata from the management server', async () => {
        const get = spyOn(apiClient, 'get')
            .mockResolvedValueOnce({ files: [] })
            .mockResolvedValueOnce({ files: [{ name: 'error.log', size: 4096, modified: 1720000000 }] })
            .mockResolvedValueOnce({ files: [{ name: '', size: 4096, modified: 1720000000 }] })
            .mockResolvedValueOnce({ status: 'ok' })
        try {
            await expect(logsApi.fetchErrorLogs()).resolves.toEqual({ files: [] })
            await expect(logsApi.fetchErrorLogs()).resolves.toEqual({
                files: [
                    {
                        name: 'error.log',
                        size: 4096,
                        modified: 1720000000,
                    },
                ],
            })
            await expect(logsApi.fetchErrorLogs()).rejects.toThrow('Invalid error log file metadata')
            await expect(logsApi.fetchErrorLogs()).rejects.toThrow('Invalid error log list response')
            expect(get).toHaveBeenCalledTimes(4)
        } finally {
            get.mockRestore()
        }
    })

    test('decodes JSON blob errors while preserving request identity and successful log data', async () => {
        const failure = Object.assign(new Error('Request failed with status code 403'), {
            status: 403,
            code: 'ERR_BAD_REQUEST',
            data: new Blob([JSON.stringify({ error: { message: 'Download denied', code: 'access_denied' } })]),
        })
        const malformed = Object.assign(new Error('Request failed with status code 500'), {
            status: 500,
            data: new Blob(['not JSON']),
        })
        const success = {
            data: new Blob(['{"error":"literal log content"}']),
            status: 200,
            statusText: 'OK',
            headers: new AxiosHeaders(),
            config: { headers: new AxiosHeaders() },
        }
        const getRaw = spyOn(apiClient, 'getRaw')
            .mockRejectedValueOnce(failure)
            .mockRejectedValueOnce(malformed)
            .mockResolvedValueOnce(success)
        try {
            await expect(logsApi.downloadErrorLog('bad.log')).rejects.toBe(failure)
            expect(failure.message).toBe('Download denied')
            expect(failure.status).toBe(403)
            expect(failure.code).toBe('ERR_BAD_REQUEST')
            expect((failure as typeof failure & { backendCode?: string }).backendCode).toBe('access_denied')
            await expect(logsApi.downloadRequestLogById('request/id', '192.0.2.7')).rejects.toBe(malformed)
            expect(malformed.message).toBe('Request failed with status code 500')
            expect(malformed.status).toBe(500)
            await expect(logsApi.downloadErrorLog('plain.log')).resolves.toBe(success)
            expect(await success.data.text()).toBe('{"error":"literal log content"}')
            expect(getRaw).toHaveBeenNthCalledWith(2, '/request-log-by-id/request%2Fid', {
                params: { home_ip: '192.0.2.7' },
                responseType: 'blob',
                timeout: expect.any(Number),
                signal: undefined,
            })
        } finally {
            getRaw.mockRestore()
        }
    })
})

describe('logs page lifecycle wiring', () => {
    const source = readFileSync(fileURLToPath(new URL('../src/pages/LogsPage.tsx', import.meta.url)), 'utf8')

    test('invalidates requests synchronously on connection identity changes and unmount', () => {
        expect(source).toContain('useAuthStore.subscribe')
        expect(source).toContain('next.apiBase === previous.apiBase')
        expect(source).toContain('nextAuthGeneration === observedAuthGeneration')
        expect(source).toContain('next.connectionStatus === previous.connectionStatus')
        expect(source).toContain('next.isAuthenticated === previous.isAuthenticated')
        expect(source).toContain('unsubscribeAuth()')
        expect(source).toContain('invalidateRequests()')
    })

    test('checks request ownership after response and blob decoding', () => {
        const errorDownload = source.indexOf('const downloadErrorLog = async')
        const requestDownload = source.indexOf('const downloadRequestLog = async')
        const nextFunction = source.indexOf('const previewErrorLog = async', errorDownload)
        const errorDownloadSource = source.slice(errorDownload, nextFunction)
        const requestDownloadSource = source.slice(
            requestDownload,
            source.indexOf('const toggleRequestLog', requestDownload)
        )

        expect(errorDownloadSource.match(/requests\.errorDownload\.isCurrent/g)?.length).toBeGreaterThanOrEqual(4)
        expect(requestDownloadSource.match(/requests\.requestDownload\.isCurrent/g)?.length).toBeGreaterThanOrEqual(4)
        expect(errorDownloadSource.indexOf('await responseDataToText')).toBeLessThan(
            errorDownloadSource.lastIndexOf('requests.errorDownload.isCurrent')
        )
        expect(requestDownloadSource.indexOf('await responseDataToText')).toBeLessThan(
            requestDownloadSource.lastIndexOf('requests.requestDownload.isCurrent')
        )
    })

    test('keeps Home log identity and bounded list behavior', () => {
        expect(source).toContain('requestLogHomeIpByIdRef.current[id]')
        expect(source).toContain('...data.requestLogHomeIpById')
        expectSourceToContain(source, 'const MAX_BUFFER_LINES = 10000')
        expect(source).toMatch(/title=\{line\.requestId}>\s*\{line\.requestId}\s*<\/span>/)
    })
})

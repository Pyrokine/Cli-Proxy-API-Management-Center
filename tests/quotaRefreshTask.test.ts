import {
    isQuotaRefreshTaskTerminal,
    QuotaRefreshTaskWaitCancelledError,
    QuotaRefreshTaskWaitTimeoutError,
    waitForQuotaRefreshTask,
} from '@/components/credentials/hooks/quotaRefreshTask'
import { normalizeAuthFileNames } from '@/features/authFiles/identity'
import { apiClient } from '@/services/api/client'
import {
    quotaApi,
    type QuotaRefreshTargetStatus,
    type QuotaRefreshTask,
    type QuotaRefreshTaskStatus,
} from '@/services/api/quota'
import { describe, expect, mock, test } from 'bun:test'
import { sourceCallback } from './sourceCallbacks'

const createTask = (status: QuotaRefreshTaskStatus, targetStatus: QuotaRefreshTargetStatus): QuotaRefreshTask => ({
    id: 'task-1',
    status,
    created_at: '2026-09-07T00:00:00Z',
    summary: {
        total: 1,
        queued: targetStatus === 'queued' ? 1 : 0,
        running: targetStatus === 'running' ? 1 : 0,
        succeeded: targetStatus === 'succeeded' ? 1 : 0,
        failed: targetStatus === 'failed' ? 1 : 0,
        skipped: targetStatus === 'skipped' ? 1 : 0,
        cancelled: targetStatus === 'cancelled' ? 1 : 0,
        inconclusive: targetStatus === 'inconclusive' ? 1 : 0,
        interrupted: targetStatus === 'interrupted' ? 1 : 0,
    },
    targets: [
        {
            id: 'claude::credential.json',
            entry_key: 'claude::credential.json',
            file_name: 'credential.json',
            provider: 'claude',
            status: targetStatus,
        },
    ],
})

describe('quota refresh task polling', () => {
    test('waits for both task and target terminal states', async () => {
        const responses = [createTask('running', 'running'), createTask('succeeded', 'succeeded')]
        const fetchTask = mock(async () => responses.shift()!)
        const terminalTask = await waitForQuotaRefreshTask(createTask('queued', 'queued'), {
            fetchTask,
            wait: async () => undefined,
        })

        expect(terminalTask.status).toBe('succeeded')
        expect(terminalTask.targets[0]?.status).toBe('succeeded')
        expect(fetchTask).toHaveBeenCalledTimes(2)
    })

    test('awaits progress reads before the next poll and skips them after completion', async () => {
        const events: string[] = []
        let requests = 0
        const terminalTask = await waitForQuotaRefreshTask(createTask('queued', 'queued'), {
            fetchTask: async () => {
                requests += 1
                const status = requests === 1 ? 'running' : 'succeeded'
                events.push(`fetch:${status}`)
                return createTask(status, status)
            },
            onProgress: async () => {
                // noinspection ES6RedundantAwait
                const event = await Promise.resolve('progress')
                events.push(event)
            },
            wait: async () => {
                events.push('wait')
            },
        })

        expect(terminalTask.status).toBe('succeeded')
        expect(events).toEqual(['fetch:running', 'progress', 'wait', 'fetch:succeeded'])
    })

    test('does not read progress for an already completed task', async () => {
        const initialTask = createTask('succeeded', 'succeeded')
        const fetchTask = mock(async () => initialTask)
        const onProgress = mock(async () => {})
        const wait = mock(async () => {})
        expect(await waitForQuotaRefreshTask(initialTask, { fetchTask, onProgress, wait })).toBe(initialTask)
        expect(fetchTask).not.toHaveBeenCalled()
        expect(onProgress).not.toHaveBeenCalled()
        expect(wait).not.toHaveBeenCalled()
    })

    test('stops before the next wait when progress aborts its request signal', async () => {
        const controller = new AbortController()
        const fetchTask = mock(async () => createTask('running', 'running'))
        const wait = mock(async () => {})
        await expect(
            waitForQuotaRefreshTask(createTask('queued', 'queued'), {
                signal: controller.signal,
                fetchTask,
                onProgress: async () => {
                    controller.abort()
                },
                wait,
            })
        ).rejects.toBeInstanceOf(QuotaRefreshTaskWaitCancelledError)
        expect(fetchTask).toHaveBeenCalledTimes(1)
        expect(wait).not.toHaveBeenCalled()
    })

    test('preserves a rejected progress read without reporting task completion', async () => {
        const error = new Error('cached quota read failed')
        const fetchTask = mock(async () => createTask('running', 'running'))
        const wait = mock(async () => {})
        await expect(
            waitForQuotaRefreshTask(createTask('queued', 'queued'), {
                fetchTask,
                onProgress: async () => {
                    throw error
                },
                wait,
            })
        ).rejects.toBe(error)
        expect(fetchTask).toHaveBeenCalledTimes(1)
        expect(wait).not.toHaveBeenCalled()
    })

    test('does not accept a terminal task with a non-terminal target', async () => {
        const inconsistent = createTask('succeeded', 'running')
        expect(isQuotaRefreshTaskTerminal(inconsistent)).toBe(false)

        let requestCount = 0
        const terminalTask = await waitForQuotaRefreshTask(inconsistent, {
            fetchTask: async () => {
                requestCount += 1
                return createTask('succeeded', 'succeeded')
            },
            wait: async () => undefined,
        })

        expect(terminalTask.targets[0]?.status).toBe('succeeded')
        expect(requestCount).toBe(1)
    })

    test('continues polling after the initiating UI claim becomes stale', async () => {
        let uiClaimCurrent = true
        let requestCount = 0
        const terminalTask = await waitForQuotaRefreshTask(createTask('queued', 'queued'), {
            fetchTask: async () => {
                requestCount += 1
                uiClaimCurrent = false
                return requestCount === 1 ? createTask('running', 'running') : createTask('succeeded', 'succeeded')
            },
            wait: async () => undefined,
        })

        expect(uiClaimCurrent).toBe(false)
        expect(terminalTask.status).toBe('succeeded')
        expect(requestCount).toBe(2)
    })

    test('stops before reading an old task on a new connection', async () => {
        let generation = 1
        const initialGeneration = generation
        const getTask = mock(async () => createTask('succeeded', 'succeeded'))
        getTask.mockResolvedValueOnce(createTask('running', 'running'))
        const wait = mock(async () => {
            generation = 2
        })

        await expect(
            waitForQuotaRefreshTask(createTask('queued', 'queued'), {
                fetchTask: getTask,
                isCurrent: () => generation === initialGeneration,
                wait,
            })
        ).rejects.toBeInstanceOf(QuotaRefreshTaskWaitCancelledError)
        expect(wait).toHaveBeenCalledTimes(1)
        expect(getTask).toHaveBeenCalledTimes(1)
    })

    test('stops polling when its request signal is aborted', async () => {
        const controller = new AbortController()
        // noinspection ES6RedundantAwait
        await expect(
            waitForQuotaRefreshTask(createTask('queued', 'queued'), {
                signal: controller.signal,
                fetchTask: async () => {
                    controller.abort()
                    return createTask('running', 'running')
                },
                wait: async () => undefined,
            })
        ).rejects.toBeInstanceOf(QuotaRefreshTaskWaitCancelledError)
    })

    test('reports timeout without inferring completion from quota timestamps', async () => {
        const timeoutMs = 50
        let now = 0
        // noinspection ES6RedundantAwait
        await expect(
            waitForQuotaRefreshTask(createTask('running', 'running'), {
                timeoutMs,
                now: () => now,
                fetchTask: async () => createTask('running', 'running'),
                wait: async () => {
                    now = timeoutMs
                },
            })
        ).rejects.toBeInstanceOf(QuotaRefreshTaskWaitTimeoutError)
    })
})

for (const [change, expectedReads] of [
    ['current', 2],
    ['stale', 1],
    ['unmounted', 0],
    ['new connection', 1],
] as const) {
    test(`polls quota only within the original connection (${change} claim)`, async () => {
        let generation = 1
        const mounted = { current: true }
        let claimCurrent = true
        let taskFinished = false
        let readBeforeCompletion = false
        const requests: Array<[string, number]> = []
        const pollLatest = mock(async () => {
            if (!taskFinished) {
                readBeforeCompletion = true
            }
        })
        const refreshControllersRef = { current: new Set<AbortController>() }
        const waitForTask = (initial: QuotaRefreshTask, options: Parameters<typeof waitForQuotaRefreshTask>[1]) =>
            waitForQuotaRefreshTask(initial, {
                ...options,
                fetchTask: async taskId => {
                    requests.push([taskId, generation])
                    mounted.current = change !== 'unmounted'
                    claimCurrent = change !== 'stale'
                    taskFinished = requests.length > 1
                    return taskFinished ? createTask('succeeded', 'succeeded') : createTask('running', 'running')
                },
                wait: async () => {
                    if (change === 'new connection') {
                        generation = 2
                    }
                },
            })
        const refreshMany = sourceCallback<(names: string[]) => Promise<void>>(
            'components/credentials/hooks/useBackendQuotaRegistration.ts',
            'refreshMany',
            {
                apiClient: { getAuthGeneration: () => generation },
                normalizeAuthFileNames,
                captureQuotaRequestClaim: (connectionGeneration: number) => ({ connectionGeneration }),
                areQuotaSubjectsCurrent: (claim: { connectionGeneration: number }) =>
                    claimCurrent && claim.connectionGeneration === generation,
                mounted,
                quotaEnabled: false,
                refreshControllersRef,
                quotaApi: { refresh: async () => createTask('queued', 'queued') },
                metaRef: { current: {} },
                setMeta: mock(),
                refreshMetaKeysForIdentifiers: () => ['claude::credential.json'],
                refreshMetaKeysForTask: () => ['claude::credential.json'],
                markQuotaMetaLoading: (value: unknown) => value,
                applyQuotaRefreshTaskToMeta: (value: unknown) => value,
                waitForQuotaRefreshTask: waitForTask,
                QuotaRefreshTaskWaitCancelledError,
                pollLatest,
                i18n: { t: (key: string) => key },
                useNotificationStore: { getState: () => ({ addPersistentNotification: mock() }) },
            }
        )
        await refreshMany(['claude::credential.json'])
        const sameConnection = change !== 'new connection'
        expect(requests).toEqual(
            sameConnection
                ? [
                      ['task-1', 1],
                      ['task-1', 1],
                  ]
                : [['task-1', 1]]
        )
        expect(taskFinished).toBe(sameConnection)
        expect(readBeforeCompletion).toBe(change === 'current' || !sameConnection)
        expect(pollLatest).toHaveBeenCalledTimes(expectedReads)
        expect(refreshControllersRef.current.size).toBe(0)
    })
}

describe('quota refresh task API', () => {
    test('creates a task and preserves the caller abort signal', async () => {
        const originalPost = apiClient.post
        const controller = new AbortController()
        let capturedUrl = ''
        let capturedData: unknown
        let capturedSignal: AbortSignal | undefined
        apiClient.post = (async (url: string, data?: unknown, config?: { signal?: AbortSignal }) => {
            capturedUrl = url
            capturedData = data
            capturedSignal = config?.signal
            return createTask('queued', 'queued')
        }) as typeof apiClient.post
        try {
            const task = await quotaApi.refresh(['claude::credential.json'], { signal: controller.signal })
            expect(task.id).toBe('task-1')
            expect(capturedUrl).toBe('/quota/refresh')
            expect(capturedData).toEqual({ credentials: ['claude::credential.json'] })
            expect(capturedSignal).toBe(controller.signal)
        } finally {
            apiClient.post = originalPost
        }
    })

    test('uses the persistent task identity for reads and controls', async () => {
        const originalGet = apiClient.get
        const originalPost = apiClient.post
        const urls: string[] = []
        apiClient.get = (async (url: string) => {
            urls.push(`GET ${url}`)
            return createTask('running', 'running')
        }) as typeof apiClient.get
        apiClient.post = (async (url: string) => {
            urls.push(`POST ${url}`)
            return createTask('running', 'running')
        }) as typeof apiClient.post
        try {
            await quotaApi.getTask('task/id')
            await quotaApi.pauseTask('task/id')
            await quotaApi.resumeTask('task/id')
            await quotaApi.cancelTask('task/id')
        } finally {
            apiClient.get = originalGet
            apiClient.post = originalPost
        }

        expect(urls).toEqual([
            'GET /quota/refresh-tasks/task%2Fid',
            'POST /quota/refresh-tasks/task%2Fid/pause',
            'POST /quota/refresh-tasks/task%2Fid/resume',
            'POST /quota/refresh-tasks/task%2Fid/cancel',
        ])
    })
})

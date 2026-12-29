import {
    quotaApi,
    type QuotaRefreshTargetStatus,
    type QuotaRefreshTask,
    type QuotaRefreshTaskStatus,
} from '@/services/api/quota'

const terminalTaskStatuses = new Set<QuotaRefreshTaskStatus>([
    'succeeded',
    'failed',
    'cancelled',
    'inconclusive',
    'interrupted',
])

const terminalTargetStatuses = new Set<QuotaRefreshTargetStatus>([
    'succeeded',
    'failed',
    'skipped',
    'cancelled',
    'inconclusive',
    'interrupted',
])

const isQuotaRefreshTargetTerminal = (status: QuotaRefreshTargetStatus): boolean => terminalTargetStatuses.has(status)

export const isQuotaRefreshTaskTerminal = (task: QuotaRefreshTask): boolean =>
    terminalTaskStatuses.has(task.status) && task.targets.every(target => isQuotaRefreshTargetTerminal(target.status))

export function quotaRefreshSkipKey(reason?: string) {
    switch (reason) {
        case 'credential not found':
            return 'quota_tools.skip_missing'
        case 'disabled':
        case 'banned':
        case 'quota_exceeded':
        case 'credential_restricted':
        case 'rate_limited':
        case 'access_denied':
        case 'unauthorized':
            return `quota_tools.skip_${reason}`
        default:
            return 'quota_tools.skip_restricted'
    }
}

export class QuotaRefreshTaskWaitCancelledError extends Error {
    constructor() {
        super('quota refresh task wait cancelled')
        this.name = 'QuotaRefreshTaskWaitCancelledError'
    }
}

export class QuotaRefreshTaskWaitTimeoutError extends Error {
    readonly taskId: string

    constructor(taskId: string) {
        super(`quota refresh task ${taskId} did not reach a terminal state before timeout`)
        this.name = 'QuotaRefreshTaskWaitTimeoutError'
        this.taskId = taskId
    }
}

type QuotaRefreshTaskRequest = (taskId: string, options?: { signal?: AbortSignal }) => Promise<QuotaRefreshTask>

type WaitForQuotaRefreshTaskOptions = {
    signal?: AbortSignal
    timeoutMs?: number
    pollIntervalMs?: number
    fetchTask?: QuotaRefreshTaskRequest
    isCurrent?: () => boolean
    onProgress?: () => Promise<void>
    now?: () => number
    wait?: (milliseconds: number, signal?: AbortSignal) => Promise<void>
}

const throwIfWaitCancelled = ({ signal, isCurrent }: WaitForQuotaRefreshTaskOptions): void => {
    if (signal?.aborted || isCurrent?.() === false) {
        throw new QuotaRefreshTaskWaitCancelledError()
    }
}

const waitForDelay = (milliseconds: number, signal?: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(new QuotaRefreshTaskWaitCancelledError())
            return
        }
        const timeoutId = globalThis.setTimeout(() => {
            signal?.removeEventListener('abort', handleAbort)
            resolve()
        }, milliseconds)
        const handleAbort = () => {
            globalThis.clearTimeout(timeoutId)
            reject(new QuotaRefreshTaskWaitCancelledError())
        }
        signal?.addEventListener('abort', handleAbort, { once: true })
    })

export async function waitForQuotaRefreshTask(
    initialTask: QuotaRefreshTask,
    options: WaitForQuotaRefreshTaskOptions = {}
): Promise<QuotaRefreshTask> {
    const fetchTask = options.fetchTask ?? quotaApi.getTask
    const now = options.now ?? Date.now
    const wait = options.wait ?? waitForDelay
    const timeoutMs = options.timeoutMs ?? 10 * 60 * 1000
    const pollIntervalMs = options.pollIntervalMs ?? 1000
    let startedAt = now()
    let task = initialTask

    while (true) {
        throwIfWaitCancelled(options)
        if (isQuotaRefreshTaskTerminal(task)) {
            return task
        }
        if (typeof document !== 'undefined' && document.hidden) {
            const hiddenAt = now()
            await wait(pollIntervalMs, options.signal)
            startedAt += now() - hiddenAt
            continue
        }
        if (now() - startedAt >= timeoutMs) {
            throw new QuotaRefreshTaskWaitTimeoutError(task.id)
        }
        try {
            task = await fetchTask(task.id, { signal: options.signal })
        } catch (error) {
            throwIfWaitCancelled(options)
            throw error
        }
        throwIfWaitCancelled(options)
        if (isQuotaRefreshTaskTerminal(task)) {
            return task
        }
        await options.onProgress?.()
        throwIfWaitCancelled(options)
        try {
            await wait(pollIntervalMs, options.signal)
        } catch (error) {
            throwIfWaitCancelled(options)
            throw error
        }
    }
}

import {
    applyAuthFileMutation,
    type AuthFileMutation,
    authFileMutationNames,
    authFileMutationQuotaKeys,
    authFileSelectionKey,
    createLatestCredentialsRequestTracker,
    selectedPhysicalFileNames,
} from '@/components/credentials/credentialsDataLifecycle'
import { apiClient } from '@/services/api/client'
import { useQuotaStore } from '@/stores/useQuotaStore'
import { quotaCredentialKey } from '@/utils/quota/credentialKey'
import { describe, expect, mock, spyOn, test } from 'bun:test'
import { sourceCallback, sourceInitializer } from './sourceCallbacks'

const vendorFile = 'components/credentials/hooks/useVendorActions.ts'
const pageFile = 'pages/CredentialsPage.tsx'
const fixture = { name: 'fixture.json', authIndex: 'fixture-auth' }
const success = { files: [fixture.name], deleted: 1, failed: [], downloaded: [fixture.name] }
type Confirmation = { onConfirm: () => Promise<void> }
type BatchSetter = number | null | ((previous: number | null) => number | null)

function context() {
    const generation = spyOn(apiClient, 'getAuthGeneration').mockReturnValue(1)
    const confirmation = { current: null as Confirmation | null }
    const batch = { current: null as number | null }
    const scope = {
        apiClient,
        batchBusy: false,
        selectedVisibleCount: 1,
        authFiles: [fixture],
        googleUltraAvailable: false,
        useQuotaStore: { getState: () => ({ kimiQuota: {} }) },
        selectedVisibleAuthFiles: [fixture],
        selectedVisibleKeys: new Set(['fixture-key']),
        // noinspection JSUnusedGlobalSymbols
        selectedPhysicalFileNames: () => [fixture.name],
        authFileRefreshIdentifiers: () => ({
            identifiers: ['fixture-key'],
            skippedDisabled: 0,
            skippedUnsupported: 0,
            skippedAmbiguous: 0,
        }),
        t: (key: string) => key,
        showConfirmation: (value: Confirmation) => {
            confirmation.current = value
        },
        showNotification: mock<(message: string, type?: string) => void>(() => {}),
        completeMutation: mock(async () => {}),
        refresh: mock(async () => {}),
        onRefresh: mock(async () => {}),
        refreshCredentialInsights: mock(async () => {}),
        markRefreshed: mock(() => {}),
        setSelectedItems: mock(() => {}),
        setBatchGeneration: (value: BatchSetter) => {
            batch.current = typeof value === 'function' ? value(batch.current) : value
        },
    }
    const confirm = () => {
        if (!confirmation.current) {
            throw new Error('missing credential confirmation')
        }
        return confirmation.current.onConfirm()
    }
    return { scope, generation, batch, confirm, restore: () => generation.mockRestore() }
}

const confirmedActions = ['deleteAuthFile', 'deleteApiKey', 'handleBatchDelete'] as const
const mutations = ['uploadAuthFile', ...confirmedActions] as const

function invoke(
    action: (typeof mutations)[number],
    scope: Record<string, unknown>,
    confirm: () => Promise<void>
): Promise<void> {
    if (action === 'uploadAuthFile') {
        return sourceCallback<(file: File) => Promise<void>>(
            vendorFile,
            action,
            scope
        )(new File(['{}'], fixture.name, { type: 'application/json' }))
    }
    if (action === 'handleBatchDelete') {
        sourceCallback<() => void>(pageFile, action, scope)()
    } else {
        sourceCallback<(name: string) => void>(vendorFile, action, scope)(fixture.name)
    }
    return confirm()
}

function mutationScope(action: (typeof mutations)[number], request: () => Promise<unknown>) {
    return {
        authFilesApi: { upload: request, deleteFile: request, deleteFiles: request },
        // noinspection JSUnusedGlobalSymbols
        withAuthFileUploadLock: async (work: () => Promise<unknown>) => ({ started: true, value: await work() }),
        API_KEY_DELETERS: { codex: request },
        DELETE_CONFIRM_KEYS: {},
        vendorId: 'codex',
        action,
    }
}

describe('credential mutation connection ownership', () => {
    for (const action of confirmedActions) {
        test(`${action} rejects a confirmation retained across A-B-A connections`, async () => {
            const current = context()
            const request = mock(async () => success)
            const scope = { ...current.scope, ...mutationScope(action, request) }
            try {
                if (action === 'handleBatchDelete') {
                    sourceCallback<() => void>(pageFile, action, scope)()
                } else {
                    sourceCallback<(name: string) => void>(vendorFile, action, scope)(fixture.name)
                }
                current.generation.mockReturnValue(3)
                await expect(current.confirm()).rejects.toThrow('common.connection_changed')
                expect(request).not.toHaveBeenCalled()
                expect(current.scope.completeMutation).not.toHaveBeenCalled()
                expect(current.scope.showNotification).not.toHaveBeenCalled()
            } finally {
                current.restore()
            }
        })

        test(`${action} displays the current rejection without announcing a deletion`, async () => {
            const current = context()
            const request = mock(async () => {
                throw new Error('Synthetic delete rejected')
            })
            try {
                await expect(
                    invoke(action, { ...current.scope, ...mutationScope(action, request) }, current.confirm)
                ).rejects.toThrow('Synthetic delete rejected')
                expect(current.scope.showNotification).toHaveBeenCalledWith('Synthetic delete rejected', 'error')
                expect(current.scope.showNotification).toHaveBeenCalledTimes(1)
                expect(current.scope.completeMutation).not.toHaveBeenCalled()
                expect(current.scope.onRefresh).not.toHaveBeenCalled()
            } finally {
                current.restore()
            }
        })
    }

    for (const action of mutations) {
        for (const outcome of ['success', 'failure'] as const) {
            test(`${action} does not publish an old ${outcome} into a new connection`, async () => {
                const current = context()
                const response = Promise.withResolvers<unknown>()
                const request = mock(() => response.promise)
                try {
                    const pending = invoke(
                        action,
                        { ...current.scope, ...mutationScope(action, request) },
                        current.confirm
                    )
                    const settled = pending.catch(() => {})
                    expect(request).toHaveBeenCalledTimes(1)
                    current.generation.mockReturnValue(3)
                    current.batch.current = 3
                    if (outcome === 'success') {
                        response.resolve(success)
                    } else {
                        response.reject(new Error('synthetic old credential failure'))
                    }
                    await settled
                    expect(current.scope.completeMutation).not.toHaveBeenCalled()
                    expect(current.scope.showNotification).not.toHaveBeenCalled()
                    expect(current.scope.onRefresh).not.toHaveBeenCalled()
                    expect(current.scope.setSelectedItems).not.toHaveBeenCalled()
                    expect(current.scope.markRefreshed).not.toHaveBeenCalled()
                    expect(current.batch.current).toBe(3)
                } finally {
                    response.resolve(success)
                    current.restore()
                }
            })
        }

        test(`${action} still publishes a successful current mutation`, async () => {
            const current = context()
            const request = mock(async () => success)
            try {
                await invoke(action, { ...current.scope, ...mutationScope(action, request) }, current.confirm)
                expect(request).toHaveBeenCalledTimes(1)
                expect(current.scope.showNotification).toHaveBeenCalledWith(expect.any(String), 'success')
                if (action === 'deleteApiKey') {
                    expect(current.scope.onRefresh).toHaveBeenCalledTimes(1)
                } else if (action === 'handleBatchDelete') {
                    expect(current.scope.completeMutation).toHaveBeenCalledWith(
                        { kind: 'delete', names: [fixture.name] },
                        expect.any(Function)
                    )
                } else {
                    expect(current.scope.completeMutation).toHaveBeenCalledWith({
                        kind: action === 'uploadAuthFile' ? 'upload' : 'delete',
                        names: [fixture.name],
                    })
                }
                expect(current.batch.current).toBeNull()
            } finally {
                current.restore()
            }
        })

        test(`${action} does not announce success after its reload changes connections`, async () => {
            const current = context()
            const request = mock(async () => success)
            const changeConnection = mock(async () => current.generation.mockReturnValue(3))
            try {
                await invoke(
                    action,
                    {
                        ...current.scope,
                        ...mutationScope(action, request),
                        completeMutation: changeConnection,
                        onRefresh: changeConnection,
                    },
                    current.confirm
                )
                expect(changeConnection).toHaveBeenCalledTimes(1)
                expect(current.scope.showNotification).not.toHaveBeenCalled()
                expect(current.scope.markRefreshed).not.toHaveBeenCalled()
            } finally {
                current.restore()
            }
        })
    }

    test('a partial batch deletion updates only confirmed files and keeps the failed selection', async () => {
        const current = context()
        const removed = { ...fixture, type: 'codex' }
        const remaining = { name: 'remaining.json', authIndex: 'retained-auth', type: 'codex' }
        const hiddenSelection = authFileSelectionKey({ name: 'other.json' })
        const files = [removed, remaining]
        const selectedVisibleKeys = new Set(files.map(authFileSelectionKey))
        let selectedItems = new Set([...selectedVisibleKeys, hiddenSelection])
        const request = mock(async () => ({
            status: 'partial',
            deleted: 1,
            files: [removed.name],
            failed: [{ name: remaining.name, error: 'synthetic deletion failed' }],
        }))
        const loadAll = mock(async () => {})
        const setAuthFiles = mock()
        const invalidateAuthFileDerivedCaches = mock()
        const completeMutation = sourceCallback<(mutation: AuthFileMutation) => Promise<void>>(
            'components/credentials/hooks/useCredentialsData.ts',
            'completeMutation',
            {
                requestTrackerRef: { current: createLatestCredentialsRequestTracker() },
                authFilesRef: { current: files },
                applyAuthFileMutation,
                authFileMutationNames,
                authFileMutationQuotaKeys,
                invalidateAuthFileDerivedCaches,
                useQuotaStore,
                setAuthFiles,
                setSummaryCount: mock(),
                setLoading: mock(),
                setRefreshing: mock(),
                loadAll,
            }
        )
        try {
            await invoke(
                'handleBatchDelete',
                {
                    ...current.scope,
                    ...mutationScope('handleBatchDelete', request),
                    authFiles: files,
                    selectedVisibleCount: 2,
                    selectedVisibleKeys,
                    selectedPhysicalFileNames,
                    authFileSelectionKey,
                    completeMutation,
                    setSelectedItems: (update: (previous: Set<string>) => Set<string>) => {
                        selectedItems = update(selectedItems)
                    },
                    t: (key: string, counts?: { success?: number; failed?: number }) =>
                        counts?.success === undefined ? key : `${key} (${counts.success}/${counts.failed})`,
                },
                current.confirm
            )
            expect(request).toHaveBeenCalledTimes(1)
            expect(request).toHaveBeenCalledWith([removed.name, remaining.name])
            expect(selectedItems).toEqual(new Set([authFileSelectionKey(remaining), hiddenSelection]))
            expect(setAuthFiles).toHaveBeenCalledWith([remaining])
            expect(invalidateAuthFileDerivedCaches.mock.calls).toEqual([
                [[removed.name], [quotaCredentialKey(removed.type, removed.name, removed.authIndex)]],
            ])
            expect(loadAll).toHaveBeenCalledTimes(1)
            expect(current.scope.markRefreshed).toHaveBeenCalledTimes(1)
            expect(current.scope.showNotification.mock.calls).toEqual([
                [`auth_files.delete_filtered_partial (1/1): ${remaining.name}: synthetic deletion failed`, 'warning'],
            ])
            expect(current.batch.current).toBeNull()
        } finally {
            current.restore()
        }
    })

    for (const action of ['handleBatchDownload', 'handleBatchRefresh'] as const) {
        for (const outcome of ['success', 'failure'] as const) {
            test(`${action} keeps new connection state after an old ${outcome}`, async () => {
                const current = context()
                const response = Promise.withResolvers<unknown>()
                const request = mock(() => response.promise)
                const scope = {
                    ...current.scope,
                    downloadAuthFilesBatch: request,
                    authFilesApi: { download: mock() },
                    quotaScheduler: { refreshMany: request },
                }
                try {
                    const pending = sourceCallback<() => Promise<void>>(pageFile, action, scope)()
                    const settled = pending.catch(() => {})
                    current.generation.mockReturnValue(3)
                    current.batch.current = 3
                    if (outcome === 'success') {
                        response.resolve(success)
                    } else {
                        response.reject(new Error('synthetic old batch failure'))
                    }
                    await settled
                    expect(request).toHaveBeenCalledTimes(1)
                    expect(current.scope.refresh).not.toHaveBeenCalled()
                    expect(current.scope.markRefreshed).not.toHaveBeenCalled()
                    expect(current.scope.showNotification).not.toHaveBeenCalled()
                    expect(current.batch.current).toBe(3)
                } finally {
                    response.resolve(success)
                    current.restore()
                }
            })
        }
    }

    test('batch pending state belongs to its connection generation', () => {
        const current = context()
        try {
            for (const [active, pending, expected] of [
                [1, 1, true],
                [3, 1, false],
                [3, 3, true],
                [3, null, false],
            ] as const) {
                current.generation.mockReturnValue(active)
                expect(
                    sourceInitializer<boolean>(pageFile, 'batchBusy', {
                        apiClient,
                        batchGeneration: pending,
                    })
                ).toBe(expected)
            }
        } finally {
            current.restore()
        }
    })

    test('credential reload does not mark a new connection as refreshed', async () => {
        const current = context()
        const response = Promise.withResolvers<void>()
        try {
            const pending = sourceCallback<(names: string[]) => Promise<void>>(pageFile, 'handleCredentialsChanged', {
                ...current.scope,
                completeMutation: () => response.promise,
            })([fixture.name])
            current.generation.mockReturnValue(3)
            response.resolve()
            await pending
            expect(current.scope.markRefreshed).not.toHaveBeenCalled()
        } finally {
            response.resolve()
            current.restore()
        }
    })

    test('unmount cancels the queued initial credentials load before it starts', () => {
        const queued: Array<() => void> = []
        const refreshAutomatically = mock()
        const tracker = { invalidate: mock() }
        const aliasRequests = { current: { invalidate: mock() } }
        const credentialInsightsTrackerRef = { current: { invalidate: mock() } }
        const cleanup = sourceCallback<() => () => void>(
            'pages/CredentialsPage.tsx',
            'useEffect',
            {
                refreshAutomatically,
                aliasRequests,
                credentialInsightsTrackerRef,
                queueMicrotask: (work: () => void) => queued.push(work),
            },
            'refreshAutomatically()'
        )()
        const cleanupFiles = sourceCallback<() => () => void>(
            'components/credentials/hooks/useCredentialsData.ts',
            'useEffect',
            { requestTrackerRef: { current: tracker } },
            'requestTracker.invalidate()'
        )()
        cleanup()
        cleanupFiles()
        queued.forEach(work => work())
        expect(tracker.invalidate).toHaveBeenCalledTimes(1)
        expect(aliasRequests.current.invalidate).toHaveBeenCalledTimes(1)
        expect(credentialInsightsTrackerRef.current.invalidate).toHaveBeenCalledTimes(1)
        expect(refreshAutomatically).not.toHaveBeenCalled()
    })
})

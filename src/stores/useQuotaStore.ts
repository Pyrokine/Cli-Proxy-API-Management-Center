/**
 * Quota cache that survives route switches.
 */

import type { PluginQuotaResult } from '@/components/credentials/pluginQuota'
import type {
    AntigravityQuotaState,
    ClaudeQuotaState,
    CodexQuotaState,
    CopilotQuotaState,
    DevinQuotaState,
    GeminiCliQuotaState,
    GoogleUltraQuotaState,
    KimiQuotaState,
    MetaQuotaState,
    QuotaCacheMetadata,
    XaiQuotaState,
} from '@/types'
import { create } from 'zustand'

interface QuotaSubjectVersion {
    localGeneration: number
    backendGeneration: number
    backendStateRevision: number
    minimumBackendGeneration: number
    tombstone: boolean
}

interface QuotaRequestClaim {
    connectionGeneration: number
    cacheGeneration: number
    subjectGenerations: Record<string, number>
}

type QuotaSnapshotCommitResult =
    'committed' | 'stale_request' | 'stale_subject' | 'invalid_backend_version' | 'older_backend_version'

export const quotaRequestClaimSignature = (claim: QuotaRequestClaim): string =>
    JSON.stringify([
        claim.connectionGeneration,
        claim.cacheGeneration,
        Object.entries(claim.subjectGenerations).sort(([left], [right]) => left.localeCompare(right)),
    ])

export type QuotaCachePayload =
    | { provider: 'antigravity'; value: AntigravityQuotaState }
    | { provider: 'claude'; value: ClaudeQuotaState }
    | { provider: 'codex'; value: CodexQuotaState }
    | { provider: 'copilot'; value: CopilotQuotaState }
    | { provider: 'devin'; value: DevinQuotaState }
    | { provider: 'google-ultra'; value: GoogleUltraQuotaState }
    | { provider: 'gemini-cli'; value: GeminiCliQuotaState }
    | { provider: 'kimi'; value: KimiQuotaState }
    | { provider: 'meta'; value: MetaQuotaState }
    | { provider: 'xai'; value: XaiQuotaState }

interface QuotaSnapshotCommit {
    key: string
    metadata: QuotaCacheMetadata
    payload?: QuotaCachePayload
    clearData?: boolean
    failure?: string
}

interface QuotaStoreState {
    cacheGeneration: number
    quotaReadFailed: boolean
    subjectVersions: Record<string, QuotaSubjectVersion>
    quotaMetadata: Record<string, QuotaCacheMetadata>
    antigravityQuota: Record<string, AntigravityQuotaState>
    claudeQuota: Record<string, ClaudeQuotaState>
    codexQuota: Record<string, CodexQuotaState>
    copilotQuota: Record<string, CopilotQuotaState>
    devinQuota: Record<string, DevinQuotaState>
    googleUltraQuota: Record<string, GoogleUltraQuotaState>
    geminiCliQuota: Record<string, GeminiCliQuotaState>
    kimiQuota: Record<string, KimiQuotaState>
    metaQuota: Record<string, MetaQuotaState>
    xaiQuota: Record<string, XaiQuotaState>
    pluginQuota: Record<string, Record<string, PluginQuotaResult>>
    advanceQuotaSubjects: (keys: string[]) => void
    clearQuotaSubjects: (keys: string[]) => void
    clearQuotaCache: () => void
}

const emptySubjectVersion = (): QuotaSubjectVersion => ({
    localGeneration: 0,
    backendGeneration: 0,
    backendStateRevision: 0,
    minimumBackendGeneration: 0,
    tombstone: false,
})

const withoutKeys = <T>(cache: Record<string, T>, keys: Set<string>): Record<string, T> => {
    let next: Record<string, T> | null = null
    for (const key of keys) {
        if (key in cache) {
            next ??= { ...cache }
            delete next[key]
        }
    }
    return next ?? cache
}

const quotaDataKeys = (state: QuotaStoreState): Set<string> =>
    new Set([
        ...Object.keys(state.quotaMetadata),
        ...Object.keys(state.subjectVersions),
        ...Object.keys(state.antigravityQuota),
        ...Object.keys(state.claudeQuota),
        ...Object.keys(state.codexQuota),
        ...Object.keys(state.copilotQuota),
        ...Object.keys(state.devinQuota),
        ...Object.keys(state.googleUltraQuota),
        ...Object.keys(state.geminiCliQuota),
        ...Object.keys(state.kimiQuota),
        ...Object.keys(state.metaQuota),
        ...Object.keys(state.xaiQuota),
        ...Object.keys(state.pluginQuota),
    ])

const withoutQuotaData = (state: QuotaStoreState, keys: Set<string>) => ({
    antigravityQuota: withoutKeys(state.antigravityQuota, keys),
    claudeQuota: withoutKeys(state.claudeQuota, keys),
    codexQuota: withoutKeys(state.codexQuota, keys),
    copilotQuota: withoutKeys(state.copilotQuota, keys),
    devinQuota: withoutKeys(state.devinQuota, keys),
    googleUltraQuota: withoutKeys(state.googleUltraQuota, keys),
    geminiCliQuota: withoutKeys(state.geminiCliQuota, keys),
    kimiQuota: withoutKeys(state.kimiQuota, keys),
    metaQuota: withoutKeys(state.metaQuota, keys),
    xaiQuota: withoutKeys(state.xaiQuota, keys),
    pluginQuota: withoutKeys(state.pluginQuota, keys),
})

const invalidateQuotaSubjects = (state: QuotaStoreState, keys: Set<string>): Partial<QuotaStoreState> => {
    const subjectVersions = { ...state.subjectVersions }
    for (const key of keys) {
        const current = subjectVersions[key] ?? emptySubjectVersion()
        subjectVersions[key] = {
            ...current,
            localGeneration: current.localGeneration + 1,
            minimumBackendGeneration: current.tombstone
                ? current.minimumBackendGeneration
                : Math.max(current.minimumBackendGeneration, current.backendGeneration + 1),
            tombstone: true,
        }
    }
    return {
        subjectVersions,
        quotaMetadata: withoutKeys(state.quotaMetadata, keys),
        ...withoutQuotaData(state, keys),
    }
}

export const useQuotaStore = create<QuotaStoreState>(set => ({
    cacheGeneration: 0,
    quotaReadFailed: false,
    subjectVersions: {},
    quotaMetadata: {},
    antigravityQuota: {},
    claudeQuota: {},
    codexQuota: {},
    copilotQuota: {},
    devinQuota: {},
    googleUltraQuota: {},
    geminiCliQuota: {},
    kimiQuota: {},
    metaQuota: {},
    xaiQuota: {},
    pluginQuota: {},
    advanceQuotaSubjects: keys => {
        const normalized = new Set(keys.map(key => key.trim()).filter(Boolean))
        if (normalized.size === 0) {
            return
        }
        set(state => {
            const subjectVersions = { ...state.subjectVersions }
            for (const key of normalized) {
                const current = subjectVersions[key] ?? emptySubjectVersion()
                subjectVersions[key] = { ...current, localGeneration: current.localGeneration + 1 }
            }
            return { subjectVersions }
        })
    },
    clearQuotaSubjects: keys => {
        const normalized = new Set(keys.map(key => key.trim()).filter(Boolean))
        if (normalized.size === 0) {
            return
        }
        set(state => invalidateQuotaSubjects(state, normalized))
    },
    clearQuotaCache: () =>
        set(state => ({
            cacheGeneration: state.cacheGeneration + 1,
            quotaReadFailed: false,
            subjectVersions: {},
            quotaMetadata: {},
            antigravityQuota: {},
            claudeQuota: {},
            codexQuota: {},
            copilotQuota: {},
            devinQuota: {},
            googleUltraQuota: {},
            geminiCliQuota: {},
            kimiQuota: {},
            metaQuota: {},
            xaiQuota: {},
            pluginQuota: {},
        })),
}))

export const captureQuotaRequestClaim = (connectionGeneration: number): QuotaRequestClaim => {
    const state = useQuotaStore.getState()
    const subjectGenerations: Record<string, number> = {}
    for (const key of quotaDataKeys(state)) {
        subjectGenerations[key] = state.subjectVersions[key]?.localGeneration ?? 0
    }
    return {
        connectionGeneration,
        cacheGeneration: state.cacheGeneration,
        subjectGenerations,
    }
}

export const isQuotaRequestCurrent = (claim: QuotaRequestClaim, connectionGeneration: number): boolean => {
    const state = useQuotaStore.getState()
    return claim.connectionGeneration === connectionGeneration && claim.cacheGeneration === state.cacheGeneration
}

export const areQuotaSubjectsCurrent = (
    claim: QuotaRequestClaim,
    connectionGeneration: number,
    keys: Iterable<string>
): boolean => {
    if (!isQuotaRequestCurrent(claim, connectionGeneration)) {
        return false
    }
    const state = useQuotaStore.getState()
    for (const key of keys) {
        const current = state.subjectVersions[key]?.localGeneration ?? 0
        if (current !== (claim.subjectGenerations[key] ?? 0)) {
            return false
        }
    }
    return true
}

const hasQuotaData = (state: QuotaStoreState, key: string): boolean =>
    [
        state.antigravityQuota,
        state.claudeQuota,
        state.codexQuota,
        state.copilotQuota,
        state.devinQuota,
        state.googleUltraQuota,
        state.geminiCliQuota,
        state.kimiQuota,
        state.metaQuota,
        state.xaiQuota,
        state.pluginQuota,
    ].some(cache => key in cache)

function replaceQuotaData(state: QuotaStoreState, key: string, payload?: QuotaCachePayload) {
    const next = withoutQuotaData(state, new Set([key]))
    switch (payload?.provider) {
        case 'antigravity':
            next.antigravityQuota = { ...next.antigravityQuota, [key]: payload.value }
            break
        case 'claude':
            next.claudeQuota = { ...next.claudeQuota, [key]: payload.value }
            break
        case 'codex':
            next.codexQuota = { ...next.codexQuota, [key]: payload.value }
            break
        case 'copilot':
            next.copilotQuota = { ...next.copilotQuota, [key]: payload.value }
            break
        case 'devin':
            next.devinQuota = { ...next.devinQuota, [key]: payload.value }
            break
        case 'google-ultra':
            next.googleUltraQuota = { ...next.googleUltraQuota, [key]: payload.value }
            break
        case 'gemini-cli':
            next.geminiCliQuota = { ...next.geminiCliQuota, [key]: payload.value }
            break
        case 'kimi':
            next.kimiQuota = { ...next.kimiQuota, [key]: payload.value }
            break
        case 'meta':
            next.metaQuota = { ...next.metaQuota, [key]: payload.value }
            break
        case 'xai':
            next.xaiQuota = { ...next.xaiQuota, [key]: payload.value }
            break
    }
    return next
}

export const commitQuotaSnapshot = (
    claim: QuotaRequestClaim,
    connectionGeneration: number,
    snapshot: QuotaSnapshotCommit
): QuotaSnapshotCommitResult => {
    let result: QuotaSnapshotCommitResult = 'stale_request'
    useQuotaStore.setState(state => {
        if (!isQuotaRequestCurrent(claim, connectionGeneration)) {
            return state
        }
        const current = state.subjectVersions[snapshot.key] ?? emptySubjectVersion()
        const expectedLocalGeneration = claim.subjectGenerations[snapshot.key] ?? 0
        if (current.localGeneration !== expectedLocalGeneration) {
            result = 'stale_subject'
            return state
        }
        const { backendGeneration, backendStateRevision } = snapshot.metadata
        const validBackendVersion = [backendGeneration, backendStateRevision].every(
            value => Number.isSafeInteger(value) && value > 0
        )
        if (!validBackendVersion) {
            result = 'invalid_backend_version'
            return state
        }
        const oldestGeneration = Math.max(current.minimumBackendGeneration, current.backendGeneration)
        const olderRevision =
            backendGeneration === current.backendGeneration && backendStateRevision < current.backendStateRevision
        if (backendGeneration < oldestGeneration || olderRevision) {
            result = 'older_backend_version'
            return state
        }

        const bindingChanged = backendGeneration > current.backendGeneration
        const lastKnownGood =
            !bindingChanged &&
            (hasQuotaData(state, snapshot.key) || (state.quotaMetadata[snapshot.key]?.successfulEmpty ?? false))
        const knownMetadata = lastKnownGood ? state.quotaMetadata[snapshot.key] : undefined
        const failureFreshness = lastKnownGood ? 'stale' : 'outdated'
        const metadata: QuotaCacheMetadata = snapshot.failure
            ? {
                  ...(knownMetadata ?? snapshot.metadata),
                  fileName: snapshot.metadata.fileName,
                  type: snapshot.metadata.type,
                  backendGeneration,
                  backendStateRevision,
                  status: 'error',
                  freshness: failureFreshness,
                  lastError: snapshot.failure,
                  lastErrorAt: snapshot.metadata.fetchedAt ?? snapshot.metadata.lastErrorAt,
                  antigravityVerification: snapshot.metadata.antigravityVerification,
                  fetchedAt: snapshot.metadata.fetchedAt,
                  retryAt: snapshot.metadata.retryAt,
                  lastRefreshAt: snapshot.metadata.lastRefreshAt,
                  nextRefreshAt: snapshot.metadata.nextRefreshAt,
              }
            : snapshot.metadata
        const replaceData = bindingChanged || snapshot.clearData === true || snapshot.payload !== undefined
        result = 'committed'
        return {
            subjectVersions: {
                ...state.subjectVersions,
                [snapshot.key]: {
                    localGeneration: current.localGeneration,
                    backendGeneration,
                    backendStateRevision,
                    minimumBackendGeneration: Math.max(current.minimumBackendGeneration, backendGeneration),
                    tombstone: false,
                },
            },
            quotaMetadata: { ...state.quotaMetadata, [snapshot.key]: metadata },
            ...(replaceData && replaceQuotaData(state, snapshot.key, snapshot.payload)),
        }
    })
    return result
}

export const markQuotaSnapshotRejected = (
    claim: QuotaRequestClaim,
    connectionGeneration: number,
    snapshot: QuotaSnapshotCommit,
    error: string,
    failedAt: string
): boolean => {
    let changed = false
    useQuotaStore.setState(state => {
        if (!isQuotaRequestCurrent(claim, connectionGeneration)) {
            return state
        }
        const current = state.subjectVersions[snapshot.key] ?? emptySubjectVersion()
        const expectedLocalGeneration = claim.subjectGenerations[snapshot.key] ?? 0
        if (current.localGeneration !== expectedLocalGeneration || current.tombstone) {
            return state
        }
        const previous = state.quotaMetadata[snapshot.key]
        const lastKnownGood = hasQuotaData(state, snapshot.key) || (previous?.successfulEmpty ?? false)
        changed = true
        return {
            quotaMetadata: {
                ...state.quotaMetadata,
                [snapshot.key]: {
                    ...(previous ?? snapshot.metadata),
                    status: 'error',
                    freshness: lastKnownGood ? 'stale' : 'outdated',
                    lastError: error,
                    lastErrorAt: failedAt,
                    antigravityVerification: previous?.antigravityVerification,
                },
            },
        }
    })
    return changed
}

function markQuotaFailures(
    claim: QuotaRequestClaim,
    connectionGeneration: number,
    error: string,
    failedAt: string,
    seenKeys?: Set<string>
): boolean {
    let changed = false
    useQuotaStore.setState(state => {
        if (!isQuotaRequestCurrent(claim, connectionGeneration)) {
            return state
        }
        const quotaMetadata = { ...state.quotaMetadata }
        for (const [key, localGeneration] of Object.entries(claim.subjectGenerations)) {
            const current = state.subjectVersions[key] ?? emptySubjectVersion()
            const metadata = quotaMetadata[key]
            const active = current.localGeneration === localGeneration && !current.tombstone
            if (!active || !metadata || seenKeys?.has(key)) {
                continue
            }
            const lastKnownGood = hasQuotaData(state, key) || metadata.successfulEmpty
            quotaMetadata[key] = {
                ...metadata,
                status: 'error',
                freshness: lastKnownGood ? 'stale' : 'outdated',
                lastError: error,
                lastErrorAt: failedAt,
                antigravityVerification: undefined,
            }
            changed = true
        }
        const quotaReadFailed = seenKeys === undefined
        if (changed) {
            return { quotaMetadata, quotaReadFailed }
        }
        changed = quotaReadFailed !== state.quotaReadFailed
        return changed ? { quotaReadFailed } : state
    })
    return changed
}

export const markQuotaRequestFailed = (
    claim: QuotaRequestClaim,
    connectionGeneration: number,
    error: string,
    failedAt: string
): boolean => {
    return markQuotaFailures(claim, connectionGeneration, error, failedAt)
}

export const reconcileQuotaSubjects = (
    claim: QuotaRequestClaim,
    connectionGeneration: number,
    seenKeys: Set<string>,
    omittedAt = new Date().toISOString()
): boolean => {
    return markQuotaFailures(
        claim,
        connectionGeneration,
        'Quota status response omitted this credential',
        omittedAt,
        seenKeys
    )
}

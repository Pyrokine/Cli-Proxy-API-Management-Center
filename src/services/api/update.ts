/**
 * Update API — trigger and monitor CPA backend self-update.
 */

import i18n from '@/i18n'
import type { ManagementMutationReceipt } from '@/types/api'
import { apiClient, MUTATION_TARGET_REACHED } from './client'

export interface UpdateStatus {
    status: 'idle' | 'downloading' | 'verifying' | 'draining' | 'replacing' | 'done' | 'error'
    message: string
    target_version: string
    percent: number
    current_version: string
    attempt_id?: string
    guard_phase?: string
    result_code?: string
    state_available?: boolean
}

export interface InFlightSnapshot {
    count: number
    longestMs: number | null
    providers: [string, number][]
}

function readInFlightSnapshot(data: unknown, observedAt: number): InFlightSnapshot | null {
    if (!data || typeof data !== 'object') {
        return null
    }
    const {
        observable,
        in_flight: count,
        by_provider: providers,
        oldest_started_at: oldest,
    } = data as Record<string, unknown>
    if (observable !== true || typeof count !== 'number') {
        return null
    }
    if (!Number.isSafeInteger(count) || count < 0) {
        return null
    }
    if (!providers || typeof providers !== 'object' || Array.isArray(providers)) {
        return null
    }
    const entries = Object.entries(providers)
    if (
        entries.some(([, n]) => !Number.isSafeInteger(n) || n <= 0) ||
        entries.reduce((sum, [, n]) => sum + n, 0) !== count
    ) {
        return null
    }
    // HTTP Date 只精确到秒，同一秒开始的请求可比响应头时间晚不到 1 秒
    const httpDatePrecisionMs = 1_000
    const started = typeof oldest === 'string' && /^\d{4}-\d\d-\d\dT/.test(oldest) ? Date.parse(oldest) : NaN
    const elapsed = observedAt - started
    return {
        count,
        longestMs: count > 0 && started > 0 && elapsed > -httpDatePrecisionMs ? Math.max(0, elapsed) : null,
        providers: entries,
    }
}

export interface UpdateCompatibilityUsage {
    configured_data_dir?: string
    resolved_data_dir?: string
    db_path?: string
    db_exists: boolean
    persister_ready: boolean
    db_size_bytes: number
    schema_version?: string
    migrated_from?: string
    migrated_at?: string
}

export interface UpdateCompatibility {
    current_version: string
    target_version: string
    min_panel_version: string
    requires_restart: boolean
    compatible: boolean
    supports_client_attempt_id?: boolean
    warnings?: string[]
    usage: UpdateCompatibilityUsage
}

export interface PanelUpdateState {
    installed: boolean
    digest: string
    target_digest: string
    matches_target: boolean
}

function normalizePanelDigest(value: unknown): string | null {
    return typeof value === 'string' && /^sha256:[a-f\d]{64}$/i.test(value) ? value.toLowerCase() : null
}

export const updateApi = {
    trigger: (version: string, attemptID: string) =>
        apiClient.post<{
            status: string
            target_version: string
            attempt_id: string
            compatibility?: UpdateCompatibility
        }>(
            '/update',
            {
                version,
                attempt_id: attemptID,
            },
            {
                ...{ validateStatus: status => status === 202 },
                mutationReadback: () => updateApi.status({ attemptID }),
            }
        ),

    status: (options?: { signal?: AbortSignal; attemptID?: string }) =>
        apiClient.get<UpdateStatus>('/update-status', {
            signal: options?.signal,
            params: options?.attemptID ? { attempt_id: options.attemptID } : undefined,
        }),

    async inFlight(signal: AbortSignal): Promise<InFlightSnapshot | null> {
        const response = await apiClient.getRaw('/observability/requests/in-flight', { signal, timeout: 5000 })
        const serverTime = Date.parse(response.headers.date)
        return readInFlightSnapshot(response.data, Number.isFinite(serverTime) ? serverTime : Date.now())
    },

    compatibility: (version: string) =>
        apiClient.get<UpdateCompatibility>(`/update-compatibility?version=${encodeURIComponent(version)}`),

    // version is optional; empty string means "latest".
    getPanelUpdateState: (version?: string) =>
        apiClient.get<PanelUpdateState>('/panel-update', {
            params: version ? { version } : undefined,
        }),

    async panelUpdate(version?: string) {
        let receipt: ManagementMutationReceipt | undefined
        let alreadyCurrent = false
        const result = await apiClient.post<{ status: string; message: string }>(
            '/panel-update',
            { version: version ?? '' },
            {
                onMutationReceipt: value => {
                    receipt = value
                },
                mutationReadback: async (_data, current) => {
                    receipt = current
                    const hasReceipt = current.metadata_present || current.result || current.recovery
                    if (!hasReceipt) {
                        return undefined
                    }
                    const state = await updateApi.getPanelUpdateState(version)
                    const installedDigest = normalizePanelDigest(state?.digest)
                    const targetDigest = normalizePanelDigest(state?.target_digest)
                    const matchesDigest = installedDigest !== null && installedDigest === targetDigest
                    const installedTarget = state?.installed === true && state.matches_target === true
                    if (!(installedTarget && matchesDigest)) {
                        throw new Error(i18n.t('common.mutation_uncertain'))
                    }
                    alreadyCurrent =
                        current.result?.outcome === 'uncertain' &&
                        !current.result.confirmed_effect &&
                        current.result.effects.length === 0
                    return MUTATION_TARGET_REACHED
                },
            }
        )
        return { ...result, alreadyCurrent, ...(receipt ? { mutation: receipt } : {}) }
    },
}

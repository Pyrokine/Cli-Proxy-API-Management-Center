import { type PerformanceParams, usageApi, type UsageSummary, type UsageSummaryParams } from '@/services/api/usage'
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react'

function summaryTimeKey(value: string | undefined): string | number {
    if (!value) {
        return ''
    }
    // Retain sub-millisecond bounds when deciding whether the live window can reuse these totals.
    if (/\.\d{3}\d*[1-9]/.test(value)) {
        return value
    }
    const timestamp = new Date(value).getTime()
    return Number.isFinite(timestamp) ? timestamp : value
}

export function usageSummaryRequestKey(params: UsageSummaryParams & PerformanceParams = {}): string {
    return JSON.stringify({
        from: summaryTimeKey(params.from),
        to: summaryTimeKey(params.to),
        granularity: params.granularity ?? '',
        model: params.model ?? '',
        api_key: typeof params.api_key === 'string' ? params.api_key : [...(params.api_key ?? [])],
        api_key_identity: params.api_key_identity ?? '',
        credential: params.credential ?? '',
        groups: params.groups ?? '',
        group_by: params.group_by ?? '',
        status: params.status ?? '',
        speed: params.speed ?? [],
        requested_speed: params.requested_speed ?? [],
        auth_index_groups: params.auth_index_groups,
        auth_index_granularity: params.auth_index_granularity,
    })
}

interface UseUsageSummaryReturn {
    summary: UsageSummary | null
    loading: boolean
    error: string
    resolved: boolean
    reload: (params?: UsageSummaryParams) => Promise<UsageSummary | null>
}

interface UseUsageSummaryOptions {
    enabled?: boolean
    refreshToken?: number
}

export function useUsageReload(
    enabled: boolean,
    refreshToken: number | undefined,
    reload: () => Promise<unknown>,
    inflightRef: RefObject<AbortController | null>
) {
    useEffect(() => {
        if (!enabled) {
            return undefined
        }
        let cancelled = false
        queueMicrotask(() => {
            if (!cancelled) {
                void reload()
            }
        })
        return () => {
            cancelled = true
            inflightRef.current?.abort()
            inflightRef.current = null
        }
    }, [enabled, refreshToken, reload, inflightRef])
}

export function useUsageSummary(params?: UsageSummaryParams, options?: UseUsageSummaryOptions): UseUsageSummaryReturn {
    const { enabled = true, refreshToken } = options ?? {}
    const [result, setResult] = useState<{
        key: string
        refreshToken?: number
        summary: UsageSummary | null
        loading: boolean
        error: string
    } | null>(null)
    const inflightRef = useRef<AbortController | null>(null)
    const current = enabled && result?.key === usageSummaryRequestKey(params) ? result : null
    const summary = current?.summary ?? null
    const loading = enabled && (!current || current.refreshToken !== refreshToken || current.loading)
    const error = loading ? '' : (current?.error ?? '')
    const resolved = !loading && !error && summary !== null

    const reload = useCallback(
        async (overrides?: UsageSummaryParams) => {
            if (!enabled) {
                return null
            }
            // Cancel in-flight request — fast filter switching used to stack
            // 3+ concurrent /usage/summary calls and let stale data race the
            // newest one. Last writer wins is the only correct outcome.
            inflightRef.current?.abort()
            const controller = new AbortController()
            inflightRef.current = controller

            const merged = { ...params, ...overrides }
            const key = usageSummaryRequestKey(merged)
            setResult(previous => ({
                key,
                refreshToken,
                summary: previous?.key === key ? previous.summary : null,
                loading: true,
                error: '',
            }))
            try {
                const data = await usageApi.getSummary(merged, { signal: controller.signal })
                if (controller.signal.aborted) {
                    return null
                }
                setResult({ key, refreshToken, summary: data, loading: false, error: '' })
                return data
            } catch (err: unknown) {
                if (!controller.signal.aborted) {
                    setResult(previous => ({
                        key,
                        refreshToken,
                        summary: previous?.key === key ? previous.summary : null,
                        loading: false,
                        error: err instanceof Error ? err.message : 'Failed to load usage summary',
                    }))
                }
                return null
            } finally {
                if (inflightRef.current === controller) {
                    inflightRef.current = null
                }
            }
        },
        [enabled, params, refreshToken]
    )

    useUsageReload(enabled, refreshToken, reload, inflightRef)

    return { summary, loading, error, resolved, reload }
}

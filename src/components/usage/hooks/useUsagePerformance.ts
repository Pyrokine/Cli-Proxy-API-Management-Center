import { type PerformanceParams, usageApi, type UsagePerformance } from '@/services/api/usage'
import { useCallback, useRef, useState } from 'react'
import { useUsageReload, usageSummaryRequestKey } from './useUsageSummary'

interface UseUsagePerformanceReturn {
    performance: UsagePerformance | null
    loading: boolean
    error: string
}

interface UseUsagePerformanceOptions {
    enabled?: boolean
    refreshToken?: number
}

export function useUsagePerformance(
    params?: PerformanceParams,
    options?: UseUsagePerformanceOptions
): UseUsagePerformanceReturn {
    const { enabled = true, refreshToken } = options ?? {}
    const [result, setResult] = useState<{
        key: string
        refreshToken?: number
        performance: UsagePerformance | null
        loading: boolean
        error: string
    } | null>(null)
    const inflightRef = useRef<AbortController | null>(null)
    const current = enabled && result?.key === usageSummaryRequestKey(params) ? result : null
    const performance = current?.performance ?? null
    const loading = enabled && (!current || current.refreshToken !== refreshToken || current.loading)
    const error = loading ? '' : (current?.error ?? '')

    const reload = useCallback(async () => {
        if (!enabled) {
            return null
        }
        // Abort the previous read; fast filter switching must not let a stale
        // performance response overwrite the newest range.
        inflightRef.current?.abort()
        const controller = new AbortController()
        inflightRef.current = controller

        const key = usageSummaryRequestKey(params)
        setResult(previous => ({
            key,
            refreshToken,
            performance: previous?.key === key ? previous.performance : null,
            loading: true,
            error: '',
        }))
        try {
            const data = await usageApi.getPerformance(params, { signal: controller.signal })
            if (controller.signal.aborted) {
                return null
            }
            setResult({ key, refreshToken, performance: data, loading: false, error: '' })
            return data
        } catch (err: unknown) {
            if (!controller.signal.aborted) {
                setResult(previous => ({
                    key,
                    refreshToken,
                    performance: previous?.key === key ? previous.performance : null,
                    loading: false,
                    error: err instanceof Error ? err.message : 'Failed to load usage performance',
                }))
            }
            return null
        } finally {
            if (inflightRef.current === controller) {
                inflightRef.current = null
            }
        }
    }, [enabled, params, refreshToken])

    useUsageReload(enabled, refreshToken, reload, inflightRef)

    return { performance, loading, error }
}

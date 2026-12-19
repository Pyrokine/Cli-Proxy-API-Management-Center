import { type PerformanceParams, usageApi, type UsagePerformance } from '@/services/api/usage'
import { useCallback, useEffect, useRef, useState } from 'react'

function performanceTimeKey(value: string | undefined): string | number {
    if (!value) {
        return ''
    }
    const timestamp = new Date(value).getTime()
    return Number.isFinite(timestamp) ? timestamp : value
}

function performanceRequestKey(params: PerformanceParams = {}): string {
    return JSON.stringify({
        from: performanceTimeKey(params.from),
        to: performanceTimeKey(params.to),
        granularity: params.granularity ?? '',
        group_by: params.group_by ?? '',
        model: params.model ?? '',
        credential: params.credential ?? '',
        api_key: typeof params.api_key === 'string' ? params.api_key : [...(params.api_key ?? [])],
        api_key_identity: params.api_key_identity ?? '',
        speed: [...(params.speed ?? [])],
    })
}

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
        performance: UsagePerformance | null
        loading: boolean
        error: string
    } | null>(null)
    const inflightRef = useRef<AbortController | null>(null)
    const current = enabled && result?.key === performanceRequestKey(params) ? result : null
    const performance = current?.performance ?? null
    const loading = enabled && (current?.loading ?? true)
    const error = current?.error ?? ''

    const reload = useCallback(async () => {
        if (!enabled) {
            return null
        }
        // Abort the previous read; fast filter switching must not let a stale
        // performance response overwrite the newest range.
        inflightRef.current?.abort()
        const controller = new AbortController()
        inflightRef.current = controller

        const key = performanceRequestKey(params)
        setResult(previous => ({
            key,
            performance: previous?.key === key ? previous.performance : null,
            loading: true,
            error: '',
        }))
        try {
            const data = await usageApi.getPerformance(params, { signal: controller.signal })
            if (controller.signal.aborted) {
                return null
            }
            setResult({ key, performance: data, loading: false, error: '' })
            return data
        } catch (err: unknown) {
            if (!controller.signal.aborted) {
                setResult(previous => ({
                    key,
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
    }, [enabled, params])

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
    }, [enabled, refreshToken, reload])

    return { performance, loading, error }
}

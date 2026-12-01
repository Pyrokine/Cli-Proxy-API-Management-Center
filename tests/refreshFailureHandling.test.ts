import type { ParsedLogLine } from '@/pages/hooks/logTypes'
import { apiClient } from '@/services/api/client'
import { usageApi } from '@/services/api/usage'
import { parseLogTimestamp } from '@/utils/format'
import { getErrorMessage } from '@/utils/helpers'
import { expect, mock, spyOn, test } from 'bun:test'
import { sourceCallback } from './sourceCallbacks'

test('a missing usage summary preserves the previous usage and applies the available inspection result', async () => {
    const inspection = { auth_index: 'sample-index', checked_at: '2026-11-01T10:00:00Z' }
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    const get = spyOn(apiClient, 'get').mockResolvedValue(null)
    try {
        const setAuthIndexUsageStats = mock()
        const setAuthIndexTimeSeries = mock()
        const setAuthIndexUsageWindow = mock()
        const setAuthIndexUsageLoadFailed = mock()
        const setAccountHealthByAuthIndex = mock()
        const setAccountHealthLoadFailed = mock()
        const refresh = sourceCallback<() => Promise<void>>('pages/CredentialsPage.tsx', 'refreshCredentialInsights', {
            apiClient,
            usageApi,
            accountInspectionApi: { getAllResults: async () => [inspection] },
            credentialInsightsTrackerRef: { current: { begin: () => 1, isCurrent: () => true } },
            createCredentialUsageWindow: () => ({ startMs: 0 }),
            setAuthIndexUsageStats,
            setAuthIndexTimeSeries,
            setAuthIndexUsageWindow,
            setAuthIndexUsageLoadFailed,
            setAccountHealthByAuthIndex,
            setAccountHealthLoadFailed,
        })

        expect(await refresh()).toBeUndefined()
        expect(setAuthIndexUsageLoadFailed).toHaveBeenCalledWith(true)
        expect(setAuthIndexUsageStats).not.toHaveBeenCalled()
        expect(setAuthIndexTimeSeries).not.toHaveBeenCalled()
        expect(setAuthIndexUsageWindow).not.toHaveBeenCalled()
        expect(setAccountHealthByAuthIndex).toHaveBeenCalledWith({ 'sample-index': inspection })
        expect(setAccountHealthLoadFailed).toHaveBeenCalledWith(false)
    } finally {
        get.mockRestore()
        warn.mockRestore()
    }
})

test('automatic refresh keeps the last success after failure and allows the next attempt', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
        const refreshingRef = { current: false }
        const lastRefreshTimestampRef = { current: 1 }
        const setIsRefreshing = mock()
        const setLastRefreshedAt = mock()
        const refreshFn = mock(async () => {}).mockRejectedValueOnce(new Error('fixture refresh failed'))
        const refresh = sourceCallback<() => Promise<void>>('hooks/useAutoRefresh.ts', 'doRefresh', {
            refreshingRef,
            lastRefreshTimestampRef,
            setIsRefreshing,
            setLastRefreshedAt,
            refreshFn,
        })

        expect(await refresh()).toBeUndefined()
        expect(lastRefreshTimestampRef.current).toBe(1)
        expect(setLastRefreshedAt).not.toHaveBeenCalled()
        expect(refreshingRef.current).toBe(false)
        expect(setIsRefreshing.mock.calls).toEqual([[true], [false]])
        expect(warn).toHaveBeenCalledTimes(1)

        await refresh()
        expect(refreshFn).toHaveBeenCalledTimes(2)
        expect(lastRefreshTimestampRef.current).toBeGreaterThan(1)
        expect(setLastRefreshedAt).toHaveBeenCalledWith(new Date(lastRefreshTimestampRef.current))
    } finally {
        warn.mockRestore()
    }
})

test('log details report an invalid event collection and accept a valid empty result on retry', async () => {
    const get = spyOn(apiClient, 'get').mockResolvedValueOnce({ events: null }).mockResolvedValueOnce({ events: [] })
    try {
        const file = 'pages/hooks/useTraceResolver.ts'
        const lookupTraceEvents = sourceCallback(file, 'lookupTraceEvents', {
            TRACE_LOOKUP_WINDOW_MS: 120000,
            TRACE_EVENT_PAGE_SIZE: 500,
            usageApi,
        })
        const setTraceLoading = mock()
        const setTraceError = mock()
        const setTraceUsageDetails = mock()
        const load = sourceCallback<(line: Pick<ParsedLogLine, 'path' | 'timestamp'>) => Promise<void>>(
            file,
            'loadTraceUsageDetailsInternal',
            {
                traceScopeKey: 'fixture',
                traceScopeKeyRef: { current: 'fixture' },
                latestTraceScopeKeyRef: { current: 'fixture' },
                traceRequestIdRef: { current: 0 },
                traceRequestHomeIpRef: { current: '' },
                traceAuthLoadedAtRef: { current: Date.now() },
                TRACE_AUTH_CACHE_MS: 60000,
                apiClient,
                createRouteDecisionTraceState: () => ({}),
                normalizeTracePath: (path: string) => path,
                getErrorMessage,
                parseLogTimestamp,
                lookupTraceEvents,
                setTraceLoading,
                setTraceError,
                setTraceUsageDetails,
                setTraceExactLookupUnavailable: mock(),
                setRouteDecisionTrace: mock(),
            }
        )
        const line = { timestamp: '2026-11-01T10:00:00Z', path: '/v1/responses' }

        expect(await load(line)).toBeUndefined()
        expect(setTraceError).toHaveBeenLastCalledWith('Invalid usage events response')
        expect(setTraceLoading.mock.calls).toEqual([[true], [false]])
        expect(setTraceUsageDetails).not.toHaveBeenCalled()

        await load(line)
        expect(setTraceError).toHaveBeenLastCalledWith('')
        expect(setTraceLoading).toHaveBeenLastCalledWith(false)
        expect(setTraceUsageDetails).toHaveBeenCalledWith([])
        expect(get).toHaveBeenCalledTimes(2)
    } finally {
        get.mockRestore()
    }
})

test('usage source read failures keep the fallback and report only while the view is active', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
        const fail = async () => {
            throw new Error('fixture read failed')
        }
        const setProviders = mock()
        const setCredentials = mock()
        const readProviders = sourceCallback<() => () => void>(
            'pages/UsagePage.tsx',
            'useEffect',
            {
                usageStatsTabActive: true,
                providersApi: { getOpenAIProviders: fail },
                setOpenaiProvidersForUsage: setProviders,
            },
            '.getOpenAIProviders()'
        )
        const readCredentials = sourceCallback<() => () => void>(
            'components/usage/hooks/useAuthFileMap.ts',
            'useEffect',
            {
                enabled: true,
                authFilesApi: { list: fail },
                requestAnimationFrame: () => 1,
                cancelAnimationFrame: mock(),
                setAuthFileMap: setCredentials,
                setAuthFileMapLoading: mock(),
            }
        )

        readProviders()()
        readCredentials()()
        await new Promise(resolve => setImmediate(resolve))
        expect(warn).not.toHaveBeenCalled()
        expect(setProviders).not.toHaveBeenCalled()

        readProviders()
        readCredentials()
        await new Promise(resolve => setImmediate(resolve))
        expect(warn.mock.calls).toEqual([
            ['Failed to load OpenAI providers for usage'],
            ['Failed to load credential names for usage'],
        ])
        expect(setProviders).toHaveBeenCalledWith(null)
        expect(setCredentials).not.toHaveBeenCalled()
    } finally {
        warn.mockRestore()
    }
})

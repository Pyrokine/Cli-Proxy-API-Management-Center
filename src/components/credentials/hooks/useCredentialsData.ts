import {
    applyAuthFileMutation,
    type AuthFileMutation,
    authFileMutationNames,
    authFileMutationQuotaKeys,
    authFileStatusQuotaKeys,
    createLatestCredentialsRequestTracker,
} from '@/components/credentials/credentialsDataLifecycle'
import { invalidateAuthFileDerivedCaches } from '@/features/authFiles/cacheInvalidation'
import { inferProviderFromAuthFileName, normalizeAuthFileProvider } from '@/features/authFiles/constants'
import { authFilesApi } from '@/services/api/authFiles'
import { apiClient } from '@/services/api/client'
import { useConfigStore } from '@/stores'
import { useAuthFilesSummaryStore } from '@/stores/useAuthFilesSummaryStore'
import { useQuotaStore } from '@/stores/useQuotaStore'
import type { Config } from '@/types'
import type { AuthFileItem } from '@/types/authFile'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AnyKeyConfig, VendorDefinition } from './useVendorRegistry'

export interface VendorData {
    /** API key configs from server config */
    apiKeys: AnyKeyConfig[]
    /** Auth files belonging to this vendor */
    authFiles: AuthFileItem[]
}

interface UseCredentialsDataReturn {
    vendorData: Map<string, VendorData>
    config: Config | null
    authFiles: AuthFileItem[]
    loading: boolean
    refreshing: boolean
    error: string | null
    refresh: (onFailure?: (section: string) => void) => Promise<void>
    completeMutation: (
        mutation: AuthFileMutation | AuthFileMutation[],
        onFailure?: LoadCredentialsOptions['onFailure']
    ) => Promise<void>
}

type LoadCredentialsOptions = {
    background?: boolean
    onFailure?: (section: string) => void
}

const createEmptyVendorData = (): VendorData => ({
    apiKeys: [],
    authFiles: [],
})

export function groupVendorAuthFiles(
    vendors: VendorDefinition[],
    authFiles: AuthFileItem[]
): Map<string, AuthFileItem[]> {
    const groups = new Map<string, AuthFileItem[]>(vendors.map(vendor => [vendor.id, []]))
    const vendorByType = new Map<string, string>()
    for (const vendor of vendors) {
        if (vendor.id === 'other') {
            continue
        }
        for (const type of [...vendor.authFileTypes, ...vendor.oauthProviders]) {
            const key = normalizeAuthFileProvider(type)
            if (!vendorByType.has(key)) {
                vendorByType.set(key, vendor.id)
            }
        }
    }
    for (const file of authFiles) {
        const type =
            normalizeAuthFileProvider(file.provider) ||
            normalizeAuthFileProvider(file.type) ||
            inferProviderFromAuthFileName(file.name)
        groups.get(vendorByType.get(type) ?? 'other')?.push(file)
    }
    return groups
}

/**
 * Aggregate credentials data from config store and auth files API.
 * The current list stays visible during refreshes, while only the latest request
 * from the current authenticated connection may publish data or loading state.
 */
export function useCredentialsData(
    vendors: VendorDefinition[],
    readQuotaStatus: () => Promise<boolean>
): UseCredentialsDataReturn {
    const config = useConfigStore(state => state.config)
    const fetchConfig = useConfigStore(state => state.fetchConfig)
    const configLoading = useConfigStore(state => state.loading)

    const [authFiles, setAuthFiles] = useState<AuthFileItem[]>([])
    const [loading, setLoading] = useState(true)
    const [refreshing, setRefreshing] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const authFilesRef = useRef<AuthFileItem[]>([])
    const requestTrackerRef = useRef(createLatestCredentialsRequestTracker())
    const setSummaryCount = useAuthFilesSummaryStore(state => state.setCount)

    useEffect(() => {
        authFilesRef.current = authFiles
    }, [authFiles])

    const loadAll = useCallback(
        async (options?: LoadCredentialsOptions) => {
            const background = options?.background === true || authFilesRef.current.length > 0
            const authGeneration = apiClient.getAuthGeneration()
            const token = requestTrackerRef.current.begin(authGeneration)

            if (background) {
                setRefreshing(true)
            } else {
                setLoading(true)
                setError(null)
            }

            const quotaStatus = document.hidden ? undefined : readQuotaStatus()
            try {
                const [configuration, authFilesResult] = await Promise.allSettled([
                    fetchConfig(undefined, true),
                    authFilesApi.list(),
                ])
                if (!requestTrackerRef.current.isCurrent(token, apiClient.getAuthGeneration())) {
                    return
                }
                if (configuration.status === 'rejected') {
                    throw configuration.reason
                }
                if (authFilesResult.status === 'rejected') {
                    throw authFilesResult.reason
                }
                const files = authFilesResult.value.files ?? []
                authFilesRef.current = files
                setAuthFiles(files)
                setSummaryCount(files)
                setError(null)
            } catch (err: unknown) {
                if (!requestTrackerRef.current.isCurrent(token, apiClient.getAuthGeneration())) {
                    return
                }
                setError(err instanceof Error ? err.message : 'Failed to load credentials data')
                options?.onFailure?.('credentials.tab_credentials')
            } finally {
                if (requestTrackerRef.current.isCurrent(token, apiClient.getAuthGeneration())) {
                    setLoading(false)
                    setRefreshing(false)
                }
            }
            if (quotaStatus && !(await quotaStatus)) {
                options?.onFailure?.('credentials.quota_section_title')
            }
        },
        [fetchConfig, readQuotaStatus, setSummaryCount]
    )

    const refresh = useCallback((onFailure?: (section: string) => void) => loadAll({ onFailure }), [loadAll])

    const completeMutation = useCallback(
        async (mutation: AuthFileMutation | AuthFileMutation[], onFailure?: LoadCredentialsOptions['onFailure']) => {
            const mutations = Array.isArray(mutation) ? mutation : [mutation]
            if (mutations.length === 0) {
                // 状态写入后仍可返回错误，空成功列表也需读取服务端状态
                await loadAll({ background: true, onFailure })
                return
            }
            requestTrackerRef.current.invalidate()
            let nextFiles = authFilesRef.current
            const statusQuotaKeys = new Set<string>()
            for (const item of mutations) {
                if (item.kind === 'status') {
                    authFileStatusQuotaKeys(nextFiles, item).forEach(key => statusQuotaKeys.add(key))
                }
                const quotaKeys = authFileMutationQuotaKeys(nextFiles, item)
                nextFiles = applyAuthFileMutation(nextFiles, item)
                invalidateAuthFileDerivedCaches(authFileMutationNames(item), quotaKeys)
            }
            useQuotaStore.getState().advanceQuotaSubjects(Array.from(statusQuotaKeys))
            authFilesRef.current = nextFiles
            setAuthFiles(nextFiles)
            setSummaryCount(nextFiles)
            setLoading(false)
            setRefreshing(false)
            await loadAll({ background: true, onFailure })
        },
        [loadAll, setSummaryCount]
    )

    useEffect(() => {
        const requestTracker = requestTrackerRef.current
        return () => requestTracker.invalidate()
    }, [])

    const vendorData = useMemo(() => {
        const map = new Map<string, VendorData>()
        const groupedFiles = groupVendorAuthFiles(vendors, authFiles)

        for (const vendor of vendors) {
            const data = createEmptyVendorData()
            if (vendor.configExtractor && config) {
                data.apiKeys = vendor.configExtractor(config)
            }
            data.authFiles = groupedFiles.get(vendor.id) ?? []
            map.set(vendor.id, data)
        }

        return map
    }, [vendors, config, authFiles])

    return {
        vendorData,
        config,
        authFiles,
        loading: loading || (configLoading && authFiles.length === 0),
        refreshing,
        error,
        refresh,
        completeMutation,
    }
}

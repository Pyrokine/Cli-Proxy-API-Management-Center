import type {ModelEntry} from '@/components/ui/modelInputListUtils'
import {apiClient} from '@/services/api/client'
import {resolveProviderProbeProxy} from '@/services/api/providers'
import {useAuthStore, useNotificationStore} from '@/stores'
import {buildHeaderObject} from '@/utils/headers'
import type {ModelInfo} from '@/utils/models'
import {
    canApplyDiscoveredModels,
    filterProviderDiscoveryModels,
    findMissingProviderModelNames,
    mergeProviderModelEntries,
} from '@/utils/providerModels'
import {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {useTranslation} from 'react-i18next'

// ---- Types ----

interface HeaderEntry {
    key: string
    value: string
}

interface ModelDiscoveryConfig {
    /** Build the endpoint URL from the baseUrl */
    buildEndpoint: (baseUrl: string) => string

    /** Fetch models from the endpoint */
    fetchModels: (
        baseUrl: string,
        apiKey: string | undefined,
        headers: Record<string, string>,
        proxyUrl: string | undefined,
        signal: AbortSignal,
    ) => Promise<ModelInfo[]>

    /**
     * Determine if auto-fetch should proceed based on credentials.
     * Receives the apiKey field value and the resolved header object.
     */
    canAutoFetch: (apiKey: string, headers: Record<string, string>) => boolean

    /** Build the error message for display */
    buildErrorMessage: (
        err: unknown,
        context: {
            apiKey: string
            headers: Record<string, string>
        },
    ) => string

    /** Normalize a model name (e.g. strip Gemini resource prefix) */
    normalizeName?: (name: string) => string

    /** Translation key prefix (e.g. 'codex', 'gemini') */
    i18nPrefix: string
}

export interface ModelDiscoveryReturn {
    // State
    open: boolean
    setOpen: (open: boolean) => void
    endpoint: string
    discoveredModels: ModelInfo[]
    filteredModels: ModelInfo[]
    fetching: boolean
    error: string
    search: string
    setSearch: (search: string) => void
    selected: Set<string>

    // Actions
    fetchDiscovery: () => Promise<void>
    toggleSelection: (name: string) => void
    applySelected: () => void

    // Derived
    missingModelNames: Set<string>
    canOpen: boolean
    canApply: boolean
}

interface DiscoveryFormState {
    authIndex?: string
    apiKey: string
    baseUrl?: string
    proxyUrl?: string
    originalProxyUrl?: string
    headers: HeaderEntry[]
    modelEntries: ModelEntry[]
}

/**
 * Encapsulates the model discovery modal state and logic.
 * Used by Codex, Gemini (and potentially other providers with /models discovery).
 */
export function useModelDiscovery<TForm extends DiscoveryFormState>(
    formState: TForm,
    setForm: (updater: (prev: TForm) => TForm) => void,
    flags: {
        disableControls: boolean
        saving: boolean
        loading: boolean
        invalidIndexParam: boolean
        invalidIndex: boolean
    },
    discoveryConfig: ModelDiscoveryConfig,
): ModelDiscoveryReturn {
    const { t }                                         = useTranslation()
    const { showNotification }                          = useNotificationStore()
    const authGeneration                                = useAuthStore(() => apiClient.getAuthGeneration())
    const [discoveryGeneration, setDiscoveryGeneration] = useState(authGeneration)
    const sourceLoaded                                  = discoveryGeneration === authGeneration

    const [open, setOpen]                         = useState(false)
    const [endpoint, setEndpoint]                 = useState('')
    const [discoveredModels, setDiscoveredModels] = useState<ModelInfo[]>([])
    const [fetching, setFetching]                 = useState(false)
    const [error, setError]                       = useState('')
    const [search, setSearch]                     = useState('')
    const [selected, setSelected]                 = useState<Set<string>>(new Set())
    const autoFetchSignatureRef                   = useRef<string>('')
    const requestIdRef                            = useRef(0)
    const requestControllerRef                    = useRef<AbortController | null>(null)
    const discoveryConfigRef                      = useRef(discoveryConfig)

    useEffect(() => {
        discoveryConfigRef.current = discoveryConfig
    }, [discoveryConfig])

    const normalizeName = useCallback((name: string) => {
        const normalize = discoveryConfigRef.current.normalizeName
        return normalize ? normalize(name) : String(name ?? '').trim()
    }, [])

    // ---- Filtered models ----

    const filteredModels = useMemo(
        () => filterProviderDiscoveryModels(discoveredModels, search),
        [discoveredModels, search],
    )

    const missingModelNames = useMemo(
        () => findMissingProviderModelNames(formState.modelEntries, discoveredModels, normalizeName),
        [discoveredModels, formState.modelEntries, normalizeName],
    )

    // ---- Merge discovered models into form ----

    const mergeDiscoveredModels = useCallback(
        (selectedModels: ModelInfo[]) => {
            if (!selectedModels.length || authGeneration !== apiClient.getAuthGeneration()) {
                return
            }

            let addedCount = 0
            setForm((prev) => {
                if (authGeneration !== apiClient.getAuthGeneration()) {
                    return prev
                }
                const merged = mergeProviderModelEntries(prev.modelEntries, selectedModels, normalizeName)
                addedCount   = merged.addedCount
                return {
                    ...prev,
                    modelEntries: merged.entries,
                }
            })

            if (addedCount > 0) {
                const key = `ai_providers.${discoveryConfigRef.current.i18nPrefix}_models_fetch_added`
                showNotification(t(key, { count: addedCount }), 'success')
            }
        },
        [authGeneration, normalizeName, setForm, showNotification, t],
    )

    // ---- Fetch models ----

    const fetchDiscovery = useCallback(
        async () => {
            if (authGeneration !== apiClient.getAuthGeneration()) {
                return
            }
            requestControllerRef.current?.abort()
            const controller             = new AbortController()
            requestControllerRef.current = controller
            const requestId              = (requestIdRef.current += 1)
            setDiscoveredModels([])
            setSelected(new Set())
            setDiscoveryGeneration(authGeneration)
            setFetching(true)
            setError('')

            try {
                const config       = discoveryConfigRef.current
                const headerObject = buildHeaderObject(formState.headers)
                const apiKey       = formState.apiKey.trim() || undefined
                const proxyUrl     = formState.originalProxyUrl ? await resolveProviderProbeProxy(
                    formState.proxyUrl, formState.originalProxyUrl, controller.signal,
                ) : formState.proxyUrl?.trim() || undefined
                if (controller.signal.aborted || authGeneration !== apiClient.getAuthGeneration()) {
                    return
                }
                const list = await config.fetchModels(
                    formState.baseUrl ?? '',
                    apiKey,
                    headerObject,
                    proxyUrl,
                    controller.signal,
                )
                if (authGeneration !== apiClient.getAuthGeneration() || requestIdRef.current !== requestId ||
                    controller.signal.aborted) {
                    return
                }
                setDiscoveredModels(list)
            } catch (err: unknown) {
                if (authGeneration !== apiClient.getAuthGeneration() || requestIdRef.current !== requestId ||
                    controller.signal.aborted) {
                    return
                }
                setDiscoveredModels([])
                const headerObject = buildHeaderObject(formState.headers)
                setError(
                    discoveryConfigRef.current.buildErrorMessage(err, {
                        apiKey: formState.apiKey.trim(),
                        headers: headerObject,
                    }),
                )
            } finally {
                if (requestControllerRef.current === controller) {
                    requestControllerRef.current = null
                }
                if (authGeneration === apiClient.getAuthGeneration() && requestIdRef.current === requestId &&
                    !controller.signal.aborted) {
                    setFetching(false)
                }
            }
        },
        [
            authGeneration,
            formState.apiKey,
            formState.baseUrl,
            formState.headers,
            formState.originalProxyUrl,
            formState.proxyUrl,
        ],
    )

    // ---- Auto-fetch when modal opens ----

    useEffect(
        () => {
            let cancelled = false
            queueMicrotask(() => {
                if (cancelled || authGeneration !== apiClient.getAuthGeneration()) {
                    return
                }
                if (!open) {
                    autoFetchSignatureRef.current = ''
                    requestControllerRef.current?.abort()
                    requestControllerRef.current = null
                    requestIdRef.current += 1
                    setFetching(false)
                    setDiscoveredModels([])
                    setSelected(new Set())
                    setEndpoint('')
                    setError('')
                    setSearch('')
                    setDiscoveryGeneration(authGeneration)
                    return
                }

                const config          = discoveryConfigRef.current
                const nextEndpoint    = config.buildEndpoint(formState.baseUrl ?? '')
                const headerObject    = buildHeaderObject(formState.headers)
                const headerSignature = Object.entries(headerObject)
                                              .sort(([a], [b]) => a.toLowerCase().localeCompare(b.toLowerCase()))
                const signature       = JSON.stringify([
                                                           authGeneration,
                                                           formState.authIndex?.trim() ?? '',
                                                           nextEndpoint,
                                                           formState.apiKey.trim(),
                                                           formState.proxyUrl?.trim() ?? '',
                                                           formState.originalProxyUrl?.trim() ?? '',
                                                           headerSignature,
                                                       ])
                if (autoFetchSignatureRef.current === signature) {
                    return
                }
                autoFetchSignatureRef.current = signature

                requestControllerRef.current?.abort()
                requestControllerRef.current = null
                requestIdRef.current += 1
                setFetching(false)
                setEndpoint(nextEndpoint)
                setDiscoveredModels([])
                setSearch('')
                setSelected(new Set())
                setError('')
                setDiscoveryGeneration(authGeneration)

                if (nextEndpoint && config.canAutoFetch(formState.apiKey.trim(), headerObject)) {
                    void fetchDiscovery()
                }
            })
            return () => {
                cancelled = true
            }
        },
        [
            authGeneration,
            fetchDiscovery,
            formState.apiKey,
            formState.authIndex,
            formState.baseUrl,
            formState.headers,
            formState.originalProxyUrl,
            formState.proxyUrl,
            open,
        ],
    )

    useEffect(
        () => () => {
            requestControllerRef.current?.abort()
            requestControllerRef.current = null
            requestIdRef.current += 1
        },
        [],
    )

    // ---- Toggle selection ----

    const toggleSelection = (name: string) => {
        setSelected((prev) => {
            const next = new Set(prev)
            if (next.has(name)) {
                next.delete(name)
            } else {
                next.add(name)
            }
            return next
        })
    }

    // ---- Apply selected ----

    const applySelected = () => {
        if (!sourceLoaded || authGeneration !== apiClient.getAuthGeneration()) {
            return
        }
        const selectedModels = discoveredModels.filter((model) => selected.has(model.name))
        if (selectedModels.length) {
            mergeDiscoveredModels(selectedModels)
        }
        setOpen(false)
    }

    // ---- Derived flags ----

    const canOpen =
              !flags.disableControls &&
              !flags.saving &&
              !flags.loading &&
              !flags.invalidIndexParam &&
              !flags.invalidIndex

    const canApply = sourceLoaded &&
                     canApplyDiscoveredModels(selected.size, flags.disableControls, flags.saving, fetching)

    return {
        open,
        setOpen,
        endpoint: sourceLoaded ? endpoint : '',
        discoveredModels: sourceLoaded ? discoveredModels : [],
        filteredModels: sourceLoaded ? filteredModels : [],
        fetching: sourceLoaded && fetching,
        error: sourceLoaded ? error : '',
        search: sourceLoaded ? search : '',
        setSearch,
        selected: sourceLoaded ? selected : new Set<string>(),
        fetchDiscovery,
        toggleSelection,
        applySelected,
        missingModelNames: sourceLoaded ? missingModelNames : new Set<string>(),
        canOpen,
        canApply,
    }
}

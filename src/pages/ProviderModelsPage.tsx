import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import type { ModelEntry } from '@/components/ui/modelInputListUtils'
import { useEdgeSwipeBack } from '@/hooks/useEdgeSwipeBack'
import { useProviderEditPresentation } from '@/hooks/useProviderEditPresentation'
import { apiClient } from '@/services/api/client'
import { useAuthStore } from '@/stores'
import type { ModelInfo } from '@/utils/models'
import {
    canApplyDiscoveredModels,
    filterProviderDiscoveryModels,
    findMissingProviderModelNames,
} from '@/utils/providerModels'
import { type ReactNode, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'
import type { ModelCheckboxListViewState } from './ModelCheckboxList'
import { ProviderModelSelectionContent } from './ModelDiscoveryModal'
import layoutStyles from './ProviderEditLayout.module.scss'
import { ProviderPresentationShell } from './ProviderEditShell'

export type ProviderModelsViewState = {
    source: readonly unknown[]
    search: string
    selected: Set<string>
    onlySelected: boolean
    listViewRef: RefObject<ModelCheckboxListViewState | undefined>
    anonymous?: boolean
}

export type ProviderModelsPageProps = {
    viewStates?: Map<string, ProviderModelsViewState>
    viewSource?: readonly unknown[]
    anonymous?: boolean
    /** i18n key prefix, e.g. "claude_models" or "openai_models" */
    i18nPrefix: string
    disableControls: boolean
    initialLoading: boolean
    saving: boolean
    configuredModelEntries: ModelEntry[]
    mergeDiscoveredModels: (selectedModels: ModelInfo[]) => void
    /** Build the display endpoint URL from the current base URL */
    buildEndpoint: () => string
    /** Perform the model discovery fetch; returns the model list */
    fetchModels: (signal: AbortSignal) => Promise<ModelInfo[]>
    /** Dependencies that trigger endpoint recalculation and auto-fetch */
    fetchDeps: readonly unknown[]
    /** Whether auto-fetch should proceed (e.g. credentials are present) */
    canAutoFetch: () => boolean
    /** Optional: build a dedup signature to prevent redundant auto-fetches */
    buildAutoFetchSignature?: () => string
    /** Optional: build extra error diagnostic string */
    buildErrorDiagnostic?: (message: string) => string
    controls?: ReactNode
    fetchTitle?: string
    fetchHint?: string
    fetchLoadingLabel?: string
    fetchEmptyLabel?: string
    fetchErrorLabel?: string
}

export function ProviderModelsPage({
    viewStates,
    viewSource,
    anonymous,
    i18nPrefix,
    disableControls,
    initialLoading,
    saving,
    configuredModelEntries,
    mergeDiscoveredModels,
    buildEndpoint,
    fetchModels,
    fetchDeps,
    canAutoFetch,
    buildAutoFetchSignature,
    buildErrorDiagnostic,
    controls,
    fetchTitle,
    fetchHint,
    fetchLoadingLabel,
    fetchEmptyLabel,
    fetchErrorLabel,
}: ProviderModelsPageProps) {
    const { t } = useTranslation()
    const navigate = useNavigate()
    const location = useLocation()
    const presentation = useProviderEditPresentation()
    const authGeneration = useAuthStore(() => apiClient.getAuthGeneration())
    const [discoveryGeneration, setDiscoveryGeneration] = useState(authGeneration)
    const sourceLoaded = discoveryGeneration === authGeneration

    const source = [authGeneration, ...(viewSource ?? [])]
    const candidate = viewStates?.get(location.key)
    const savedView =
        candidate &&
        candidate.source.length === source.length &&
        candidate.source.every((value, index) => Object.is(value, source[index]))
            ? candidate
            : undefined
    const [endpoint, setEndpoint] = useState('')
    const [result, setModels] = useState<ModelInfo[] | null>(null)
    const models = useMemo(() => result ?? [], [result])
    const [fetching, setFetching] = useState(false)
    const [error, setError] = useState('')
    const [search, setSearch] = useState(savedView?.search ?? '')
    const [selected, setSelected] = useState<Set<string>>(savedView?.selected ?? new Set())
    const [onlySelected, setOnlySelected] = useState(savedView?.onlySelected ?? false)
    const [listViewRef, setListViewRef] = useState<RefObject<ModelCheckboxListViewState | undefined>>(
        savedView?.listViewRef ?? { current: undefined }
    )
    const restoredViewRef = useRef(savedView)
    const [readyDeps, setReadyDeps] = useState<readonly unknown[] | null>(null)
    const viewReady = !initialLoading && sourceLoaded && readyDeps !== null
    const sameDeps =
        readyDeps?.length === fetchDeps.length && fetchDeps.every((value, index) => Object.is(value, readyDeps[index]))
    const bodyScrollReady = viewReady && !fetching && sameDeps
    const autoFetchSignatureRef = useRef('')
    const requestGenerationRef = useRef(0)
    const requestControllerRef = useRef<AbortController | null>(null)

    const filteredModels = useMemo(() => {
        const sorted = [...models].sort((a, b) => (a.name || '').localeCompare(b.name || ''))
        return filterProviderDiscoveryModels(sorted, search)
    }, [models, search])

    const missingModelNames = useMemo(
        () => findMissingProviderModelNames(configuredModelEntries, models),
        [configuredModelEntries, models]
    )

    const doFetch = useCallback(async () => {
        if (authGeneration !== apiClient.getAuthGeneration()) {
            return
        }
        requestControllerRef.current?.abort()
        const controller = new AbortController()
        requestControllerRef.current = controller
        ++requestGenerationRef.current
        const generation = requestGenerationRef.current
        const isStale = () =>
            authGeneration !== apiClient.getAuthGeneration() ||
            requestGenerationRef.current !== generation ||
            controller.signal.aborted
        const restored = restoredViewRef.current
        restoredViewRef.current = undefined
        setModels(null)
        setSelected(restored?.selected ?? new Set())
        if (!restored) {
            setOnlySelected(false)
            setListViewRef({ current: undefined })
        }
        setDiscoveryGeneration(authGeneration)
        setFetching(true)
        setError('')
        try {
            const list = await fetchModels(controller.signal)
            if (isStale()) {
                return
            }
            setModels(list)
            if (restored) {
                const missing = findMissingProviderModelNames(configuredModelEntries, list)
                setSelected(
                    new Set(
                        list
                            .filter(model => missing.has(model.name) && restored.selected.has(model.name))
                            .map(model => model.name)
                    )
                )
            }
        } catch (err: unknown) {
            if (isStale()) {
                return
            }
            setModels(null)
            setSelected(new Set())
            let message = ''
            if (err instanceof Error) {
                message = err.message
            } else if (typeof err === 'string') {
                message = err
            }
            const diag = buildErrorDiagnostic?.(message) ?? ''
            setError(`${fetchErrorLabel ?? t(`ai_providers.${i18nPrefix}_fetch_error`)}: ${message}${diag}`)
        } finally {
            if (requestControllerRef.current === controller) {
                requestControllerRef.current = null
            }
            if (!isStale()) {
                setFetching(false)
            }
        }
    }, [authGeneration, buildErrorDiagnostic, configuredModelEntries, fetchErrorLabel, fetchModels, i18nPrefix, t])

    // Reset state and auto-fetch when dependencies change
    useEffect(() => {
        if (initialLoading) {
            return
        }
        let cancelled = false
        queueMicrotask(() => {
            if (cancelled || authGeneration !== apiClient.getAuthGeneration()) {
                return
            }
            const shouldFetch = canAutoFetch()
            const signature = buildAutoFetchSignature
                ? JSON.stringify([authGeneration, buildAutoFetchSignature()])
                : null
            setReadyDeps(fetchDeps)
            if (shouldFetch && signature !== null && autoFetchSignatureRef.current === signature) {
                return
            }
            requestControllerRef.current?.abort()
            requestControllerRef.current = null
            ++requestGenerationRef.current
            setFetching(false)
            setEndpoint(buildEndpoint())
            setModels(null)
            if (!restoredViewRef.current) {
                setSearch('')
                setSelected(new Set())
                setOnlySelected(false)
                setListViewRef({ current: undefined })
            }
            setError('')
            setDiscoveryGeneration(authGeneration)
            autoFetchSignatureRef.current = shouldFetch ? (signature ?? '') : ''

            if (shouldFetch) {
                void doFetch()
            } else {
                restoredViewRef.current = undefined
                setSelected(new Set())
            }
        })
        return () => {
            cancelled = true
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [authGeneration, initialLoading, ...fetchDeps])

    useEffect(
        () => () => {
            requestControllerRef.current?.abort()
            requestControllerRef.current = null
            ++requestGenerationRef.current
        },
        []
    )

    useEffect(() => {
        if (!viewStates || !viewReady) {
            return
        }
        return () => {
            viewStates.set(location.key, {
                source: [authGeneration, ...(viewSource ?? [])],
                search,
                selected,
                onlySelected,
                listViewRef,
                anonymous,
            })
        }
    }, [
        anonymous,
        authGeneration,
        viewReady,
        listViewRef,
        location.key,
        onlySelected,
        readyDeps,
        search,
        selected,
        viewSource,
        viewStates,
    ])

    const handleBack = useCallback(() => {
        if (presentation) {
            navigate(-1)
            return
        }
        navigate('..', { replace: true })
    }, [navigate, presentation])

    const swipeRef = useEdgeSwipeBack({ onBack: handleBack })

    useEffect(() => {
        if (presentation) {
            return
        }
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                handleBack()
            }
        }
        window.addEventListener('keydown', handleKeyDown)
        return () => window.removeEventListener('keydown', handleKeyDown)
    }, [handleBack, presentation])

    const toggleSelection = (name: string) => {
        setSelected(prev => {
            const next = new Set(prev)
            if (next.has(name)) {
                next.delete(name)
            } else {
                next.add(name)
            }
            return next
        })
    }

    const handleApply = () => {
        if (!sourceLoaded || authGeneration !== apiClient.getAuthGeneration()) {
            return
        }
        const selectedModels = models.filter(model => selected.has(model.name))
        if (selectedModels.length) {
            mergeDiscoveredModels(selectedModels)
        }
        handleBack()
    }

    const canApply = bodyScrollReady && canApplyDiscoveredModels(selected.size, disableControls, saving, fetching)

    const title = fetchTitle ?? t(`ai_providers.${i18nPrefix}_fetch_title`)
    const renderApplyAction = () => (
        <Button size="sm" onClick={handleApply} disabled={!canApply} className={layoutStyles.floatingSaveButton}>
            {t(`ai_providers.${i18nPrefix}_fetch_apply`)}
            {sourceLoaded && selected.size > 0 ? ` (${selected.size})` : ''}
        </Button>
    )
    const content = (
        <Card>
            {controls}
            <ProviderModelSelectionContent
                i18nPrefix={i18nPrefix}
                comparison={bodyScrollReady && result !== null ? { entries: configuredModelEntries } : undefined}
                endpoint={sourceLoaded ? endpoint : ''}
                discoveredModels={sourceLoaded ? models : []}
                filteredModels={sourceLoaded ? filteredModels : []}
                fetching={sourceLoaded && fetching}
                error={sourceLoaded ? error : ''}
                search={sourceLoaded ? search : ''}
                onSearchChange={setSearch}
                onlySelected={onlySelected}
                onOnlySelectedChange={setOnlySelected}
                listViewRef={listViewRef}
                selected={sourceLoaded ? selected : new Set<string>()}
                missingModelNames={sourceLoaded ? missingModelNames : new Set<string>()}
                onToggleSelection={toggleSelection}
                onRefresh={doFetch}
                disabled={disableControls || saving}
                hint={fetchHint}
                loadingLabel={fetchLoadingLabel}
                emptyLabel={fetchEmptyLabel}
            />
        </Card>
    )

    return (
        <ProviderPresentationShell
            title={title}
            loading={initialLoading}
            bodyScrollReady={bodyScrollReady}
            closeDisabled={saving}
            onBack={handleBack}
            swipeRef={swipeRef}
            presentation={presentation}
            returnFocusId={presentation?.childReturnFocusId}
            renderPrimaryAction={renderApplyAction}
        >
            {content}
        </ProviderPresentationShell>
    )
}

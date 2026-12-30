import iconClaude from '@/assets/icons/claude.svg'
import iconCodexDark from '@/assets/icons/codex_dark.svg'
import iconCodexLight from '@/assets/icons/codex_light.svg'
import iconDevinDark from '@/assets/icons/devin-dark.svg'
import iconDevin from '@/assets/icons/devin.svg'
import iconGemini from '@/assets/icons/gemini.svg'
import iconGrokDark from '@/assets/icons/grok-dark.svg'
import iconGrok from '@/assets/icons/grok.svg'
import iconIflow from '@/assets/icons/iflow.svg'
import iconKimiDark from '@/assets/icons/kimi-dark.svg'
import iconKimiLight from '@/assets/icons/kimi-light.svg'
import iconMeta from '@/assets/icons/meta.svg'
import iconOpenaiDark from '@/assets/icons/openai-dark.svg'
import iconOpenaiLight from '@/assets/icons/openai-light.svg'
import iconQwen from '@/assets/icons/qwen.svg'
import iconVertex from '@/assets/icons/vertex.svg'
import { usePageTransitionLayer } from '@/components/common/PageTransitionLayer'
import type { VendorDefinition } from '@/components/credentials'
import {
    AccountInspectionPanel,
    createVendorRegistry,
    GlobalSettings,
    useCredentialsData,
    VendorSection,
} from '@/components/credentials'
import {
    filterAuthFiles,
    matchesQuotaFilter,
    type QuotaFilter,
    sortAuthFilesByRecovery,
} from '@/components/credentials/authFileListLogic'
import {
    type AuthFileMutation,
    authFileRefreshIdentifiers,
    authFileSelectionKey,
    createLatestCredentialsRequestTracker,
    selectedPhysicalFileNames,
} from '@/components/credentials/credentialsDataLifecycle'
import { useBackendQuotaRegistration } from '@/components/credentials/hooks/useBackendQuotaRegistration'
import { useVendorActions } from '@/components/credentials/hooks/useVendorActions'
import { AuthFileCardWithQuota } from '@/components/credentials/VendorSection'
import { Button } from '@/components/ui/Button'
import { IconGithub, IconKey, IconSearch } from '@/components/ui/icons'
import { Input } from '@/components/ui/Input'
import { MultiSelect } from '@/components/ui/MultiSelect'
import { Pagination } from '@/components/ui/Pagination'
import { Select } from '@/components/ui/Select'
import { Tabs } from '@/components/ui/Tabs'
import { downloadAuthFilesBatch } from '@/features/authFiles/batchDownload'
import { AuthFileModelsModal } from '@/features/authFiles/components/AuthFileModelsModal'
import { AuthFilesPrefixProxyEditorModal } from '@/features/authFiles/components/AuthFilesPrefixProxyEditorModal'
import { useAuthFilesPrefixProxyEditor } from '@/features/authFiles/hooks/useAuthFilesPrefixProxyEditor'
import { useAutoRefresh } from '@/hooks/useAutoRefresh'
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh'
import { usePageViewport } from '@/hooks/usePagination'
import { createProviderEditModalState, resolveProviderEditModalState } from '@/hooks/useProviderEditPresentation'
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard'
import { accountInspectionApi, type AccountInspectionResult } from '@/services/api/accountInspection'
import { apiKeyAliasApi } from '@/services/api/apiKeys'
import { authFilesApi } from '@/services/api/authFiles'
import { apiClient } from '@/services/api/client'
import { type SummaryApiKeyStats, type SummaryTimePoint, usageApi } from '@/services/api/usage'
import { useAuthStore, useConfigStore, useThemeStore } from '@/stores'
import { useAuthFileRefreshStore } from '@/stores/useAuthFileRefreshStore'
import { useAuthFileStatusStore } from '@/stores/useAuthFileStatusStore'
import { useNotificationStore } from '@/stores/useNotificationStore'
import { useQuotaStore } from '@/stores/useQuotaStore'
import type { AuthFileItem } from '@/types/authFile'
import { resolveAutoRefreshMs } from '@/utils/autoRefresh'
import { formatDateTime } from '@/utils/format'
import { getErrorMessage } from '@/utils/helpers'
import { MINUTE_CLOCK } from '@/utils/time/sharedClock'
import { calculateStatusBarDataFromSummaryPoints } from '@/utils/usage'
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'

import styles from './CredentialsPage.module.scss'

const VENDOR_ICON_SIZE = 20

/** Create a React component that renders a vendor icon as <img> */
function makeIconComponent(src: string, alt: string) {
    return function VendorIcon({ size = VENDOR_ICON_SIZE }: { size?: number }) {
        return <img src={src} alt={alt} width={size} height={size} />
    }
}

/** Create a theme-aware icon component with light/dark variants */
function makeThemedIconComponent(lightSrc: string, darkSrc: string, alt: string) {
    return function ThemedVendorIcon({ size = VENDOR_ICON_SIZE }: { size?: number }) {
        const resolvedTheme = useThemeStore(s => s.resolvedTheme)
        const src = resolvedTheme === 'dark' ? darkSrc : lightSrc
        return <img src={src} alt={alt} width={size} height={size} />
    }
}

/** Format a Date to HH:MM:SS */
function formatTime(date: Date): string {
    const full = formatDateTime(date)
    return full ? (full.split(' ')[1] ?? full) : ''
}

function loadStoredArray(key: string): string[] {
    try {
        const raw = localStorage.getItem(key)
        if (!raw) {
            return []
        }
        const parsed = JSON.parse(raw)
        return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
    } catch {
        return []
    }
}

const CREDENTIALS_UI_STATE_KEY = 'cpa-credentials-ui-state'
const CREDENTIALS_VENDOR_ORDER_KEY = 'cpa-vendor-order'
const API_KEY_STATUS_BUCKET_MS = 10 * 60 * 1000
const API_KEY_STATUS_BUCKET_COUNT = 24
const QUOTA_REFRESH_SETTINGS_ID = 'quota-refresh-settings'
const EMPTY_CREDENTIAL_ALIASES: Record<string, string> = {}

type CredentialUsageWindow = {
    startMs: number
    bucketDurationMs: number
    bucketCount: number
}

const createCredentialUsageWindow = (nowMs = Date.now()): CredentialUsageWindow => {
    const currentBucketStart = Math.floor(nowMs / API_KEY_STATUS_BUCKET_MS) * API_KEY_STATUS_BUCKET_MS
    return {
        startMs: currentBucketStart - (API_KEY_STATUS_BUCKET_COUNT - 1) * API_KEY_STATUS_BUCKET_MS,
        bucketDurationMs: API_KEY_STATUS_BUCKET_MS,
        bucketCount: API_KEY_STATUS_BUCKET_COUNT,
    }
}

type CredentialsStatusFilter = 'all' | 'available' | 'exhausted' | 'error' | 'disabled' | 'problem' | 'disabled-problem'
type CredentialsTypeFilter = 'all' | 'api-key' | 'auth-file'
type CredentialsTab = 'credentials' | 'inspection'

type CredentialsUIState = {
    searchQuery?: string
    statusFilter?: CredentialsStatusFilter
    typeFilter?: CredentialsTypeFilter
    selectedVendors?: string[]
    pageSize?: number
    sortMode?: 'default' | 'az' | 'priority'
    quotaSort?: 'grouped' | 'soonest'
}

function loadCredentialsUIState(): CredentialsUIState {
    try {
        const read = (getValue: () => string | null): Record<string, unknown> => {
            try {
                const raw = getValue()
                if (!raw) {
                    return {}
                }
                const value: unknown = JSON.parse(raw)
                return value && typeof value === 'object' && !Array.isArray(value)
                    ? (value as Record<string, unknown>)
                    : {}
            } catch (error) {
                console.warn('Invalid credential preferences', error)
                return {}
            }
        }
        const state = read(() => localStorage.getItem(CREDENTIALS_UI_STATE_KEY))
        const providers = read(() => localStorage.getItem('providersPage.uiState'))
        const vendorByBrand: Record<string, string> = {
            gemini: 'gemini',
            codex: 'codex',
            claude: 'claude',
            vertex: 'vertex',
            openaiCompatibility: 'openai',
        }
        const providerVendor = Object.entries(vendorByBrand).find(([brand]) => brand === providers.activeBrand)?.[1]
        const filters = providers.filtersByBrand
        if (filters && typeof filters === 'object' && !Array.isArray(filters)) {
            for (const [brand, vendor] of Object.entries(vendorByBrand)) {
                const entry = (filters as Record<string, unknown>)[brand]
                if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
                    continue
                }
                const saved = entry as Record<string, unknown>
                const values = {
                    filter: typeof saved.filter === 'string' ? saved.filter : '',
                    sort: ['name', 'priority', 'recent-success'].includes(String(saved.sortBy)) ? saved.sortBy : 'name',
                    direction: saved.sortDir === 'desc' ? 'desc' : 'asc',
                    models: Array.isArray(saved.selectedModels)
                        ? [
                              ...new Set(
                                  saved.selectedModels
                                      .filter((model): model is string => typeof model === 'string')
                                      .map(model => model.trim())
                                      .filter(Boolean)
                              ),
                          ]
                        : [],
                }
                for (const [field, value] of Object.entries(values)) {
                    const key = `cpa-credentials-${vendor}-resource-${field}`
                    try {
                        if (localStorage.getItem(key) === null) {
                            localStorage.setItem(key, JSON.stringify(value))
                        }
                    } catch (error) {
                        console.warn('Failed to migrate provider preferences', error)
                    }
                }
            }
        }
        const legacy =
            state.legacyPreferencesMigrated === true
                ? {}
                : {
                      ...read(() => localStorage.getItem('authFilesPage.uiState')),
                      ...read(() => sessionStorage.getItem('authFilesPage.uiState')),
                  }
        const statuses = ['all', 'available', 'exhausted', 'error', 'disabled', 'problem', 'disabled-problem'] as const
        const readStatus = (value: unknown): CredentialsStatusFilter | undefined =>
            statuses.find(status => status === value)
        let status = readStatus(state.statusFilter)
        if (status === undefined) {
            const disabledProblems = legacy.filter === 'disabled' && legacy.problemOnly === true
            if (legacy.filter === 'disabledProblem' || legacy.disabledProblem === true || disabledProblems) {
                status = 'disabled-problem'
            } else if (legacy.problemOnly === true) {
                status = 'problem'
            } else {
                status = readStatus(legacy.filter)
            }
        }
        const oldVendor =
            typeof legacy.filter === 'string' && !['all', 'disabledProblem', ...statuses].includes(legacy.filter)
                ? legacy.filter
                : undefined
        const pageSize = [state.pageSize, legacy.regularPageSize, legacy.pageSize].find(
            (value, index): value is number => {
                if (typeof value !== 'number' || !Number.isInteger(value)) {
                    return false
                }
                const maxPageSize = index === 0 ? 96 : 30
                return value >= 3 && value <= maxPageSize
            }
        )
        const sortMode = [state.sortMode, legacy.sortMode].find(
            value => value === 'default' || value === 'az' || value === 'priority'
        )
        const legacySearch = typeof legacy.search === 'string' ? legacy.search : undefined
        const preferredVendor = oldVendor || providerVendor
        const fallbackVendors = preferredVendor ? [preferredVendor] : undefined
        const types = ['all', 'api-key', 'auth-file'] as const
        let typeFilter: CredentialsTypeFilter | undefined = types.find(type => type === state.typeFilter)
        if (typeFilter === undefined) {
            if (Object.keys(legacy).length > 0) {
                typeFilter = 'auth-file'
            } else if (providerVendor) {
                typeFilter = 'api-key'
            }
        }
        return {
            searchQuery: typeof state.searchQuery === 'string' ? state.searchQuery : legacySearch,
            statusFilter: status,
            typeFilter,
            selectedVendors: Array.isArray(state.selectedVendors)
                ? state.selectedVendors.filter((value): value is string => typeof value === 'string')
                : fallbackVendors,
            pageSize,
            sortMode,
            quotaSort:
                state.quotaSort === 'soonest' || (state.quotaSort === undefined && legacy.sortMode === 'soonest')
                    ? 'soonest'
                    : 'grouped',
        }
    } catch (error) {
        console.warn('Failed to load credential preferences', error)
        return {}
    }
}

function CredentialFileEditor({
    name,
    file,
    loadError,
    disableControls,
    fullPage,
    completeMutation,
    onClose,
}: {
    name: string
    file: AuthFileItem | undefined
    loadError?: string
    disableControls: boolean
    fullPage: boolean
    completeMutation: (mutation: AuthFileMutation) => Promise<void>
    onClose: () => void
}) {
    const { t } = useTranslation()
    const {
        prefixProxyEditor,
        prefixProxyDirty,
        openPrefixProxyEditor,
        handlePrefixProxyChange,
        handlePrefixProxyBooleanChange,
        handlePrefixProxyOverridesChange,
        handlePrefixProxySave,
    } = useAuthFilesPrefixProxyEditor({
        disableControls,
        completeMutation: (name, fields, authIndex) => completeMutation({ kind: 'fields', name, fields, authIndex }),
    })
    const { allowNextNavigation } = useUnsavedChangesGuard({
        shouldBlock: prefixProxyDirty,
        dialog: {
            title: t('common.unsaved_changes_title'),
            message: t('common.unsaved_changes_message'),
            confirmText: t('common.leave'),
            cancelText: t('common.stay'),
        },
    })
    const loadEditor = useEffectEvent(() => {
        if (file && !prefixProxyEditor) {
            void openPrefixProxyEditor(file)
        }
    })
    const canLoad = Boolean(file && !disableControls)
    useEffect(() => {
        if (!canLoad) {
            return
        }
        let cancelled = false
        queueMicrotask(() => {
            if (!cancelled) {
                loadEditor()
            }
        })
        return () => {
            cancelled = true
        }
    }, [canLoad])

    return (
        <AuthFilesPrefixProxyEditorModal
            fileName={name}
            loadError={loadError}
            editor={prefixProxyEditor}
            dirty={prefixProxyDirty}
            disableControls={disableControls}
            fullPage={fullPage}
            onClose={onClose}
            onChange={handlePrefixProxyChange}
            onBooleanChange={handlePrefixProxyBooleanChange}
            onOverridesChange={handlePrefixProxyOverridesChange}
            onSave={async () => {
                if (await handlePrefixProxySave()) {
                    allowNextNavigation()
                    onClose()
                }
            }}
        />
    )
}

export default function CredentialsPage() {
    const navigate = useNavigate()
    const location = useLocation()
    const layer = usePageTransitionLayer()
    const isCurrentLayer = !layer || layer.status === 'current'

    const { t } = useTranslation()

    const config = useConfigStore(s => s.config)

    const connectionStatus = useAuthStore(state => state.connectionStatus)
    const authGeneration = useAuthStore(() => apiClient.getAuthGeneration())

    const showNotification = useNotificationStore(s => s.showNotification)

    const showConfirmation = useNotificationStore(s => s.showConfirmation)

    const [initialUIState] = useState(loadCredentialsUIState)

    const [searchQuery, setSearchQuery] = useState(initialUIState.searchQuery ?? '')

    const [statusFilter, setStatusFilter] = useState<CredentialsStatusFilter>(initialUIState.statusFilter ?? 'all')

    const [typeFilter, setTypeFilter] = useState<CredentialsTypeFilter>(initialUIState.typeFilter ?? 'all')

    const [selectedVendors, setSelectedVendors] = useState<string[]>(initialUIState.selectedVendors ?? [])

    const activeTab: CredentialsTab =
        new URLSearchParams(location.search).get('tab') === 'inspection' ? 'inspection' : 'credentials'
    const handleTabChange = (tab: CredentialsTab) => {
        if (tab === activeTab) {
            return
        }
        const search = new URLSearchParams(location.search)
        if (tab === 'inspection') {
            search.set('tab', tab)
        } else {
            search.delete('tab')
        }
        void navigate({ search: search.toString() }, { replace: true })
    }
    useEffect(() => {
        if (activeTab === 'inspection' && location.hash === `#${QUOTA_REFRESH_SETTINGS_ID}`) {
            const settings = document.getElementById(QUOTA_REFRESH_SETTINGS_ID) as HTMLDetailsElement | null
            if (settings) {
                settings.open = true
                settings.scrollIntoView({ block: 'start' })
            }
        }
    }, [activeTab, location.hash])

    const [quotaSort, setQuotaSort] = useState<'grouped' | 'soonest'>(initialUIState.quotaSort ?? 'grouped')

    const [quotaFilter, setQuotaFilter] = useState<QuotaFilter>('all')
    const [quotaPage, setQuotaPage] = useState(1)
    const focusSignIn = () => {
        setSearchQuery('')
        setSelectedVendors([])
        setStatusFilter('all')
        setTypeFilter('auth-file')
        setQuotaFilter('relogin')
        setQuotaSort('soonest')
        setQuotaPage(1)
    }
    const signInLink = new URLSearchParams(location.search).get('status') === 'sign-in-required'
    const [lastSignInLink, setLastSignInLink] = useState<string | null>(null)
    if (signInLink && isCurrentLayer && lastSignInLink !== location.key) {
        setLastSignInLink(location.key)
        focusSignIn()
    }

    const [quotaPageSize, setQuotaPageSize] = useState(initialUIState.pageSize ?? 24)

    const quotaFilterSignature = JSON.stringify([
        authGeneration,
        searchQuery,
        statusFilter,
        typeFilter,
        selectedVendors,
        quotaSort,
        quotaFilter,
    ])

    const [previousQuotaFilterSignature, setPreviousQuotaFilterSignature] = useState(quotaFilterSignature)
    if (previousQuotaFilterSignature !== quotaFilterSignature) {
        setPreviousQuotaFilterSignature(quotaFilterSignature)
        setQuotaPage(1)
    }
    const quotaState = useQuotaStore(state => (quotaSort === 'soonest' && activeTab === 'credentials' ? state : null))

    const subscribeQuotaClock = useCallback(
        (listener: () => void) =>
            quotaSort === 'soonest' && activeTab === 'credentials' ? MINUTE_CLOCK.subscribe(listener) : () => {},
        [quotaSort, activeTab]
    )

    const quotaNowMs = useSyncExternalStore(
        subscribeQuotaClock,
        MINUTE_CLOCK.getSnapshot,
        MINUTE_CLOCK.getServerSnapshot
    )

    // Batch operations
    const [selectedItems, setSelectedItems] = useState<Set<string>>(new Set())

    const [batchGeneration, setBatchGeneration] = useState<number | null>(null)

    const batchBusy = batchGeneration === apiClient.getAuthGeneration()

    const tokenRefreshRequest = useAuthFileRefreshStore(state => state.request)

    const tokenRefreshBusy = tokenRefreshRequest?.generation === apiClient.getAuthGeneration()

    const statusChangeBusy = useAuthFileStatusStore(state =>
        Array.from(state.requests.values()).some(request => request.generation === apiClient.getAuthGeneration())
    )

    const [visibleAuthFileKeysByVendor, setVisibleAuthFileKeysByVendor] = useState<Record<string, string[]>>({})

    // Vendor drag-to-reorder
    const dragVendorRef = useRef<string | null>(null)

    const [vendorOrder, setVendorOrder] = useState<string[]>(() => loadStoredArray(CREDENTIALS_VENDOR_ORDER_KEY))

    const autoRefreshMs = useMemo(
        () => resolveAutoRefreshMs(config?.autoRefreshInterval),
        [config?.autoRefreshInterval]
    )

    const copilotAvailable = useAuthStore(state => state.serverFeatures.copilot_oauth === true)
    const googleUltraOAuth = useAuthStore(state =>
        state.serverFeatures.oauth_session_proxy === false ? undefined : state.serverFeatures.google_ultra_oauth
    )
    const googleUltraAvailable = googleUltraOAuth === true && config?.googleUltra?.configured === true
    const vendors: VendorDefinition[] = useMemo(
        () =>
            createVendorRegistry(
                {
                    Gemini: makeIconComponent(iconGemini, 'Gemini'),
                    Claude: makeIconComponent(iconClaude, 'Claude'),
                    Codex: makeThemedIconComponent(iconCodexLight, iconCodexDark, 'Codex'),
                    Meta: makeIconComponent(iconMeta, 'Muse (Meta)'),
                    Vertex: makeIconComponent(iconVertex, 'Vertex'),
                    OpenAI: makeThemedIconComponent(iconOpenaiLight, iconOpenaiDark, 'OpenAI'),
                    Kimi: makeThemedIconComponent(iconKimiLight, iconKimiDark, 'Kimi'),
                    Qwen: makeIconComponent(iconQwen, 'Qwen'),
                    IFlow: makeIconComponent(iconIflow, 'iFlow'),
                    Grok: makeThemedIconComponent(iconGrok, iconGrokDark, 'Grok'),
                    Devin: makeThemedIconComponent(iconDevin, iconDevinDark, 'Devin'),
                    Generic: IconKey,
                },
                copilotAvailable ? IconGithub : undefined,
                googleUltraAvailable
            )
                .map(vendor => ({
                    ...vendor,
                    label: t(vendor.labelKey, { defaultValue: vendor.label }),
                }))
                .sort((a, b) => {
                    const left = vendorOrder.indexOf(a.id)
                    const right = vendorOrder.indexOf(b.id)
                    if (left === right) {
                        return a.label.localeCompare(b.label)
                    }
                    const last = vendorOrder.length
                    return (left < 0 ? last : left) - (right < 0 ? last : right)
                }),
        [copilotAvailable, googleUltraAvailable, t, vendorOrder]
    )

    const quotaScheduler = useBackendQuotaRegistration(googleUltraAvailable)
    const { quotaReadFailed } = quotaScheduler
    const { vendorData, authFiles, loading, refreshing, error, refresh, completeMutation } = useCredentialsData(
        vendors,
        quotaScheduler.readQuotaStatus
    )
    const quotaMetadata = useQuotaStore(state => state.quotaMetadata)
    const filterNowMs = useSyncExternalStore(
        MINUTE_CLOCK.subscribe,
        MINUTE_CLOCK.getSnapshot,
        MINUTE_CLOCK.getServerSnapshot
    )
    const reloginCount = authFiles.filter(file =>
        matchesQuotaFilter(file, 'relogin', quotaMetadata, filterNowMs)
    ).length
    const quota = useMemo(
        () =>
            quotaFilter === 'all'
                ? undefined
                : {
                      value: quotaFilter,
                      metadata: quotaMetadata,
                      now: filterNowMs,
                      quotaReadFailed,
                      googleUltraAvailable,
                  },
        [quotaFilter, quotaMetadata, filterNowMs, quotaReadFailed, googleUltraAvailable]
    )

    const [aliasState, setAliasState] = useState<{ generation: number; values: Record<string, string> } | null>(null)
    const aliases = aliasState?.generation === authGeneration ? aliasState.values : EMPTY_CREDENTIAL_ALIASES
    const aliasRequests = useRef(createLatestCredentialsRequestTracker())
    const pendingAliasSaves = useRef(new Set<string>())

    const [authIndexUsageStats, setAuthIndexUsageStats] = useState<Record<string, SummaryApiKeyStats>>({})

    const [authIndexTimeSeries, setAuthIndexTimeSeries] = useState<Record<string, SummaryTimePoint[]>>({})

    const [authIndexUsageWindow, setAuthIndexUsageWindow] = useState<CredentialUsageWindow>(createCredentialUsageWindow)

    const [authIndexUsageLoadFailed, setAuthIndexUsageLoadFailed] = useState(false)

    const [accountHealthByAuthIndex, setAccountHealthByAuthIndex] = useState<Record<string, AccountInspectionResult>>(
        {}
    )

    const [accountHealthLoadFailed, setAccountHealthLoadFailed] = useState(false)

    const credentialInsightsTrackerRef = useRef(createLatestCredentialsRequestTracker())

    const inspectionRefresh = useRef<(() => Promise<string[]>) | null>(null)
    const [failedSections, setFailedSections] = useState<string[]>([])
    const latestRefresh = useRef(0)

    const quotaStatusMap = quotaScheduler.statusMap

    const vendorOptions = useMemo(() => vendors.map(v => ({ value: v.id, label: v.label })), [vendors])

    const visibleVendors = useMemo(() => {
        if (selectedVendors.length === 0) {
            return vendors
        }
        const set = new Set(selectedVendors)
        return vendors.filter(v => set.has(v.id))
    }, [vendors, selectedVendors])

    const sortedQuotaFiles = useMemo(() => {
        if (!quotaState) {
            return []
        }
        const files = visibleVendors.flatMap(vendor =>
            filterAuthFiles(vendorData.get(vendor.id)?.authFiles ?? [], {
                searchQuery,
                statusFilter,
                typeFilter,
                quotaStatusMap,
                quota,
                vendorId: vendor.id,
                vendorLabel: vendor.label,
                t,
            })
        )
        return sortAuthFilesByRecovery(files, quotaState, quotaNowMs, apiClient.getAuthGeneration())
    }, [
        quotaState,
        visibleVendors,
        vendorData,
        searchQuery,
        statusFilter,
        typeFilter,
        quotaStatusMap,
        quota,
        t,
        quotaNowMs,
    ])

    const safeQuotaPage = Math.min(quotaPage, Math.max(1, Math.ceil(sortedQuotaFiles.length / quotaPageSize)))
    const quotaViewport = usePageViewport(
        safeQuotaPage,
        quotaPageSize,
        sortedQuotaFiles.length > quotaPageSize,
        quotaFilterSignature
    )

    const paginatedQuotaFiles = useMemo(
        () => sortedQuotaFiles.slice((safeQuotaPage - 1) * quotaPageSize, safeQuotaPage * quotaPageSize),
        [sortedQuotaFiles, safeQuotaPage, quotaPageSize]
    )

    useEffect(() => {
        try {
            localStorage.setItem(
                CREDENTIALS_UI_STATE_KEY,
                JSON.stringify({
                    searchQuery,
                    statusFilter,
                    typeFilter,
                    selectedVendors,
                    quotaSort,
                    legacyPreferencesMigrated: true,
                    pageSize: quotaPageSize,
                    sortMode: initialUIState.sortMode,
                })
            )
        } catch (error) {
            console.warn('Failed to save credential preferences', error)
        }
    }, [searchQuery, statusFilter, typeFilter, selectedVendors, quotaSort, quotaPageSize, initialUIState])

    const refreshAliases = useCallback(
        async (onFailure?: (section: string) => void) => {
            if (connectionStatus !== 'connected' || authGeneration !== apiClient.getAuthGeneration()) {
                return
            }
            const tracker = aliasRequests.current
            const token = tracker.begin(authGeneration)
            try {
                const values = await apiKeyAliasApi.listCredentials()
                if (tracker.isCurrent(token, apiClient.getAuthGeneration())) {
                    setAliasState({ generation: authGeneration, values })
                }
            } catch {
                if (tracker.isCurrent(token, apiClient.getAuthGeneration())) {
                    onFailure?.('common.alias')
                    console.warn('Failed to load credential aliases')
                }
            }
        },
        [authGeneration, connectionStatus]
    )

    const refreshCredentialInsights = useCallback(async (onFailure?: (section: string) => void) => {
        const authGeneration = apiClient.getAuthGeneration()
        const requestToken = credentialInsightsTrackerRef.current.begin(authGeneration)
        const usageEnd = Date.now()
        const usageWindow = createCredentialUsageWindow(usageEnd)
        const [usageResult, inspectionResult] = await Promise.allSettled([
            usageApi.getSummary({
                from: new Date(usageWindow.startMs).toISOString(),
                to: new Date(usageEnd).toISOString(),
                granularity: 'hourly',
                groups: 'none',
                auth_index_groups: true,
                auth_index_granularity: '10m',
            }),
            accountInspectionApi.getAllResults({ includeDisabled: true }),
        ])

        if (!credentialInsightsTrackerRef.current.isCurrent(requestToken, apiClient.getAuthGeneration())) {
            return
        }

        if (usageResult.status === 'fulfilled') {
            setAuthIndexUsageStats(usageResult.value.by_auth_index ?? {})
            setAuthIndexTimeSeries(usageResult.value.time_series_by_auth_index ?? {})
            setAuthIndexUsageWindow(usageWindow)
            setAuthIndexUsageLoadFailed(false)
        } else {
            setAuthIndexUsageLoadFailed(true)
            onFailure?.('credentials.request_stats_section')
            console.warn('Failed to load credential usage insights:', usageResult.reason)
        }

        if (inspectionResult.status === 'fulfilled') {
            const latestByAuthIndex: Record<string, AccountInspectionResult> = {}
            inspectionResult.value.forEach(result => {
                const authIndex = result.auth_index?.trim()
                if (!authIndex) {
                    return
                }
                const current = latestByAuthIndex[authIndex]
                if (!current || Date.parse(result.checked_at) >= Date.parse(current.checked_at)) {
                    latestByAuthIndex[authIndex] = result
                }
            })
            setAccountHealthByAuthIndex(latestByAuthIndex)
            setAccountHealthLoadFailed(false)
        } else {
            setAccountHealthLoadFailed(true)
            onFailure?.('credentials.inspection_results_tab')
            console.warn('Failed to load account inspection results:', inspectionResult.reason)
        }
    }, [])

    const refreshAllCredentials = useCallback(
        async (includeInspection = false) => {
            const sequence = ++latestRefresh.current
            const failures = new Set<string>()
            const reportFailure = (section: string) => failures.add(section)
            const [, , , panelFailures] = await Promise.all([
                refresh(reportFailure),
                refreshCredentialInsights(reportFailure),
                refreshAliases(reportFailure),
                includeInspection ? inspectionRefresh.current?.() : undefined,
            ])
            if (authGeneration !== apiClient.getAuthGeneration()) {
                throw new Error(t('common.connection_changed'))
            }
            if (sequence !== latestRefresh.current) {
                throw new Error(t('credentials.refreshing'))
            }
            setFailedSections(
                [...failures].filter(
                    key => key !== 'credentials.quota_section_title' && key !== 'credentials.tab_credentials'
                )
            )
            panelFailures?.forEach(reportFailure)
            if (failures.size) {
                throw new Error(
                    t('credentials.refresh_incomplete', { sections: [...failures].map(key => t(key)).join(' · ') })
                )
            }
        },
        [authGeneration, refresh, refreshCredentialInsights, refreshAliases, t]
    )
    const {
        lastRefreshedAt,
        isRefreshing,
        markRefreshed,
        refresh: refreshAutomatically,
    } = useAutoRefresh(refreshAllCredentials, autoRefreshMs)

    useEffect(() => {
        let cancelled = false
        const aliases = aliasRequests.current
        const insights = credentialInsightsTrackerRef.current
        queueMicrotask(() => {
            if (!cancelled) {
                refreshAutomatically()
            }
        })
        return () => {
            cancelled = true
            aliases.invalidate()
            insights.invalidate()
        }
    }, [refreshAutomatically])

    const handleHeaderRefresh = useCallback(async () => {
        await refreshAllCredentials(true)
        markRefreshed()
    }, [markRefreshed, refreshAllCredentials])
    useHeaderRefresh(handleHeaderRefresh)

    const handleRefresh = useCallback(async () => {
        try {
            await refreshAllCredentials()
            markRefreshed()
        } catch (error) {
            if (authGeneration === apiClient.getAuthGeneration()) {
                showNotification(getErrorMessage(error) || t('notification.refresh_failed'), 'error')
            }
        }
    }, [authGeneration, markRefreshed, refreshAllCredentials, showNotification, t])

    const fileActionBusy = batchBusy || tokenRefreshBusy
    const disableFileControls = connectionStatus !== 'connected' || loading || fileActionBusy
    const { toggleAuthFile, deleteAuthFile, downloadAuthFile } = useVendorActions(
        'other',
        handleRefresh,
        completeMutation
    )
    const [modelsFileKey, setModelsFileKey] = useState<string | null>(null)
    const editorSearch = new URLSearchParams(location.search)
    const editFileName = editorSearch.get('editFile')
    const editFileKey =
        editFileName === null
            ? null
            : authFileSelectionKey({ name: editFileName, authIndex: editorSearch.get('authIndex') })
    const fileToEdit =
        editFileKey === null ? undefined : authFiles.find(file => authFileSelectionKey(file) === editFileKey)
    const editorPresentation = editFileKey === null ? null : resolveProviderEditModalState(location.state)

    const openAuthFileEditor = (file: AuthFileItem) => {
        if (disableFileControls || authGeneration !== apiClient.getAuthGeneration()) {
            return
        }
        const search = new URLSearchParams(location.search)
        search.set('editFile', file.name)
        const authIndex = String(file.authIndex ?? '').trim()
        if (authIndex) {
            search.set('authIndex', authIndex)
        } else {
            search.delete('authIndex')
        }
        void navigate(
            { search: search.toString(), hash: location.hash },
            { state: createProviderEditModalState(location) }
        )
    }

    const closeAuthFileEditor = () => {
        if (editorPresentation) {
            void navigate(-1)
            return
        }
        const search = new URLSearchParams(location.search)
        search.delete('editFile')
        search.delete('authIndex')
        void navigate({ search: search.toString(), hash: location.hash }, { replace: true })
    }

    const handleCredentialsChanged = useCallback(
        async (names?: string[]) => {
            const generation = apiClient.getAuthGeneration()
            let refreshFailed = false
            const onFailure = () => {
                refreshFailed = true
            }
            await Promise.all([
                completeMutation({ kind: 'reload', names }, onFailure),
                refreshCredentialInsights(onFailure),
            ])
            if (!refreshFailed && generation === apiClient.getAuthGeneration()) {
                markRefreshed()
            }
        },
        [completeMutation, markRefreshed, refreshCredentialInsights]
    )

    const handleAliasChange = useCallback(
        async (reference: string, alias: string): Promise<boolean> => {
            const isCurrent = () => authGeneration === apiClient.getAuthGeneration()
            if (!isCurrent() || connectionStatus !== 'connected') {
                return false
            }
            const pending = pendingAliasSaves.current
            const requestKey = `${authGeneration}:${reference}`
            if (pending.has(requestKey)) {
                showNotification(t('common.loading'), 'warning')
                return false
            }
            pending.add(requestKey)
            try {
                let snapshot: Record<string, string> | undefined
                await apiKeyAliasApi.setCredential(reference, alias, async () => {
                    snapshot = await apiKeyAliasApi.listCredentials()
                    if ((snapshot[reference] ?? '') !== alias) {
                        throw new Error(t('credentials.alias_save_failed'))
                    }
                })
                if (!isCurrent()) {
                    return false
                }
                const confirmed = snapshot
                if (!confirmed) {
                    showNotification(t('credentials.alias_save_failed'), 'error')
                    return false
                }
                aliasRequests.current.invalidate()
                setAliasState(previous => {
                    const values = { ...(previous?.generation === authGeneration ? previous.values : confirmed) }
                    if (alias) {
                        values[reference] = alias
                    } else {
                        delete values[reference]
                    }
                    return { generation: authGeneration, values }
                })
                return true
            } catch (error) {
                if (isCurrent()) {
                    const message = t('credentials.alias_save_failed')
                    const detail = getErrorMessage(error)
                    showNotification(detail && detail !== message ? `${message}: ${detail}` : message, 'error')
                }
                return false
            } finally {
                pending.delete(requestKey)
            }
        },
        [authGeneration, connectionStatus, showNotification, t]
    )

    // Batch operations
    const visibleAuthFileKeys = useMemo(() => {
        if (quotaSort === 'soonest') {
            return sortedQuotaFiles.map(authFileSelectionKey)
        }
        if (typeFilter === 'api-key') {
            return []
        }
        const vendorSet = selectedVendors.length > 0 ? new Set(selectedVendors) : null
        const keys = new Set<string>()
        for (const [vendorId, fileKeys] of Object.entries(visibleAuthFileKeysByVendor)) {
            if (!vendorSet || vendorSet.has(vendorId)) {
                fileKeys.forEach(key => keys.add(key))
            }
        }
        return Array.from(keys)
    }, [visibleAuthFileKeysByVendor, typeFilter, selectedVendors, quotaSort, sortedQuotaFiles])

    const selectedVisibleKeys = useMemo(() => {
        const visible = new Set(visibleAuthFileKeys)
        return new Set(Array.from(selectedItems).filter(key => visible.has(key)))
    }, [selectedItems, visibleAuthFileKeys])
    const selectedVisibleAuthFiles = useMemo(
        () => authFiles.filter(file => selectedVisibleKeys.has(authFileSelectionKey(file))),
        [authFiles, selectedVisibleKeys]
    )
    const selectedVisibleCount = selectedVisibleAuthFiles.length
    const batchActionsDisabled = selectedVisibleCount === 0 || fileActionBusy || statusChangeBusy

    const handleToggleSelect = useCallback((id: string) => {
        setSelectedItems(prev => {
            const next = new Set(prev)
            if (next.has(id)) {
                next.delete(id)
            } else {
                next.add(id)
            }
            return next
        })
    }, [])

    const handleSelectAll = useCallback(() => {
        setSelectedItems(new Set(visibleAuthFileKeys))
    }, [visibleAuthFileKeys])

    const dueItems = useMemo(() => {
        const visible = new Set(visibleAuthFileKeys)
        return authFiles
            .filter(
                file =>
                    visible.has(authFileSelectionKey(file)) &&
                    matchesQuotaFilter(file, 'due', quotaMetadata, filterNowMs, quotaReadFailed, googleUltraAvailable)
            )
            .map(authFileSelectionKey)
    }, [visibleAuthFileKeys, authFiles, quotaMetadata, filterNowMs, quotaReadFailed, googleUltraAvailable])

    const handleDeselectAll = useCallback(() => {
        setSelectedItems(new Set())
    }, [])

    const handleSelectVendorFiles = useCallback((fileKeys: string[], selected: boolean) => {
        setSelectedItems(prev => {
            const next = new Set(prev)
            for (const key of fileKeys) {
                if (selected) {
                    next.add(key)
                } else {
                    next.delete(key)
                }
            }
            return next
        })
    }, [])

    const handleVisibleAuthFilesChange = useCallback((vendorId: string, fileKeys: string[]) => {
        setVisibleAuthFileKeysByVendor(prev => {
            const previous = prev[vendorId] ?? []
            if (previous.length === fileKeys.length && previous.every((key, index) => key === fileKeys[index])) {
                return prev
            }
            return { ...prev, [vendorId]: fileKeys }
        })
    }, [])

    const handleBatchDelete = useCallback(() => {
        if (selectedVisibleCount === 0) {
            return
        }
        const names = selectedPhysicalFileNames(authFiles, selectedVisibleKeys)
        if (!names) {
            showNotification(t('credentials.batch_file_action_requires_all_identities'), 'warning')
            return
        }
        const generation = apiClient.getAuthGeneration()
        showConfirmation({
            title: t('credentials.batch_delete_title'),
            message: t('credentials.batch_delete_confirm', { count: names.length }),
            confirmText: t('common.delete'),
            onConfirm: async () => {
                if (generation !== apiClient.getAuthGeneration()) {
                    throw new Error(t('common.connection_changed'))
                }
                setBatchGeneration(generation)
                try {
                    const result = await authFilesApi.deleteFiles(names)
                    if (generation !== apiClient.getAuthGeneration()) {
                        return
                    }
                    if (result.files.length > 0) {
                        const deleted = new Set(result.files)
                        setSelectedItems(previous => {
                            const next = new Set(previous)
                            for (const file of authFiles) {
                                if (deleted.has(file.name)) {
                                    next.delete(authFileSelectionKey(file))
                                }
                            }
                            return next
                        })
                        let refreshFailed = false
                        await completeMutation({ kind: 'delete', names: result.files }, () => {
                            refreshFailed = true
                        })
                        if (generation !== apiClient.getAuthGeneration()) {
                            return
                        }
                        if (!refreshFailed) {
                            markRefreshed()
                        }
                    }
                    if (result.failed.length === 0) {
                        showNotification(t('auth_files.delete_success'), 'success')
                    } else {
                        const details = result.failed.map(item => `${item.name}: ${item.error}`).join('; ')
                        showNotification(
                            `${t('auth_files.delete_filtered_partial', {
                                type: t('credentials.auth_files'),
                                success: result.deleted,
                                failed: result.failed.length,
                            })}: ${details}`,
                            'warning'
                        )
                    }
                } catch (error: unknown) {
                    if (generation === apiClient.getAuthGeneration()) {
                        showNotification(
                            error instanceof Error ? error.message : t('notification.delete_failed'),
                            'error'
                        )
                    }
                    throw error
                } finally {
                    setBatchGeneration(previous => (previous === generation ? null : previous))
                }
            },
        })
    }, [
        authFiles,
        selectedVisibleKeys,
        selectedVisibleCount,
        showConfirmation,
        showNotification,
        t,
        completeMutation,
        markRefreshed,
    ])

    const handleBatchDownload = useCallback(async () => {
        if (selectedVisibleCount === 0) {
            return
        }
        const names = selectedPhysicalFileNames(authFiles, selectedVisibleKeys)
        if (!names) {
            showNotification(t('credentials.batch_file_action_requires_all_identities'), 'warning')
            return
        }
        const generation = apiClient.getAuthGeneration()
        setBatchGeneration(generation)
        try {
            const result = await downloadAuthFilesBatch(
                names,
                authFilesApi.download,
                undefined,
                () => generation === apiClient.getAuthGeneration()
            )
            if (generation !== apiClient.getAuthGeneration()) {
                return
            }
            if (result.failed.length === 0) {
                showNotification(
                    t('auth_files.batch_download_success', {
                        count: result.downloaded.length,
                        defaultValue: 'Downloaded {{count}} credential(s)',
                    }),
                    'success'
                )
            } else {
                showNotification(
                    t('auth_files.batch_download_partial', {
                        success: result.downloaded.length,
                        failed: result.failed.length,
                        names: result.failed.join(', '),
                        defaultValue: 'Downloaded {{success}} credential(s); {{failed}} failed: {{names}}',
                    }),
                    'warning'
                )
            }
        } finally {
            setBatchGeneration(previous => (previous === generation ? null : previous))
        }
    }, [authFiles, selectedVisibleKeys, selectedVisibleCount, showNotification, t])

    const handleBatchRefresh = useCallback(async () => {
        if (selectedVisibleCount === 0) {
            return
        }
        const {
            identifiers: refreshableItems,
            skippedDisabled,
            skippedUnsupported,
            skippedAmbiguous,
        } = authFileRefreshIdentifiers(
            authFiles,
            selectedVisibleKeys,
            googleUltraAvailable,
            useQuotaStore.getState().kimiQuota
        )
        if (refreshableItems.length === 0) {
            const reason =
                skippedUnsupported > 0
                    ? 'credentials.batch_refresh_none_supported'
                    : 'credentials.batch_refresh_disabled_only'
            showNotification(
                t(skippedAmbiguous > 0 ? 'credentials.batch_refresh_requires_all_identities' : reason),
                'warning'
            )
            return
        }
        const generation = apiClient.getAuthGeneration()
        setBatchGeneration(generation)
        try {
            await quotaScheduler.refreshMany(refreshableItems)
            if (generation !== apiClient.getAuthGeneration()) {
                return
            }
            let refreshFailed = false
            await refresh(() => {
                refreshFailed = true
            })
            if (generation !== apiClient.getAuthGeneration()) {
                return
            }
            if (!refreshFailed) {
                markRefreshed()
            }
            if (skippedDisabled > 0) {
                showNotification(
                    t('credentials.batch_refresh_skipped_disabled', {
                        count: skippedDisabled,
                        defaultValue:
                            'Skipped {{count}} disabled credential(s). Use the card ' +
                            'refresh button to verify one disabled account manually.',
                    }),
                    'warning'
                )
            }
            if (skippedUnsupported > 0) {
                showNotification(
                    t('credentials.batch_refresh_skipped_unsupported', { count: skippedUnsupported }),
                    'warning'
                )
            }
            if (skippedAmbiguous > 0) {
                showNotification(t('credentials.batch_refresh_requires_all_identities'), 'warning')
            }
        } finally {
            setBatchGeneration(previous => (previous === generation ? null : previous))
        }
    }, [
        authFiles,
        selectedVisibleKeys,
        selectedVisibleCount,
        googleUltraAvailable,
        quotaScheduler,
        refresh,
        markRefreshed,
        showNotification,
        t,
    ])

    const handleBatchSetDisabled = useCallback(
        async (disabled: boolean) => {
            if (selectedVisibleCount === 0 || batchBusy) {
                return
            }
            const generation = apiClient.getAuthGeneration()
            if (
                Array.from(useAuthFileStatusStore.getState().requests.values()).some(
                    request => request.generation === generation
                )
            ) {
                showNotification(t('credentials.status_update_in_progress'), 'warning')
                return
            }
            const results = await Promise.allSettled(
                selectedVisibleAuthFiles.map(file => authFilesApi.setStatus(file.name, disabled, file.authIndex))
            )
            if (generation !== apiClient.getAuthGeneration()) {
                return
            }
            const failed = results.flatMap((result, index) => {
                if (result.status === 'fulfilled') {
                    return []
                }
                const file = selectedVisibleAuthFiles[index]
                const label = `${file.name}${file.authIndex == null ? '' : ` (${file.authIndex})`}`
                const reason = result.reason instanceof Error ? result.reason.message : String(result.reason)
                return [`${label}: ${reason}`]
            })
            const mutations = results.flatMap<AuthFileMutation>((result, index) => {
                if (result.status !== 'fulfilled') {
                    return []
                }
                const file = selectedVisibleAuthFiles[index]
                return [
                    {
                        kind: 'status',
                        names: [file.name],
                        authIndex: file.authIndex,
                        disabled: result.value.disabled,
                    },
                ]
            })
            let refreshFailed = false
            await completeMutation(mutations, () => {
                refreshFailed = true
            })
            if (generation !== apiClient.getAuthGeneration()) {
                return
            }
            if (!refreshFailed) {
                markRefreshed()
            }
            if (failed.length === 0) {
                showNotification(t('common.success'), 'success')
            } else {
                showNotification(
                    t('credentials.batch_status_partial', {
                        success: results.length - failed.length,
                        total: results.length,
                        details: failed.join('; '),
                    }),
                    failed.length === results.length ? 'error' : 'warning'
                )
            }
        },
        [
            selectedVisibleAuthFiles,
            selectedVisibleCount,
            batchBusy,
            completeMutation,
            markRefreshed,
            showNotification,
            t,
        ]
    )

    const fileEditor = isCurrentLayer && editFileName !== null && (
        <CredentialFileEditor
            key={`${authGeneration}:${editFileKey}`}
            name={editFileName}
            file={fileToEdit}
            loadError={!fileToEdit && !loading && !refreshing ? error || t('auth_files.edit_file_missing') : undefined}
            disableControls={disableFileControls || !fileToEdit}
            fullPage={!editorPresentation}
            completeMutation={completeMutation}
            onClose={closeAuthFileEditor}
        />
    )
    if (fileEditor && !editorPresentation) {
        return fileEditor
    }

    const refreshingCredentials = loading || refreshing || isRefreshing
    const runtimeStatusFilter = statusFilter === 'error' || statusFilter === 'exhausted'
    const showQuotaGrid = quotaSort === 'soonest' && typeFilter !== 'api-key'
    const showVendors = quotaSort === 'grouped' || typeFilter !== 'auth-file'
    const groupedVendors = visibleVendors.filter(
        vendor => quotaSort === 'grouped' || (vendorData.get(vendor.id)?.apiKeys.length ?? 0) > 0
    )
    const noApiKeys =
        typeFilter === 'api-key' &&
        visibleVendors.length > 0 &&
        !visibleVendors.some(vendor => vendorData.get(vendor.id)?.apiKeys.length)
    const listedVendors =
        noApiKeys || (typeFilter === 'api-key' && selectedVendors.length > 0) ? visibleVendors : groupedVendors
    return (
        <div className={styles.page}>
            <div className={styles.header}>
                <h1 className={styles.title}>{t('credentials.page_title')}</h1>
                <div className={styles.headerRight}>
                    {googleUltraOAuth === false && config?.googleUltra && (
                        <Button variant="secondary" onClick={() => navigate('/config?field=google-ultra.client-id')}>
                            {t('auth_login.google_ultra_configure')}
                        </Button>
                    )}
                    <Button variant="secondary" onClick={() => navigate('/credentials/oauth-config')}>
                        {t('config_management.oauth_config_title')}
                    </Button>
                    {lastRefreshedAt && (
                        <span className={styles.lastUpdated}>
                            {t('credentials.last_updated')} {formatTime(lastRefreshedAt)}
                        </span>
                    )}
                    {refreshingCredentials && <span className="loading-spinner" aria-hidden="true" />}
                </div>
            </div>

            <Tabs
                items={[
                    { value: 'credentials', label: t('credentials.tab_credentials', { defaultValue: '凭证列表' }) },
                    { value: 'inspection', label: t('credentials.tab_inspection', { defaultValue: '账号巡检' }) },
                ]}
                activeValue={activeTab}
                onChange={handleTabChange}
                ariaLabel={t('credentials.page_title')}
            />

            {activeTab === 'credentials' && (
                <div className={styles.toolbar}>
                    <div className={styles.filterFields}>
                        <Input
                            value={searchQuery}
                            onChange={e => setSearchQuery(e.target.value)}
                            placeholder={t('auth_files.search_placeholder')}
                            aria-label={t('auth_files.search_placeholder')}
                            className={styles.searchInput}
                            leftElement={<IconSearch size={14} />}
                        />
                        <MultiSelect
                            values={selectedVendors}
                            options={vendorOptions}
                            onChange={setSelectedVendors}
                            placeholder={t('credentials.vendor_filter_all')}
                            allLabel={t('credentials.vendor_filter_all')}
                            ariaLabel={t('credentials.vendor_filter_all')}
                        />
                        <Select
                            value={quotaSort}
                            onChange={value => {
                                setQuotaSort(value === 'soonest' ? 'soonest' : 'grouped')
                                setQuotaPage(1)
                            }}
                            options={[
                                { value: 'grouped', label: t('credentials.sort_grouped') },
                                { value: 'soonest', label: t('credentials.quota_soonest_recovery') },
                            ]}
                            ariaLabel={t('auth_files.sort_label')}
                        />
                        <Select
                            value={quotaFilter}
                            onChange={value => {
                                setQuotaFilter(value as QuotaFilter)
                                if (value !== 'all') {
                                    setTypeFilter('auth-file')
                                }
                            }}
                            options={(['all', 'missing', 'stale', 'failed', 'low', 'relogin'] as const).map(value => ({
                                value,
                                label: t(`quota_tools.filter_${value}`),
                            }))}
                            ariaLabel={t('quota_tools.filter_all')}
                        />
                    </div>
                    {reloginCount > 0 && (
                        <Button variant="secondary" size="sm" onClick={focusSignIn}>
                            {t('quota_tools.relogin_count', { count: reloginCount })}
                        </Button>
                    )}
                    <div className={styles.filterRow}>
                        <div className={styles.filterGroup}>
                            {(
                                [
                                    'all',
                                    'available',
                                    'exhausted',
                                    'error',
                                    'disabled',
                                    'problem',
                                    'disabled-problem',
                                ] as const
                            ).map(status => (
                                <Button
                                    key={status}
                                    variant={statusFilter === status ? 'primary' : 'ghost'}
                                    aria-pressed={statusFilter === status}
                                    size="sm"
                                    onClick={() => setStatusFilter(status)}
                                >
                                    {t(`credentials.filter_${status}`)}
                                </Button>
                            ))}
                        </div>
                        <div className={styles.filterGroup}>
                            {(['all', 'api-key', 'auth-file'] as const).map(type => (
                                <Button
                                    key={type}
                                    variant={typeFilter === type ? 'primary' : 'ghost'}
                                    aria-pressed={typeFilter === type}
                                    size="sm"
                                    onClick={() => {
                                        setTypeFilter(type)
                                        if (type !== 'auth-file') {
                                            setQuotaFilter('all')
                                        }
                                    }}
                                >
                                    {t(`credentials.filter_type_${type.replace('-', '_')}`)}
                                </Button>
                            ))}
                        </div>
                        <details className={styles.routingHint}>
                            <summary>{t('credentials.routing_order')}</summary>
                            <div className={styles.filterHint}>{t('credentials.routing_order_hint')}</div>
                        </details>
                    </div>
                </div>
            )}

            {activeTab === 'credentials' && runtimeStatusFilter && (
                <div className={styles.filterHint}>{t('credentials.runtime_status_filter_hint')}</div>
            )}

            {activeTab === 'credentials' && (
                <div className={styles.batchBar} data-selected={selectedVisibleCount > 0}>
                    <div className={styles.batchSummary} aria-live="polite">
                        <span className={styles.batchMode}>{t('credentials.batch_mode')}</span>
                        <span className={styles.batchCount}>
                            {t('credentials.batch_selected', {
                                selected: selectedVisibleCount,
                                total: visibleAuthFileKeys.length,
                            })}
                        </span>
                    </div>
                    <div className={styles.batchActionPanel}>
                        <div
                            className={`${styles.batchGroup} ${styles.batchSelectionControls}`}
                            role="group"
                            aria-label={t('credentials.batch_selection_controls', {
                                defaultValue: 'Selection controls',
                            })}
                        >
                            <span className={styles.batchGroupLabel}>
                                {t('credentials.batch_selection_label', { defaultValue: '选择' })}
                            </span>
                            <div className={styles.batchButtonRow}>
                                <Button variant="ghost" size="sm" onClick={handleSelectAll}>
                                    {t('credentials.batch_select_all')}
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => setSelectedItems(new Set(dueItems))}
                                    disabled={!dueItems.length || batchBusy}
                                >
                                    {t('quota_tools.select_due', { count: dueItems.length })}
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={handleDeselectAll}
                                    disabled={selectedItems.size === 0}
                                >
                                    {t('credentials.batch_deselect_all')}
                                </Button>
                            </div>
                        </div>
                        <div
                            className={`${styles.batchGroup} ${styles.batchRegularActions} ${
                                selectedVisibleCount === 0 ? styles.batchGroupDisabled : ''
                            }`}
                            role="group"
                            aria-label={t('credentials.batch_regular_actions', { defaultValue: 'Regular actions' })}
                        >
                            <span className={styles.batchGroupLabel}>
                                {t('credentials.batch_actions_label', { defaultValue: '批量操作' })}
                            </span>
                            <div className={styles.batchButtonRow}>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={handleBatchRefresh}
                                    disabled={batchActionsDisabled}
                                >
                                    {t('credentials.batch_refresh', { defaultValue: 'Refresh Selected' })}
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={handleBatchDownload}
                                    disabled={batchActionsDisabled}
                                >
                                    {t('auth_files.batch_download', { defaultValue: 'Download Selected' })}
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => handleBatchSetDisabled(false)}
                                    disabled={batchActionsDisabled}
                                >
                                    {t('credentials.batch_enable_selected', { defaultValue: 'Enable Selected' })}
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => handleBatchSetDisabled(true)}
                                    disabled={batchActionsDisabled}
                                >
                                    {t('credentials.batch_disable_selected', { defaultValue: 'Disable Selected' })}
                                </Button>
                            </div>
                        </div>
                    </div>
                    <div
                        className={`${styles.batchGroup} ${styles.batchDangerAction} ${
                            selectedVisibleCount === 0 ? styles.batchGroupDisabled : ''
                        }`}
                        role="group"
                        aria-label={t('credentials.batch_danger_actions', { defaultValue: 'Danger actions' })}
                    >
                        <span className={styles.batchGroupLabel}>{t('credentials.batch_danger_label')}</span>
                        <Button
                            variant="danger"
                            size="sm"
                            fullWidth
                            onClick={handleBatchDelete}
                            disabled={batchActionsDisabled}
                            loading={batchBusy}
                        >
                            {t('credentials.batch_delete')}
                        </Button>
                    </div>
                </div>
            )}

            {(error || failedSections.length > 0 || quotaReadFailed) && (
                <div className={styles.refreshError} role="alert">
                    <span>
                        {t('credentials.refresh_incomplete', {
                            sections: [
                                ...(error ? ['credentials.tab_credentials'] : []),
                                ...failedSections,
                                ...(quotaReadFailed ? ['credentials.quota_section_title'] : []),
                            ]
                                .map(key => t(key))
                                .join(' · '),
                        })}
                        {error && ` · ${error}`}
                    </span>
                    <Button variant="secondary" size="sm" onClick={handleRefresh} disabled={refreshingCredentials}>
                        {t('common.retry')}
                    </Button>
                </div>
            )}

            {activeTab === 'inspection' && (
                <AccountInspectionPanel
                    onCredentialsChanged={handleCredentialsChanged}
                    refreshRef={inspectionRefresh}
                />
            )}

            {fileEditor}

            {activeTab === 'credentials' && quotaSort === 'soonest' && (
                <AuthFileModelsModal
                    file={authFiles.find(file => authFileSelectionKey(file) === modelsFileKey) ?? null}
                    onClose={() => setModelsFileKey(null)}
                />
            )}

            {activeTab === 'credentials' && showQuotaGrid && (
                <>
                    <div
                        className={styles.quotaGrid}
                        aria-busy={loading && authFiles.length === 0}
                        {...quotaViewport.viewportProps}
                    >
                        {paginatedQuotaFiles.map((file, index) => (
                            <AuthFileCardWithQuota
                                key={authFileSelectionKey(file)}
                                file={file}
                                position={(safeQuotaPage - 1) * quotaPageSize + index + 1}
                                scheduler={quotaScheduler}
                                disableControls={disableFileControls}
                                onToggle={toggleAuthFile}
                                onEdit={openAuthFileEditor}
                                onDelete={deleteAuthFile}
                                onDownload={downloadAuthFile}
                                onModels={() => setModelsFileKey(authFileSelectionKey(file))}
                                onRefresh={handleRefresh}
                                selected={selectedItems.has(authFileSelectionKey(file))}
                                onSelect={() => handleToggleSelect(authFileSelectionKey(file))}
                                persistedStatusBar={
                                    (config?.usageStatisticsEnabled !== false && !authIndexUsageLoadFailed) ||
                                    authIndexTimeSeries[String(file.authIndex ?? file['auth_index'] ?? '').trim()] !==
                                        undefined
                                        ? calculateStatusBarDataFromSummaryPoints(
                                              authIndexTimeSeries[
                                                  String(file.authIndex ?? file['auth_index'] ?? '').trim()
                                              ] ?? [],
                                              authIndexUsageWindow.startMs,
                                              authIndexUsageWindow.bucketDurationMs,
                                              authIndexUsageWindow.bucketCount
                                          )
                                        : undefined
                                }
                            />
                        ))}
                    </div>
                    {!loading && sortedQuotaFiles.length === 0 && (
                        <div className={styles.error}>{t('credentials.no_filter_results')}</div>
                    )}
                    <Pagination
                        total={sortedQuotaFiles.length}
                        page={safeQuotaPage}
                        pageSize={quotaPageSize}
                        pageSizeOptions={[...new Set([quotaPageSize, 24, 48, 96])].sort((a, b) => a - b)}
                        onPageChange={page => {
                            quotaViewport.rememberPage()
                            setQuotaPage(page)
                        }}
                        onPageSizeChange={size => {
                            setQuotaPageSize(size)
                            setQuotaPage(1)
                        }}
                    />
                </>
            )}

            {activeTab === 'credentials' && showVendors && (
                <div className={styles.vendorList} aria-busy={loading && authFiles.length === 0}>
                    {noApiKeys && !loading && !error && (
                        <div className={styles.filterHint} role="status">
                            {t('credentials.no_matching_api_keys')}
                        </div>
                    )}
                    {listedVendors.map(vendor => (
                        <div
                            key={vendor.id}
                            draggable
                            onDragStart={() => {
                                dragVendorRef.current = vendor.id
                            }}
                            onDragOver={e => {
                                e.preventDefault()
                            }}
                            onDrop={() => {
                                const from = dragVendorRef.current
                                if (!from || from === vendor.id) {
                                    return
                                }
                                const order = vendors.map(v => v.id)
                                const fromIdx = order.indexOf(from)
                                const toIdx = order.indexOf(vendor.id)
                                if (fromIdx === -1 || toIdx === -1) {
                                    return
                                }
                                order.splice(fromIdx, 1)
                                order.splice(toIdx, 0, from)
                                localStorage.setItem(CREDENTIALS_VENDOR_ORDER_KEY, JSON.stringify(order))
                                setVendorOrder(order)
                            }}
                        >
                            <VendorSection
                                vendor={vendor}
                                data={vendorData.get(vendor.id) ?? { apiKeys: [], authFiles: [] }}
                                aliases={aliases}
                                onAliasChange={handleAliasChange}
                                disableControls={disableFileControls}
                                onRefresh={handleRefresh}
                                onAuthFileMutation={completeMutation}
                                onAuthFileEdit={openAuthFileEditor}
                                searchQuery={searchQuery}
                                statusFilter={statusFilter}
                                initialListPreferences={initialUIState}
                                typeFilter={quotaSort === 'soonest' ? 'api-key' : typeFilter}
                                selectedItems={selectedItems}
                                onToggleSelect={handleToggleSelect}
                                onSelectVendorFiles={handleSelectVendorFiles}
                                onVisibleAuthFilesChange={handleVisibleAuthFilesChange}
                                quotaStatusMap={quotaStatusMap}
                                quota={quota}
                                authIndexUsageStats={authIndexUsageStats}
                                authIndexTimeSeries={authIndexTimeSeries}
                                authIndexUsageWindow={authIndexUsageWindow}
                                authIndexUsageLoadFailed={authIndexUsageLoadFailed}
                                usageStatisticsEnabled={config?.usageStatisticsEnabled}
                                accountHealthByAuthIndex={accountHealthByAuthIndex}
                                accountHealthLoadFailed={accountHealthLoadFailed}
                                scheduler={quotaScheduler}
                            />
                        </div>
                    ))}
                    {visibleVendors.length === 0 && !loading && (
                        <div className={styles.error}>{t('credentials.no_filter_results')}</div>
                    )}
                </div>
            )}

            {activeTab === 'credentials' && <GlobalSettings config={config} disableControls={loading} />}
        </div>
    )
}

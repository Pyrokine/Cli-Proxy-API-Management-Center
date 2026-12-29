import { usePageTransitionLayer } from '@/components/common/PageTransitionLayer'
import { type ConfigFieldSearchEntry, findConfigFieldById } from '@/components/config/configSearchIndex'
import { DiffModal } from '@/components/config/DiffModal'
import { VisualConfigEditor } from '@/components/config/VisualConfigEditor'
import { ConfigYamlFieldCatalog } from '@/components/config/YamlConfigFields'
import { Button } from '@/components/ui/Button'
import { IconCheck, IconChevronDown, IconChevronUp, IconRefreshCw, IconSearch, IconX } from '@/components/ui/icons'
import { Input } from '@/components/ui/Input'
import { Tabs } from '@/components/ui/Tabs'
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh'
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard'
import { useVisualConfig } from '@/hooks/useVisualConfig'
import { getConfigRestartFields } from '@/hooks/visualConfigCodec'
import { isYamlConfigFieldAvailable, type YamlConfigField, yamlConfigField } from '@/hooks/visualConfigFields'
import i18n from '@/i18n'
import { artifactsApi } from '@/services/api/artifacts'
import { oauthModelAliasEditorApi } from '@/services/api/authFiles'
import { apiClient, mutationReceiptError } from '@/services/api/client'
import { configFileApi as fullConfigFileApi, type ConfigValidationError } from '@/services/api/configFile'
import { logsApi } from '@/services/api/logs'
import { usageApi } from '@/services/api/usage'
import { useAuthStore, useConfigStore, useNotificationStore, useThemeStore } from '@/stores'
import type { ApiError } from '@/types/api'
import type { VisualConfigRuntimeInfo, VisualConfigValues } from '@/types/visualConfig'
import { activeConfigYaml, type ConfigYamlEncoding, mergeConfigYamlSuffix } from '@/utils/configYaml'
import { yaml } from '@codemirror/lang-yaml'
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search'
import { type EditorView, keymap, type ViewUpdate } from '@codemirror/view'
import CodeMirror, { ReactCodeMirrorRef } from '@uiw/react-codemirror'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'
import { parseDocument } from 'yaml'
import { ConfigEditorRevisionState, type ConfigRevisionSnapshot } from './configEditorRevision'
import styles from './ConfigPage.module.scss'
import { findYamlFieldRange, findYamlSearchMatch } from './configYamlSearch'

type ConfigEditorTab = 'visual' | 'source'

type ConfigFieldJumpRequest = Readonly<{
    key: string
    entry: ConfigFieldSearchEntry
}>

type ConfigEditorApi = (typeof fullConfigFileApi & { scopedToAliases?: false }) | typeof oauthModelAliasEditorApi

type PreparedConfigSave = Readonly<{
    revision: ConfigRevisionSnapshot
    origin: ConfigEditorTab
    content: string
    serverYaml: string
    diffOriginalYaml: string
    serverEtag: string
    encoding?: ConfigYamlEncoding
    validationPassed?: boolean
}>

function apiErrorStatus(error: unknown): number | undefined {
    if (error === null || typeof error !== 'object' || !('status' in error)) {
        return undefined
    }
    const status = (error as { status?: unknown }).status
    return typeof status === 'number' ? status : undefined
}

const SEARCH_ICON_SIZE = 16

export function ConfigPage({ scope }: { scope?: 'oauth' | 'model-aliases' } = {}) {
    const configFileApi: ConfigEditorApi = scope === 'model-aliases' ? oauthModelAliasEditorApi : fullConfigFileApi
    const { t } = useTranslation()
    const location = useLocation()
    const navigate = useNavigate()
    const showNotification = useNotificationStore(state => state.showNotification)
    const showConfirmation = useNotificationStore(state => state.showConfirmation)
    const connectionStatus = useAuthStore(state => state.connectionStatus)
    const pluginsAvailable = useAuthStore(state => state.serverFeatures.plugins === true)
    const payloadReplaceAvailable = useAuthStore(state => state.serverFeatures.payload_replace === true)
    const serverFeatures = useAuthStore(state => state.serverFeatures)
    const deploymentSettingsAvailable = serverFeatures.deployment_config_settings === true
    const apiBase = useAuthStore(state => state.apiBase)
    const authGeneration = useAuthStore(() => apiClient.getAuthGeneration())
    const mountedRef = useRef(true)
    const pageLayer = usePageTransitionLayer()
    const pageActiveRef = useRef(true)
    pageActiveRef.current = !pageLayer || pageLayer.status === 'current'
    const isCurrentConnection = useCallback(
        () => mountedRef.current && pageActiveRef.current && authGeneration === apiClient.getAuthGeneration(),
        [authGeneration]
    )

    const clearConfigCache = useConfigStore(state => state.clearCache)

    const fetchConfig = useConfigStore(state => state.fetchConfig)

    const resolvedTheme = useThemeStore(state => state.resolvedTheme)

    const requestedField = useMemo(() => {
        const field = new URLSearchParams(location.search).get('field')
        if (!field || (field === 'payloadReplaceRules' && !payloadReplaceAvailable)) {
            return undefined
        }
        if (!isYamlConfigFieldAvailable(yamlConfigField(field), serverFeatures)) {
            return undefined
        }
        return findConfigFieldById(field)
    }, [location.search, payloadReplaceAvailable, serverFeatures])

    const {
        visualValues,
        baselineValues,
        visualDirty,
        visualParseError,
        validationErrors: visualValidationErrors,
        visualHasPayloadValidationErrors,
        loadVisualValuesFromYaml,
        applyVisualChangesToYaml,
        setVisualValues,
    } = useVisualConfig()

    const [activeTab, setActiveTab] = useState<ConfigEditorTab>(() => {
        if (scope || requestedField) {
            return 'visual'
        }
        const saved = localStorage.getItem('config-management:tab')
        if (saved === 'visual' || saved === 'source') {
            return saved
        }
        return 'visual'
    })

    const [content, setContent] = useState('')

    const [loading, setLoading] = useState(true)

    const [saving, setSaving] = useState(false)

    const [saveNeedsReload, setSaveNeedsReload] = useState(false)

    const [error, setError] = useState('')

    const [saveError, setSaveError] = useState('')

    const [dirty, setDirty] = useState(false)

    const [diffModalOpen, setDiffModalOpen] = useState(false)

    const [diffOriginalYaml, setDiffOriginalYaml] = useState('')

    const [mergedYaml, setMergedYaml] = useState('')

    const [validationWarnings, setValidationWarnings] = useState<string[]>([])

    const [validationErrors, setValidationErrors] = useState<ConfigValidationError[]>([])

    const previewWarnings = useMemo(() => {
        const fields = diffModalOpen ? getConfigRestartFields(diffOriginalYaml, mergedYaml).join(', ') : ''
        return fields
            ? [
                  ...validationWarnings,
                  t('config_management.restart_preview', {
                      fields,
                      defaultValue: 'These settings take effect after restarting the service: {{fields}}',
                  }),
              ]
            : validationWarnings
    }, [diffModalOpen, diffOriginalYaml, mergedYaml, t, validationWarnings])

    const [runtimeInfo, setRuntimeInfo] = useState<VisualConfigRuntimeInfo>({
        logSize: { status: 'loading' },
        usageDbSize: { status: 'loading' },
        imageArtifactCacheSize: { status: 'loading' },
    })

    // Search state
    const [searchQuery, setSearchQuery] = useState('')

    const [lastSearch, setLastSearch] = useState<{
        query: string
        content: string
        current: number
        total: number
    } | null>(null)
    const searchResults = lastSearch?.query === searchQuery && lastSearch.content === content ? lastSearch : null

    const editorRef = useRef<ReactCodeMirrorRef>(null)
    const sourceFieldRef = useRef<YamlConfigField | null>(null)

    const floatingActionsRef = useRef<HTMLDivElement>(null)

    const revisionStateRef = useRef(new ConfigEditorRevisionState(() => apiClient.getAuthGeneration()))

    const aliasRevisionRef = useRef('')

    const runtimeRequestSequenceRef = useRef(0)

    const preparedSaveRef = useRef<PreparedConfigSave | null>(null)

    const isDirtyRef = useRef(false)

    const handledFieldRequestRef = useRef('')

    const pendingFieldRequestRef = useRef('')

    const [fieldJumpRequest, setFieldJumpRequest] = useState<ConfigFieldJumpRequest | null>(null)
    const validationJumpSequenceRef = useRef(0)

    const editorRevision = revisionStateRef.current.snapshot()
    const disableControls = connectionStatus !== 'connected' || editorRevision.authGeneration !== authGeneration

    const isDirty = dirty || visualDirty
    isDirtyRef.current = isDirty
    const { allowNextNavigation } = useUnsavedChangesGuard({
        enabled: isDirty && !disableControls,
        shouldBlock: isDirty,
        dialog: {
            title: t('common.unsaved_changes_title'),
            message: t('common.unsaved_changes_message'),
            confirmText: t('common.leave'),
            cancelText: t('common.stay'),
            variant: 'danger',
        },
    })
    const hasVisualModeError = !!visualParseError && (activeTab === 'visual' || !dirty)
    const hasVisualValidationErrors =
        activeTab === 'visual' &&
        (Object.values(visualValidationErrors).some(Boolean) || visualHasPayloadValidationErrors)
    const loadRuntimeInfo = useCallback(
        async (reportFailure = false) => {
            if (!isCurrentConnection() || configFileApi.scopedToAliases) {
                return
            }
            ++runtimeRequestSequenceRef.current
            const sequence = runtimeRequestSequenceRef.current
            const generation = apiClient.getAuthGeneration()
            setRuntimeInfo({
                logSize: { status: 'loading' },
                usageDbSize: { status: 'loading' },
                imageArtifactCacheSize: { status: 'loading' },
            })

            const [logSizeResult, usageDbSizeResult, imageArtifactCacheSizeResult] = await Promise.allSettled([
                logsApi.fetchLogSize(),
                usageApi.getDBSize(),
                artifactsApi.fetchImageArtifactCacheSize(),
            ])
            if (
                !isCurrentConnection() ||
                sequence !== runtimeRequestSequenceRef.current ||
                generation !== apiClient.getAuthGeneration()
            ) {
                return
            }

            setRuntimeInfo({
                logSize:
                    logSizeResult.status === 'fulfilled'
                        ? {
                              status: 'ready',
                              totalBytes: logSizeResult.value.total_bytes ?? 0,
                              fileCount: logSizeResult.value.file_count ?? 0,
                          }
                        : { status: 'error' },
                usageDbSize:
                    usageDbSizeResult.status === 'fulfilled'
                        ? {
                              status: 'ready',
                              sizeBytes: usageDbSizeResult.value.size_bytes ?? 0,
                              maxSizeBytes: usageDbSizeResult.value.max_size_bytes ?? undefined,
                              warningThresholdPct: usageDbSizeResult.value.warning_threshold_pct ?? undefined,
                              warning: Boolean(usageDbSizeResult.value.warning),
                              capped: Boolean(usageDbSizeResult.value.capped),
                          }
                        : { status: 'error' },
                imageArtifactCacheSize:
                    imageArtifactCacheSizeResult.status === 'fulfilled'
                        ? {
                              status: 'ready',
                              totalBytes: imageArtifactCacheSizeResult.value.total_bytes ?? 0,
                              fileCount: imageArtifactCacheSizeResult.value.file_count ?? 0,
                          }
                        : { status: 'error' },
            })
            if (reportFailure) {
                const failed = [logSizeResult, usageDbSizeResult, imageArtifactCacheSizeResult].find(
                    result => result.status === 'rejected'
                )
                if (failed?.status === 'rejected') {
                    throw failed.reason
                }
            }
        },
        [configFileApi.scopedToAliases, isCurrentConnection]
    )

    const clearPreparedSave = useCallback(() => {
        if (!isCurrentConnection()) {
            return
        }
        preparedSaveRef.current = null
        setDiffModalOpen(false)
    }, [isCurrentConnection])

    const getValidationErrorAction = (field: string) => {
        const canJump = !scope && activeTab === 'visual' && !disableControls
        if (!canJump || !payloadReplaceAvailable || !/^payload\.replace(?:$|\[\d+\](?:$|\.))/u.test(field)) {
            return undefined
        }
        const entry = findConfigFieldById('payloadReplaceRules')
        if (!entry) {
            return undefined
        }
        return () => {
            if (!isCurrentConnection() || saving || !preparedSaveRef.current) {
                return
            }
            clearPreparedSave()
            ++validationJumpSequenceRef.current
            setFieldJumpRequest({ key: `validation:${validationJumpSequenceRef.current}`, entry })
        }
    }

    const markDraftChanged = useCallback(() => {
        if (!isCurrentConnection()) {
            return
        }
        revisionStateRef.current.markDraftChanged()
        isDirtyRef.current = true
        clearPreparedSave()
    }, [clearPreparedSave, isCurrentConnection])

    const handleVisualChange = useCallback(
        (values: Partial<VisualConfigValues>) => {
            if (!isCurrentConnection() || saveNeedsReload) {
                return
            }
            markDraftChanged()
            setVisualValues(values)
        },
        [isCurrentConnection, markDraftChanged, saveNeedsReload, setVisualValues]
    )

    const loadConfig = useCallback(
        async (discardDraft = false, reportFailure = false) => {
            if (!isCurrentConnection()) {
                return
            }
            const request = revisionStateRef.current.beginLoad()
            if (!revisionStateRef.current.isCurrentGeneration(request)) {
                return
            }
            setLoading(true)
            setError('')
            try {
                const snapshot = await configFileApi.fetchConfigYaml()
                const merged = snapshot.content
                if (!isCurrentConnection() || !revisionStateRef.current.isCurrentRequest(request)) {
                    return
                }

                preparedSaveRef.current = null
                setDiffModalOpen(false)
                setDiffOriginalYaml(snapshot.content)
                if (isDirtyRef.current && !discardDraft) {
                    revisionStateRef.current.observeServerRevision()
                    return
                }

                revisionStateRef.current.acceptServerRevision()
                if (configFileApi.scopedToAliases) {
                    aliasRevisionRef.current = snapshot.etag
                }
                isDirtyRef.current = false
                revisionStateRef.current.resetSource(snapshot.content)
                setSaveNeedsReload(false)
                setContent(merged)
                setDirty(false)
                setMergedYaml(merged)
                setValidationWarnings([])
                setValidationErrors([])
                loadVisualValuesFromYaml(merged, snapshot.content)
            } catch (err: unknown) {
                if (!isCurrentConnection() || !revisionStateRef.current.isCurrentRequest(request)) {
                    return
                }
                let message: string
                if (configFileApi.scopedToAliases && apiErrorStatus(err) === 404) {
                    message = i18n.t('oauth_model_alias.upgrade_required_desc')
                } else {
                    message = err instanceof Error ? err.message : i18n.t('notification.refresh_failed')
                }
                setError(message)
                if (configFileApi.scopedToAliases || (scope === 'oauth' && request.draftBaseRevision === 0)) {
                    setSaveNeedsReload(true)
                }
                if (reportFailure) {
                    throw err
                }
            } finally {
                if (revisionStateRef.current.isCurrentGeneration(request)) {
                    setLoading(false)
                }
            }
        },
        [configFileApi, isCurrentConnection, loadVisualValuesFromYaml, scope]
    )

    const handleHeaderRefresh = useCallback(async () => {
        const results = await Promise.allSettled([
            isDirtyRef.current || saving ? undefined : loadConfig(false, true),
            loadRuntimeInfo(true),
        ])
        const failed = results.find(result => result.status === 'rejected')
        if (failed?.status === 'rejected') {
            throw failed.reason
        }
    }, [loadConfig, loadRuntimeInfo, saving])
    useHeaderRefresh(pageActiveRef.current && !disableControls ? handleHeaderRefresh : null)

    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
        }
    }, [])

    useEffect(() => {
        const revisions = revisionStateRef
        const preparedSaves = preparedSaveRef
        const runtimeRequests = runtimeRequestSequenceRef
        let cancelled = false
        queueMicrotask(() => {
            if (cancelled || authGeneration !== apiClient.getAuthGeneration()) {
                return
            }
            if (revisions.current.snapshot().authGeneration !== authGeneration) {
                revisions.current.invalidate()
                revisions.current = new ConfigEditorRevisionState(() => apiClient.getAuthGeneration())
                preparedSaves.current = null
                isDirtyRef.current = false
                setContent('')
                setDirty(false)
                setSaving(false)
                setSaveNeedsReload(false)
                setDiffModalOpen(false)
                setDiffOriginalYaml('')
                setMergedYaml('')
                setValidationWarnings([])
                setValidationErrors([])
                loadVisualValuesFromYaml('')
            }
            if (connectionStatus !== 'connected') {
                setLoading(false)
                return
            }
            void loadConfig()
            void loadRuntimeInfo()
        })
        return () => {
            cancelled = true
            revisions.current.invalidate()
            preparedSaves.current = null
            ++runtimeRequests.current
        }
    }, [apiBase, authGeneration, connectionStatus, loadConfig, loadRuntimeInfo, loadVisualValuesFromYaml])

    useEffect(() => {
        if (activeTab !== 'visual' || !visualParseError) {
            return
        }

        queueMicrotask(() => {
            if (!isCurrentConnection()) {
                return
            }
            setActiveTab('source')
            localStorage.setItem('config-management:tab', 'source')
            showNotification(
                t('config_management.visual_mode_unavailable_detail', { message: visualParseError }),
                'error'
            )
        })
    }, [activeTab, isCurrentConnection, showNotification, t, visualParseError])

    const requireAliasReload = () => {
        setDiffModalOpen(false)
        setSaveNeedsReload(true)
        setError(
            t('config_management.oauth_aliases_changed', {
                defaultValue: 'OAuth model aliases changed. Your draft is retained. Reload before saving again.',
            })
        )
    }

    const handleConfirmSave = async () => {
        if (!isCurrentConnection()) {
            return
        }
        const prepared = preparedSaveRef.current
        const blocked = disableControls || saveNeedsReload || prepared?.validationPassed === false
        if (blocked || !prepared || !revisionStateRef.current.matches(prepared.revision)) {
            clearPreparedSave()
            return
        }

        const request = revisionStateRef.current.beginSave()
        setSaveError('')
        setSaving(true)
        try {
            const restartFields = getConfigRestartFields(prepared.serverYaml, prepared.content)
            const saveResult: Awaited<ReturnType<typeof fullConfigFileApi.saveConfigYaml>> =
                configFileApi.scopedToAliases
                    ? await configFileApi.saveConfigYaml(prepared.content, prepared.serverEtag, prepared.serverYaml)
                    : await configFileApi.saveConfigYaml(
                          prepared.content,
                          prepared.serverEtag,
                          ...(prepared.encoding ? ([prepared.encoding] as const) : [])
                      )
            if (!revisionStateRef.current.isCurrentRequest(request)) {
                return
            }

            let readback: Awaited<ReturnType<typeof configFileApi.fetchConfigYaml>> | undefined
            if (saveResult.mutation || configFileApi.scopedToAliases) {
                try {
                    readback = await configFileApi.fetchConfigYaml()
                } catch (error: unknown) {
                    const cause = error instanceof Error ? error : new Error(String(error))
                    // noinspection ExceptionCaughtLocallyJS
                    throw Object.assign(configFileApi.scopedToAliases ? new Error(cause.message, { cause }) : cause, {
                        mutation: saveResult.mutation,
                    })
                }
                if (!revisionStateRef.current.isCurrentRequest(request)) {
                    return
                }
                if (configFileApi.scopedToAliases) {
                    aliasRevisionRef.current = readback.etag
                }
            }
            const confirmedContent = readback?.content ?? prepared.content
            preparedSaveRef.current = null
            revisionStateRef.current.acceptServerRevision()
            isDirtyRef.current = false
            setDirty(false)
            setDiffModalOpen(false)
            revisionStateRef.current.resetSource(confirmedContent)
            setContent(confirmedContent)
            setDiffOriginalYaml(confirmedContent)
            setMergedYaml(confirmedContent)
            setValidationWarnings([])
            setValidationErrors([])
            loadVisualValuesFromYaml(confirmedContent, confirmedContent)
            allowNextNavigation()
            showNotification(t('config_management.save_success'), 'success')
            if (saveResult.mutation && !saveResult.mutation.result) {
                showNotification(mutationReceiptError(saveResult.mutation).message, 'warning')
            }
            if (saveResult.cleanupError) {
                showNotification(
                    t('config_management.cleanup_warning', { message: saveResult.cleanupError }),
                    'warning'
                )
            }
            if (restartFields.length === 1 && restartFields[0] === 'commercial-mode') {
                showNotification(t('notification.commercial_mode_restart_required'), 'warning')
            } else if (restartFields.length) {
                showNotification(
                    t('config_management.restart_saved', {
                        fields: restartFields.join(', '),
                        defaultValue: 'Saved. Restart the service to apply: {{fields}}',
                    }),
                    'warning'
                )
            }
            void loadRuntimeInfo()
            if (!scope && deploymentSettingsAvailable) {
                useAuthStore
                    .getState()
                    .refreshServerVersion()
                    .catch((error: unknown) => {
                        if (isCurrentConnection()) {
                            const detail = error instanceof Error ? error.message : String(error)
                            showNotification(`${t('notification.refresh_failed')}: ${detail}`, 'warning')
                        }
                    })
            }

            const refreshRequest = revisionStateRef.current.beginLoad()
            try {
                clearConfigCache()
                await fetchConfig(undefined, true)
                if (configFileApi.scopedToAliases || !revisionStateRef.current.isCurrentRequest(refreshRequest)) {
                    return
                }

                const latestSnapshot: Awaited<ReturnType<typeof fullConfigFileApi.fetchConfigYaml>> =
                    readback ?? (await configFileApi.fetchConfigYaml())
                const latestMerged = latestSnapshot.content
                if (!revisionStateRef.current.isCurrentRequest(refreshRequest)) {
                    return
                }

                revisionStateRef.current.acceptServerRevision()
                isDirtyRef.current = false
                revisionStateRef.current.resetSource(latestSnapshot.content)
                setContent(latestMerged)
                setDiffOriginalYaml(latestSnapshot.content)
                setMergedYaml(latestMerged)
                loadVisualValuesFromYaml(latestMerged, latestSnapshot.content)
            } catch (refreshError: unknown) {
                if (!revisionStateRef.current.isCurrentRequest(refreshRequest)) {
                    return
                }
                const message = refreshError instanceof Error ? refreshError.message : ''
                showNotification(`${t('notification.refresh_failed')}: ${message}`, 'warning')
            }
        } catch (err: unknown) {
            if (!revisionStateRef.current.isCurrentRequest(request)) {
                return
            }
            if (apiErrorStatus(err) === 412) {
                preparedSaveRef.current = null
                if (configFileApi.scopedToAliases) {
                    requireAliasReload()
                    return
                }
                try {
                    const latestSnapshot: Awaited<ReturnType<typeof fullConfigFileApi.fetchConfigYaml>> =
                        await configFileApi.fetchConfigYaml()
                    if (!revisionStateRef.current.isCurrentRequest(request)) {
                        return
                    }

                    setDiffOriginalYaml(latestSnapshot.content)
                    let nextMergedYaml = mergeConfigYamlSuffix(
                        prepared.content,
                        prepared.serverYaml,
                        latestSnapshot.content
                    )
                    let diffOriginal = latestSnapshot.content
                    if (prepared.origin !== 'source') {
                        const latestDocument = parseDocument(activeConfigYaml(latestSnapshot.content))
                        if (latestDocument.errors.length > 0) {
                            const message = t('config_management.visual_mode_latest_yaml_invalid', {
                                message:
                                    latestDocument.errors[0]?.message ??
                                    t('config_management.visual_mode_save_blocked'),
                            })
                            revisionStateRef.current.observeServerRevision()
                            preparedSaveRef.current = null
                            setDiffOriginalYaml(latestSnapshot.content)
                            setMergedYaml(prepared.content)
                            setValidationWarnings([])
                            setValidationErrors([{ field: '', message }])
                            setDiffModalOpen(true)
                            return
                        }
                        nextMergedYaml = applyVisualChangesToYaml(latestSnapshot.content)
                        diffOriginal = latestSnapshot.content
                    }

                    let validation
                    try {
                        validation = await configFileApi.validateConfigYaml(
                            nextMergedYaml,
                            latestSnapshot.content,
                            ...(latestSnapshot.encoding ? ([latestSnapshot.encoding] as const) : [])
                        )
                    } catch (validationError: unknown) {
                        if (!revisionStateRef.current.isCurrentRequest(request)) {
                            return
                        }
                        const title = t('config_management.validation_unavailable')
                        const message =
                            validationError instanceof Error ? `${title}: ${validationError.message}` : title
                        revisionStateRef.current.observeServerRevision()
                        preparedSaveRef.current = null
                        setDiffOriginalYaml(diffOriginal)
                        setMergedYaml(nextMergedYaml)
                        setValidationWarnings([])
                        setValidationErrors([{ field: '', message }])
                        setDiffModalOpen(true)
                        return
                    }
                    if (!revisionStateRef.current.isCurrentRequest(request)) {
                        return
                    }

                    const revision = revisionStateRef.current.observeServerRevision()
                    const nextPrepared: PreparedConfigSave = {
                        revision,
                        origin: prepared.origin,
                        content: nextMergedYaml,
                        serverYaml: latestSnapshot.content,
                        diffOriginalYaml: diffOriginal,
                        serverEtag: latestSnapshot.etag,
                        encoding: latestSnapshot.encoding,
                        validationPassed: validation.valid,
                    }
                    preparedSaveRef.current = nextPrepared
                    setDiffOriginalYaml(nextPrepared.diffOriginalYaml)
                    setMergedYaml(nextPrepared.content)
                    setValidationErrors(validation.valid ? [] : (validation.errors ?? []))
                    setValidationWarnings([t('config_management.config_changed'), ...(validation.warnings ?? [])])
                    setDiffModalOpen(true)
                    return
                } catch (reloadError: unknown) {
                    if (!revisionStateRef.current.isCurrentRequest(request)) {
                        return
                    }
                    revisionStateRef.current.observeServerRevision()
                    const title = t('notification.refresh_failed')
                    const message = reloadError instanceof Error ? `${title}: ${reloadError.message}` : title
                    setMergedYaml(prepared.content)
                    setValidationWarnings([])
                    setValidationErrors([{ field: '', message }])
                    setDiffModalOpen(true)
                    return
                }
            }
            const status = apiErrorStatus(err)
            const mutation = (err as ApiError | null)?.mutation
            const cleanupError = (err as { data?: { cleanup_error?: unknown } } | null)?.data?.cleanup_error
            const cleanupWarning =
                typeof cleanupError === 'string' && cleanupError.trim()
                    ? t('config_management.cleanup_warning', { message: cleanupError.trim() })
                    : ''
            const uncertain = status === undefined || status >= 500 || status === 408
            if (mutation?.result?.outcome !== 'rejected' && (mutation || uncertain)) {
                clearPreparedSave()
                if (cleanupWarning) {
                    showNotification(cleanupWarning, 'warning')
                }
                setSaveNeedsReload(true)
                try {
                    const latestSnapshot: Awaited<ReturnType<typeof fullConfigFileApi.fetchConfigYaml>> =
                        await configFileApi.fetchConfigYaml()
                    if (!revisionStateRef.current.isCurrentRequest(request)) {
                        return
                    }
                    setDiffOriginalYaml(latestSnapshot.content)
                    const data = (err as { data?: { error?: unknown } } | null)?.data
                    const replaced =
                        mutation?.result?.outcome === 'partial' &&
                        mutation.result.effects.some(effect => effect.kind === 'configuration.replaced')
                    const directorySyncFailed =
                        status === 503 && data?.error === 'config_directory_sync_failed' && replaced
                    if (directorySyncFailed || (status === 503 && data?.error === 'runtime_sync_failed')) {
                        revisionStateRef.current.acceptServerRevision()
                        revisionStateRef.current.resetSource(latestSnapshot.content)
                        isDirtyRef.current = false
                        setDirty(false)
                        setContent(latestSnapshot.content)
                        setMergedYaml(latestSnapshot.content)
                        setValidationWarnings([])
                        setValidationErrors([])
                        setError('')
                        setSaveNeedsReload(false)
                        loadVisualValuesFromYaml(latestSnapshot.content, latestSnapshot.content)
                        clearConfigCache()
                        if (directorySyncFailed) {
                            showNotification(t('config_management.save_committed_directory_sync_failed'), 'warning')
                        } else {
                            showNotification(t('config_management.save_committed_runtime_failed'), 'error')
                        }
                        try {
                            await fetchConfig(undefined, true)
                        } catch (refreshError: unknown) {
                            if (!revisionStateRef.current.isCurrentGeneration(request)) {
                                return
                            }
                            const message = refreshError instanceof Error ? refreshError.message : ''
                            showNotification(`${t('notification.refresh_failed')}: ${message}`, 'warning')
                        }
                        return
                    }
                } catch (reloadError: unknown) {
                    if (!revisionStateRef.current.isCurrentRequest(request)) {
                        return
                    }
                    const message = reloadError instanceof Error ? reloadError.message : ''
                    showNotification(`${t('notification.refresh_failed')}: ${message}`, 'error')
                }
                const message = mutation
                    ? `${t('config_management.save_result_uncertain')} ${mutationReceiptError(mutation).message}`
                    : t('config_management.save_result_uncertain')
                setError(message)
                showNotification(message, 'error')
                return
            }
            const title = t('notification.save_failed')
            const message = err instanceof Error ? `${title}: ${err.message}` : title
            setSaveError(cleanupWarning ? `${message} ${cleanupWarning}` : message)
        } finally {
            if (revisionStateRef.current.isCurrentGeneration(request)) {
                setSaving(false)
            }
        }
    }

    const handleSave = async () => {
        if (!isCurrentConnection()) {
            return
        }
        if (saveNeedsReload) {
            showNotification(t('config_management.save_result_uncertain'), 'error')
            return
        }
        if (disableControls || !revisionStateRef.current.matches(revisionStateRef.current.snapshot())) {
            clearPreparedSave()
            return
        }
        if (activeTab === 'visual' && revisionStateRef.current.sourceDirty) {
            showNotification(t('config_management.source_changes_before_visual'), 'warning')
            return
        }
        if (activeTab === 'visual' && visualParseError) {
            showNotification(t('config_management.visual_mode_save_blocked'), 'error')
            return
        }

        const mode = activeTab
        const origin: ConfigEditorTab =
            revisionStateRef.current.sourceDirty || revisionStateRef.current.sourceNeedsReload ? 'source' : 'visual'
        const request = revisionStateRef.current.beginSave()
        preparedSaveRef.current = null
        setDiffModalOpen(false)
        setError('')
        setSaveError('')
        setLoading(false)
        setSaving(true)
        try {
            const latestSnapshot: Awaited<ReturnType<typeof fullConfigFileApi.fetchConfigYaml>> =
                await configFileApi.fetchConfigYaml()
            const latestServerYaml = latestSnapshot.content
            if (!revisionStateRef.current.isCurrentRequest(request)) {
                return
            }
            if (configFileApi.scopedToAliases && latestSnapshot.etag !== aliasRevisionRef.current) {
                requireAliasReload()
                return
            }

            if (origin !== 'source') {
                const latestDocument = parseDocument(activeConfigYaml(latestServerYaml))
                if (latestDocument.errors.length > 0) {
                    revisionStateRef.current.observeServerRevision()
                    setDiffOriginalYaml(latestServerYaml)
                    showNotification(
                        t('config_management.visual_mode_latest_yaml_invalid', {
                            message:
                                latestDocument.errors[0]?.message ?? t('config_management.visual_mode_save_blocked'),
                        }),
                        'error'
                    )
                    return
                }
            }

            const nextMergedYaml = revisionStateRef.current.buildSaveDraft(
                latestServerYaml,
                mode,
                applyVisualChangesToYaml
            )

            let validation
            try {
                const encoding = latestSnapshot.encoding ? ([latestSnapshot.encoding] as const) : []
                validation = configFileApi.scopedToAliases
                    ? await configFileApi.validateConfigYaml(nextMergedYaml)
                    : await configFileApi.validateConfigYaml(nextMergedYaml, latestServerYaml, ...encoding)
            } catch (validationError: unknown) {
                if (!revisionStateRef.current.isCurrentRequest(request)) {
                    return
                }
                const message =
                    validationError instanceof Error
                        ? validationError.message
                        : t('config_management.validation_unavailable')
                revisionStateRef.current.observeServerRevision()
                setDiffOriginalYaml(latestServerYaml)
                setError(t('config_management.validation_unavailable_message', { message }))
                return
            }
            if (!revisionStateRef.current.isCurrentRequest(request)) {
                return
            }

            setValidationErrors(validation.valid ? [] : (validation.errors ?? []))
            setValidationWarnings(validation.warnings ?? [])

            // Normalize the visual diff without replacing the raw server snapshot.
            const diffOriginal = latestServerYaml

            if (diffOriginal === nextMergedYaml) {
                revisionStateRef.current.acceptServerRevision()
                isDirtyRef.current = false
                setDirty(false)
                revisionStateRef.current.resetSource(latestServerYaml)
                setContent(latestServerYaml)
                setDiffOriginalYaml(latestServerYaml)
                setMergedYaml(nextMergedYaml)
                loadVisualValuesFromYaml(latestServerYaml, latestServerYaml)
                showNotification(t('config_management.diff.no_changes'), 'info')
                return
            }

            const revision = revisionStateRef.current.observeServerRevision()
            const prepared: PreparedConfigSave = {
                revision,
                origin,
                content: nextMergedYaml,
                serverYaml: latestServerYaml,
                diffOriginalYaml: diffOriginal,
                serverEtag: latestSnapshot.etag,
                encoding: latestSnapshot.encoding,
                validationPassed: validation.valid,
            }
            preparedSaveRef.current = prepared
            setDiffOriginalYaml(prepared.diffOriginalYaml)
            setMergedYaml(prepared.content)
            setDiffModalOpen(true)
        } catch (err: unknown) {
            if (!revisionStateRef.current.isCurrentRequest(request)) {
                return
            }
            const message = err instanceof Error ? err.message : ''
            showNotification(`${t('notification.save_failed')}: ${message}`, 'error')
        } finally {
            if (revisionStateRef.current.isCurrentGeneration(request)) {
                setSaving(false)
            }
        }
    }

    const handleChange = useCallback(
        (value: string, update?: ViewUpdate) => {
            if (!isCurrentConnection() || saveNeedsReload) {
                return
            }
            const revisions = revisionStateRef.current
            if (!revisions.editSource(value, update?.changes)) {
                return
            }
            markDraftChanged()
            const source = revisions.sourceYaml
            setContent(source)
            setDirty(revisions.sourceDirty)
            if (!revisions.sourceDirty && revisions.sourceNeedsReload) {
                const result = loadVisualValuesFromYaml(source, source)
                if (result.ok) {
                    revisions.acceptVisualSource()
                }
            }
        },
        [isCurrentConnection, loadVisualValuesFromYaml, markDraftChanged, saveNeedsReload]
    )

    const handleTabChange = useCallback(
        (tab: ConfigEditorTab): boolean => {
            if (!isCurrentConnection() || tab === activeTab) {
                return false
            }
            if (tab === 'visual' && revisionStateRef.current.sourceDirty) {
                showNotification(t('config_management.source_changes_before_visual'), 'warning')
                return false
            }

            clearPreparedSave()
            if (tab === 'source') {
                if (visualDirty && hasVisualValidationErrors) {
                    showNotification(t('config_management.visual.validation.validation_blocked'), 'error')
                    return false
                }

                // Only rewrite YAML when there are pending visual changes; otherwise preserve raw YAML + comments.
                let nextContent: string
                try {
                    nextContent = revisionStateRef.current.materializeSource(applyVisualChangesToYaml)
                } catch (err: unknown) {
                    const message = err instanceof Error ? err.message : t('config_management.visual_mode_save_blocked')
                    showNotification(t('config_management.visual_mode_unavailable_detail', { message }), 'error')
                    return false
                }
                if (nextContent !== content) {
                    setContent(nextContent)
                }
            } else if (revisionStateRef.current.sourceNeedsReload || visualParseError) {
                const result = loadVisualValuesFromYaml(content, content)
                if (!result.ok) {
                    showNotification(
                        t('config_management.visual_mode_unavailable_detail', { message: result.error }),
                        'error'
                    )
                    return false
                }
                revisionStateRef.current.acceptVisualSource()
            }

            setActiveTab(tab)
            localStorage.setItem('config-management:tab', tab)
            return true
        },
        [
            activeTab,
            applyVisualChangesToYaml,
            clearPreparedSave,
            content,
            hasVisualValidationErrors,
            isCurrentConnection,
            loadVisualValuesFromYaml,
            showNotification,
            t,
            visualDirty,
            visualParseError,
        ]
    )

    const focusYamlSourceField = useCallback(
        (view: EditorView) => {
            const field = sourceFieldRef.current
            if (!field || !isCurrentConnection()) {
                return
            }
            sourceFieldRef.current = null
            const { from, to, exact } = findYamlFieldRange(view.state.doc.toString(), field)
            setLastSearch(null)
            view.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true })
            view.dom.scrollIntoView({ block: 'nearest' })
            view.focus()
            if (!exact) {
                showNotification(t('config_management.yaml_fields.source_path_context', { path: field.id }), 'info')
            }
        },
        [isCurrentConnection, showNotification, t]
    )

    const openYamlSourceField = useCallback(
        (field: YamlConfigField) => {
            const blocked = loading || saving || saveNeedsReload
            if (!isCurrentConnection() || disableControls || blocked) {
                return
            }
            sourceFieldRef.current = field
            if (activeTab !== 'source') {
                if (!handleTabChange('source')) {
                    sourceFieldRef.current = null
                }
                return
            }
            const view = editorRef.current?.view
            if (view) {
                focusYamlSourceField(view)
            }
        },
        [
            activeTab,
            disableControls,
            focusYamlSourceField,
            handleTabChange,
            isCurrentConnection,
            loading,
            saving,
            saveNeedsReload,
        ]
    )

    const handleFieldNavigation = useCallback(
        (entry: ConfigFieldSearchEntry) => {
            if (scope !== 'model-aliases' && entry.sourceField) {
                openYamlSourceField(entry.sourceField)
                return
            }
            const localField = !entry.destination && !entry.path
            if (!scope && activeTab === 'source' && localField) {
                if (handleTabChange('visual')) {
                    setFieldJumpRequest({ key: 'yaml-directory', entry })
                }
                return
            }
            void navigate(
                entry.destination ?? {
                    pathname: entry.path ?? '/config',
                    search: `?field=${encodeURIComponent(entry.fieldId)}`,
                }
            )
        },
        [activeTab, handleTabChange, navigate, openYamlSourceField, scope]
    )

    useEffect(() => {
        if (!requestedField || loading || saving) {
            return
        }
        if (!isCurrentConnection() || (activeTab === 'visual' && visualParseError)) {
            return
        }

        if (requestedField.destination) {
            void navigate(requestedField.destination, { replace: true })
            return
        }
        const ownerPath = requestedField.path ?? '/config'
        if (location.pathname !== ownerPath) {
            void navigate({ pathname: ownerPath, search: location.search, hash: location.hash }, { replace: true })
            return
        }

        const requestKey = `${location.key}:${requestedField.fieldId}`
        if (handledFieldRequestRef.current === requestKey) {
            return
        }
        if (activeTab !== 'visual' && !requestedField.sourceField) {
            if (pendingFieldRequestRef.current !== requestKey) {
                pendingFieldRequestRef.current = requestKey
                queueMicrotask(() => {
                    if (!isCurrentConnection()) {
                        return
                    }
                    pendingFieldRequestRef.current = ''
                    handleTabChange('visual')
                })
            }
            return
        }

        handledFieldRequestRef.current = requestKey
        queueMicrotask(() => {
            if (!isCurrentConnection()) {
                return
            }
            if (requestedField.sourceField) {
                openYamlSourceField(requestedField.sourceField)
            } else {
                setFieldJumpRequest({ key: requestKey, entry: requestedField })
            }
            const params = new URLSearchParams(location.search)
            params.delete('field')
            const search = params.toString()
            allowNextNavigation()
            void navigate(
                {
                    pathname: location.pathname,
                    search: search ? `?${search}` : '',
                    hash: location.hash,
                },
                { replace: true }
            )
        })
    }, [
        activeTab,
        allowNextNavigation,
        handleTabChange,
        isCurrentConnection,
        loading,
        location.hash,
        location.key,
        location.pathname,
        location.search,
        navigate,
        openYamlSourceField,
        requestedField,
        saving,
        visualParseError,
    ])

    const handleSearchChange = (value: string) => {
        setSearchQuery(value)
        setLastSearch(null)
    }

    const executeSearch = (direction: 'next' | 'prev') => {
        const view = editorRef.current?.view
        if (!searchQuery || !view || searchUnavailable) {
            return
        }
        const match = findYamlSearchMatch(view.state, searchQuery, direction, searchResults !== null)
        setLastSearch({ query: searchQuery, content, current: match?.current ?? 0, total: match?.total ?? 0 })
        if (match) {
            view.dispatch({ selection: { anchor: match.from, head: match.to }, scrollIntoView: true })
            view.focus()
        }
    }

    const handleSearchKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter') {
            e.preventDefault()
            executeSearch(e.shiftKey ? 'prev' : 'next')
        }
    }

    // Keep bottom floating actions from covering page content by syncing its height to a CSS variable.
    useLayoutEffect(() => {
        if (typeof window === 'undefined') {
            return
        }

        const actionsEl = floatingActionsRef.current
        if (!actionsEl) {
            return
        }

        const updatePadding = () => {
            const height = actionsEl.getBoundingClientRect().height
            document.documentElement.style.setProperty('--config-action-bar-height', `${height}px`)
        }

        updatePadding()
        window.addEventListener('resize', updatePadding)

        const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updatePadding)
        ro?.observe(actionsEl)

        return () => {
            ro?.disconnect()
            window.removeEventListener('resize', updatePadding)
            document.documentElement.style.removeProperty('--config-action-bar-height')
        }
    }, [])

    // CodeMirror extensions
    const extensions = useMemo(() => [yaml(), search(), highlightSelectionMatches(), keymap.of(searchKeymap)], [])

    // Status text
    const getStatusText = (compact = false) => {
        const suffix = compact ? '_short' : ''
        if (disableControls) {
            return t(`config_management.status_disconnected${suffix}`)
        }
        if (loading) {
            return t(`config_management.status_loading${suffix}`)
        }
        if (saveNeedsReload) {
            return t(compact ? 'config_management.status_load_failed_short' : 'config_management.status_save_failed')
        }
        if (error) {
            return t(`config_management.status_load_failed${suffix}`)
        }
        if (hasVisualModeError) {
            return t(`config_management.visual_mode_unavailable${suffix}`)
        }
        if (hasVisualValidationErrors) {
            return t(
                compact
                    ? 'config_management.validation_blocked_short'
                    : 'config_management.visual.validation.validation_blocked'
            )
        }
        if (saving) {
            return t(`config_management.status_saving${suffix}`)
        }
        if (isDirty) {
            return t(`config_management.status_dirty${suffix}`)
        }
        return t(`config_management.status_loaded${suffix}`)
    }

    const getStatusClass = () => {
        const invalidVisual = hasVisualModeError || hasVisualValidationErrors
        if (error || saveNeedsReload || invalidVisual) {
            return styles.error
        }
        if (isDirty) {
            return styles.modified
        }
        if (!loading && !saving) {
            return styles.saved
        }
        return ''
    }

    const handleDiscard = useCallback(() => {
        const blocked = loading || saving || saveNeedsReload
        if (!isCurrentConnection() || blocked || !isDirty) {
            return
        }
        const revision = revisionStateRef.current.snapshot()
        const requestRevision = revisionStateRef.current.requestRevision
        showConfirmation({
            title: t('common.unsaved_changes_title'),
            message: t('config_management.discard_confirm'),
            confirmText: t('config_management.discard'),
            cancelText: t('common.cancel'),
            variant: 'danger',
            onConfirm: () => {
                if (!isCurrentConnection()) {
                    throw new Error(t('common.connection_changed'))
                }
                if (
                    !revisionStateRef.current.matches(revision) ||
                    revisionStateRef.current.requestRevision !== requestRevision
                ) {
                    throw new Error(t('config_management.confirmation_changed'))
                }
                const baseline = revisionStateRef.current.discardSource()
                preparedSaveRef.current = null
                isDirtyRef.current = false
                setDiffModalOpen(false)
                setDiffOriginalYaml(baseline)
                setContent(baseline)
                setDirty(false)
                setMergedYaml(baseline)
                setError('')
                setValidationWarnings([])
                setValidationErrors([])
                loadVisualValuesFromYaml(baseline, baseline)
            },
        })
    }, [isCurrentConnection, loading, saving, saveNeedsReload, isDirty, showConfirmation, t, loadVisualValuesFromYaml])

    const handleReload = useCallback(() => {
        if (!isCurrentConnection()) {
            return
        }
        if (!isDirty) {
            void Promise.all([loadConfig(), loadRuntimeInfo()])
            return
        }

        showConfirmation({
            title: t('common.unsaved_changes_title'),
            message: t('config_management.reload_confirm_message'),
            confirmText: t('config_management.reload'),
            cancelText: t('common.cancel'),
            variant: 'danger',
            onConfirm: () => {
                void Promise.all([loadConfig(true), loadRuntimeInfo()])
            },
        })
    }, [isCurrentConnection, isDirty, loadConfig, loadRuntimeInfo, showConfirmation, t])

    const shouldShowFloatingActions = [
        isDirty,
        saving,
        loading,
        saveNeedsReload,
        error,
        hasVisualModeError,
        hasVisualValidationErrors,
    ].some(Boolean)

    const searchUnavailable = disableControls || loading || saving
    const editingUnavailable = searchUnavailable || saveNeedsReload
    const canChangeDraft = !editingUnavailable && isDirty
    const hasSaveErrors = (hasVisualModeError && activeTab === 'visual') || hasVisualValidationErrors

    const floatingActions = shouldShowFloatingActions ? (
        <div className={styles.floatingActionContainer} ref={floatingActionsRef}>
            <div className={styles.floatingActionList}>
                <div className={`${styles.floatingStatus} ${getStatusClass()}`} role="status">
                    {getStatusText(true)}
                </div>
                <button
                    type="button"
                    className={styles.floatingActionButton}
                    onClick={handleDiscard}
                    disabled={!canChangeDraft}
                    title={t('config_management.discard')}
                    aria-label={t('config_management.discard')}
                >
                    <IconX size={16} />
                </button>
                <button
                    type="button"
                    className={styles.floatingActionButton}
                    onClick={handleReload}
                    disabled={loading || saving}
                    title={t('config_management.reload')}
                    aria-label={t('config_management.reload')}
                >
                    <IconRefreshCw size={16} />
                </button>
                <button
                    type="button"
                    className={styles.floatingActionButton}
                    onClick={handleSave}
                    disabled={!canChangeDraft || diffModalOpen || hasSaveErrors}
                    title={t('config_management.save')}
                    aria-label={t('config_management.save')}
                >
                    <IconCheck size={16} />
                    {isDirty && <span className={styles.dirtyDot} aria-hidden="true" />}
                </button>
            </div>
        </div>
    ) : null

    const pageEyebrow =
        activeTab === 'visual'
            ? t('config_management.tabs.visual', { defaultValue: '可视化编辑' })
            : t('config_management.tabs.source', { defaultValue: '源文件编辑' })
    let pageTitleKey = 'config_management.title'
    let pageDescriptionKey = 'config_management.visual.notice'
    if (scope === 'model-aliases') {
        pageTitleKey = 'config_management.oauth_aliases_title'
        pageDescriptionKey = 'config_management.oauth_aliases_description'
    } else {
        if (scope === 'oauth') {
            pageTitleKey = 'config_management.oauth_config_title'
            pageDescriptionKey = 'config_management.oauth_config_description'
        }
        if (activeTab === 'source') {
            pageDescriptionKey = 'config_management.description'
        }
    }
    const pageDescription = t(pageDescriptionKey)

    return (
        <div className={styles.container}>
            <div className={styles.pageHeader}>
                <div className={styles.pageHeaderCopy}>
                    <span className={styles.pageEyebrow}>{pageEyebrow}</span>
                    <h1 className={styles.pageTitle}>{t(pageTitleKey)}</h1>
                    <p className={styles.description}>{pageDescription}</p>
                </div>

                <div className={styles.pageMeta}>
                    {scope && (
                        <Button
                            variant="secondary"
                            onClick={() => navigate(scope === 'oauth' ? '/credentials' : '/models')}
                        >
                            {t('common.back')}
                        </Button>
                    )}
                    <div className={`${styles.statusBadge} ${getStatusClass()}`}>{getStatusText()}</div>
                </div>
            </div>

            <div className={styles.configToolbar}>
                <Tabs
                    items={[
                        {
                            value: 'visual',
                            label: t('config_management.tabs.visual', { defaultValue: '可视化编辑' }),
                            disabled: saving || loading,
                        },
                        {
                            value: 'source',
                            label: t('config_management.tabs.source', { defaultValue: '源代码编辑' }),
                            disabled: saving || loading,
                        },
                    ]}
                    activeValue={activeTab}
                    onChange={handleTabChange}
                    ariaLabel={t('config_management.title')}
                />
            </div>

            <div className={styles.workspaceShell}>
                <div className={styles.content}>
                    {error && (
                        <div className="error-box" role="alert">
                            {error}
                        </div>
                    )}
                    {!error && hasVisualModeError && (
                        <div className="error-box">
                            {t('config_management.visual_mode_unavailable_detail', { message: visualParseError })}
                        </div>
                    )}

                    {activeTab === 'visual' && (
                        <VisualConfigEditor
                            values={visualValues}
                            scope={scope}
                            aliasDraft={
                                scope === 'model-aliases'
                                    ? {
                                          key: `${authGeneration}:${editorRevision.draftBaseRevision}`,
                                          isCurrent: () =>
                                              isCurrentConnection() && revisionStateRef.current.matches(editorRevision),
                                      }
                                    : undefined
                            }
                            pluginsAvailable={pluginsAvailable}
                            onNavigateField={handleFieldNavigation}
                            baselineValues={baselineValues}
                            validationErrors={visualValidationErrors}
                            hasPayloadValidationErrors={visualHasPayloadValidationErrors}
                            payloadReplaceAvailable={payloadReplaceAvailable}
                            serverFeatures={serverFeatures}
                            disabled={editingUnavailable}
                            runtimeInfo={runtimeInfo}
                            requestedField={fieldJumpRequest?.entry}
                            requestedFieldRequestKey={fieldJumpRequest?.key}
                            onChange={handleVisualChange}
                        />
                    )}
                    {activeTab === 'source' && (
                        <div className={styles.sourceWorkspace}>
                            <div className={styles.sourceToolbar}>
                                <div className={styles.searchInputWrapper}>
                                    <Input
                                        value={searchQuery}
                                        onChange={e => handleSearchChange(e.target.value)}
                                        onKeyDown={handleSearchKeyDown}
                                        placeholder={t('config_management.search_placeholder', {
                                            defaultValue: '搜索配置内容...',
                                        })}
                                        disabled={searchUnavailable}
                                        className={styles.searchInput}
                                        rightElement={
                                            <div className={styles.searchRight}>
                                                {searchResults && (
                                                    <span className={styles.searchCount}>
                                                        {searchResults.total > 0
                                                            ? `${searchResults.current} / ${searchResults.total}`
                                                            : t('config_management.search_no_results', {
                                                                  defaultValue: '无结果',
                                                              })}
                                                    </span>
                                                )}
                                                <button
                                                    type="button"
                                                    className={styles.searchButton}
                                                    onClick={() => executeSearch('next')}
                                                    disabled={!searchQuery || searchUnavailable}
                                                    title={t('config_management.search_button', {
                                                        defaultValue: '搜索',
                                                    })}
                                                >
                                                    <IconSearch size={SEARCH_ICON_SIZE} />
                                                </button>
                                            </div>
                                        }
                                    />
                                </div>

                                <div className={styles.searchActions}>
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        onClick={() => executeSearch('prev')}
                                        disabled={!searchResults?.total || searchUnavailable}
                                        title={t('config_management.search_prev', { defaultValue: '上一个' })}
                                    >
                                        <IconChevronUp size={SEARCH_ICON_SIZE} />
                                    </Button>
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        onClick={() => executeSearch('next')}
                                        disabled={!searchResults?.total || searchUnavailable}
                                        title={t('config_management.search_next', { defaultValue: '下一个' })}
                                    >
                                        <IconChevronDown size={SEARCH_ICON_SIZE} />
                                    </Button>
                                </div>
                            </div>

                            {!scope && (
                                <ConfigYamlFieldCatalog
                                    yaml={content}
                                    onSelect={handleFieldNavigation}
                                    disabled={editingUnavailable}
                                    pluginsAvailable={pluginsAvailable}
                                    serverFeatures={serverFeatures}
                                />
                            )}
                            <div className={styles.editorWrapper}>
                                <CodeMirror
                                    ref={editorRef}
                                    value={content}
                                    onChange={handleChange}
                                    onCreateEditor={focusYamlSourceField}
                                    extensions={extensions}
                                    theme={resolvedTheme}
                                    editable={!editingUnavailable}
                                    readOnly={saveNeedsReload}
                                    placeholder={t('config_management.editor_placeholder')}
                                    height="100%"
                                    style={{ height: '100%' }}
                                    basicSetup={{
                                        lineNumbers: true,
                                        highlightActiveLineGutter: true,
                                        highlightActiveLine: true,
                                        foldGutter: true,
                                        dropCursor: true,
                                        allowMultipleSelections: true,
                                        indentOnInput: true,
                                        bracketMatching: true,
                                        closeBrackets: true,
                                        autocompletion: false,
                                        rectangularSelection: true,
                                        crosshairCursor: false,
                                        highlightSelectionMatches: true,
                                        closeBracketsKeymap: true,
                                        searchKeymap: true,
                                        foldKeymap: true,
                                        completionKeymap: false,
                                        lintKeymap: true,
                                    }}
                                />
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {pageActiveRef.current && typeof document !== 'undefined'
                ? createPortal(floatingActions, document.body)
                : null}
            <DiffModal
                open={diffModalOpen && pageActiveRef.current}
                original={diffOriginalYaml}
                modified={mergedYaml}
                onConfirm={handleConfirmSave}
                onCancel={clearPreparedSave}
                loading={saving}
                warnings={previewWarnings}
                errors={validationErrors}
                saveError={saveError}
                getErrorAction={getValidationErrorAction}
            />
        </div>
    )
}

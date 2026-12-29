import { ModelConfigSection } from '@/components/common/ModelConfigSection'
import { ModelTestPanel } from '@/components/common/ModelTestPanel'
import { ClaudeCodeConfigPanel } from '@/components/providers/ClaudeCodeConfigPanel'
import { CredentialConnectionPoolFields } from '@/components/providers/CredentialConnectionPoolFields'
import { CredentialOverrideFields, RequestScopedErrorsField } from '@/components/providers/CredentialOverrideFields'
import { buildApiKeyEntry } from '@/components/providers/utils'
import { Button } from '@/components/ui/Button'
import { IconEye, IconEyeOff } from '@/components/ui/icons'
import { Input } from '@/components/ui/Input'
import { getModelEntriesValidationKey } from '@/components/ui/modelInputListUtils'
import { Select } from '@/components/ui/Select'
import { ToggleSwitch } from '@/components/ui/ToggleSwitch'
import { useEdgeSwipeBack } from '@/hooks/useEdgeSwipeBack'
import { useEscapeKey } from '@/hooks/useEscapeKey'
import { resolveProviderEditModalState, withProviderEditReturnFocus } from '@/hooks/useProviderEditPresentation'
import { modelsApi } from '@/services/api'
import { apiCallApi, getApiCallErrorMessage, prepareApiCallAuth } from '@/services/api/apiCall'
import { apiClient } from '@/services/api/client'
import { resolveProviderProbeProxy } from '@/services/api/providers'
import { useAuthStore, useNotificationStore } from '@/stores'
import type { KeyTestStatus } from '@/stores/useOpenAIEditDraftStore'
import type { ApiKeyEntry } from '@/types'
import { getCredentialRetryValidationKey } from '@/utils/credentialOverrides'
import { MAX_CREDENTIAL_WEIGHT } from '@/utils/credentialWeight'
import { buildHeaderObject, hasHeader } from '@/utils/headers'
import { getErrorMessage } from '@/utils/helpers'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate, useOutletContext } from 'react-router'
import type { OpenAIEditOutletContext } from './AiProvidersOpenAIEditLayout'
import styles from './ProviderEditForm.module.scss'
import { ProviderEditShell } from './ProviderEditShell'
import { HeadersField, PrefixField, PriorityField, QuickFillField } from './ProviderFormFields'
import { applyProviderQuickFill, OPENAI_QUICK_FILL_PRESETS } from './providerQuickFill'

const OPENAI_TEST_TIMEOUT_MS = 30000
const OPENAI_MODEL_DISCOVERY_BUTTON_ID = 'provider-model-discovery-openai'

const buildOpenAIChatCompletionsEndpoint = (baseUrl: string) =>
    modelsApi.buildV1ModelsEndpoint(baseUrl).replace(/\/models$/i, '/chat/completions')

const idleKeyTestStatus = (): KeyTestStatus => ({ status: 'idle', message: '' })

export function AiProvidersOpenAIEditPage() {
    const { t } = useTranslation()
    const keyWeightHintId = useId()
    const navigate = useNavigate()
    const location = useLocation()
    const modalPresentation = resolveProviderEditModalState(location.state, location.pathname)
    const showNotification = useNotificationStore(state => state.showNotification)
    const showConfirmation = useNotificationStore(state => state.showConfirmation)
    const authGeneration = useAuthStore(() => apiClient.getAuthGeneration())
    const {
        hasIndexParam,
        invalidIndexParam,
        invalidIndex,
        disableControls,
        loading,
        saving,
        form,
        setForm,
        modelListViewRef,
        testModel,
        setTestModel,
        testStatus,
        setTestStatus,
        testMessage,
        setTestMessage,
        keyTestStatuses,
        setDraftKeyTestStatus,
        setDraftKeyTestStatuses,
        availableModels,
        handleBack,
        handleSave,
    } = useOutletContext<OpenAIEditOutletContext>()

    const title = hasIndexParam ? t('ai_providers.openai_edit_modal_title') : t('ai_providers.openai_add_modal_title')

    const swipeRef = useEdgeSwipeBack({ onBack: handleBack })
    const [visibleApiKeyRows, setVisibleApiKeyRows] = useState<Record<number, boolean>>({})
    const [isTesting, setIsTesting] = useState(false)
    const activeTestAbortRef = useRef<AbortController | null>(null)
    const activeTestRequestIdRef = useRef(0)

    useEscapeKey(handleBack, !modalPresentation)

    const modelSelectOptions = useMemo(
        () => availableModels.map(model => ({ value: model, label: model })),
        [availableModels]
    )

    const resolvedTestModel = availableModels.includes(testModel) ? testModel : (availableModels[0] ?? '')
    const tokenLimitField = (() => {
        const entry = form.modelEntries.find(model => model.name.trim() === resolvedTestModel)
        if ((entry?.apiFormat ?? form.apiFormat) === 'responses') {
            return 'max_output_tokens'
        }
        return entry?.useMaxCompletionTokens ? 'max_completion_tokens' : 'max_tokens'
    })()

    const connectivityConfigSignature = useMemo(
        () =>
            JSON.stringify({
                authGeneration,
                baseUrl: form.baseUrl.trim(),
                headers: form.headers.map(entry => [entry.key.trim(), entry.value.trim()]),
                authIndex: form.authIndex?.trim() ?? '',
                model: resolvedTestModel,
                tokenLimitField,
                keys: form.apiKeyEntries.map(entry => ({
                    apiKey: entry.apiKey.trim(),
                    authIndex: entry.authIndex?.trim() ?? '',
                    proxyUrl: entry.proxyUrl?.trim() ?? '',
                })),
            }),
        [
            authGeneration,
            form.apiKeyEntries,
            form.authIndex,
            form.baseUrl,
            form.headers,
            resolvedTestModel,
            tokenLimitField,
        ]
    )
    const previousConnectivityConfigRef = useRef(connectivityConfigSignature)

    const cancelActiveTest = useCallback(() => {
        ++activeTestRequestIdRef.current
        activeTestAbortRef.current?.abort()
        activeTestAbortRef.current = null
    }, [])

    useEffect(() => () => cancelActiveTest(), [cancelActiveTest])

    useEffect(() => {
        if (previousConnectivityConfigRef.current === connectivityConfigSignature) {
            return
        }
        previousConnectivityConfigRef.current = connectivityConfigSignature
        cancelActiveTest()
        setIsTesting(false)
        setTestStatus('idle')
        setTestMessage('')
        setDraftKeyTestStatuses(form.apiKeyEntries.map(idleKeyTestStatus))
    }, [
        cancelActiveTest,
        connectivityConfigSignature,
        form.apiKeyEntries,
        setDraftKeyTestStatuses,
        setTestMessage,
        setTestStatus,
    ])

    const controlsDisabled = saving || disableControls || isTesting
    const invalidTarget = invalidIndexParam || invalidIndex
    const canSave =
        !(controlsDisabled || loading || invalidTarget) &&
        !getCredentialRetryValidationKey(form.requestRetry) &&
        !getModelEntriesValidationKey(form.modelEntries)

    const openOpenaiModelDiscovery = () => {
        const baseUrl = form.baseUrl.trim()
        if (!baseUrl) {
            showNotification(t('ai_providers.openai_models_fetch_invalid_url'), 'error')
            return
        }
        navigate('models', {
            state: withProviderEditReturnFocus(location.state, OPENAI_MODEL_DISCOVERY_BUTTON_ID),
        })
    }

    const runOpenAIConnectivityTest = async (keyIndex?: number | 'all') => {
        if (authGeneration !== apiClient.getAuthGeneration() || isTesting || activeTestAbortRef.current) {
            return
        }

        const baseUrl = form.baseUrl.trim()
        const responses = tokenLimitField === 'max_output_tokens'
        const reportError = (message: string) => {
            setTestStatus('error')
            setTestMessage(message)
            showNotification(message, 'error')
        }
        if (!baseUrl) {
            reportError(t('notification.openai_test_url_required'))
            return
        }
        const endpoint = responses
            ? modelsApi.buildV1ModelsEndpoint(baseUrl).replace(/\/models$/i, '/responses')
            : buildOpenAIChatCompletionsEndpoint(baseUrl)
        if (!endpoint) {
            reportError(t('notification.openai_test_url_required'))
            return
        }
        if (!resolvedTestModel) {
            const hasModel = form.modelEntries?.some(model => model.name.trim())
            reportError(t(hasModel ? 'channels_tools.text_only' : 'notification.openai_test_model_required'))
            return
        }

        let headerObject: Record<string, string>
        try {
            headerObject = buildHeaderObject(form.headers)
        } catch (err: unknown) {
            reportError(`${t('ai_providers.openai_test_failed')}: ${getErrorMessage(err)}`)
            return
        }

        const allKeys = keyIndex === 'all'
        const indices = allKeys
            ? form.apiKeyEntries.map((_, index) => index)
            : [keyIndex ?? form.apiKeyEntries.findIndex(entry => entry.apiKey?.trim() || entry.authIndex?.trim())]
        if (!indices.length) {
            reportError(t('notification.openai_test_key_required'))
            return
        }

        ++activeTestRequestIdRef.current
        const requestId = activeTestRequestIdRef.current
        const controller = new AbortController()
        activeTestAbortRef.current = controller
        const isCurrentTest = () =>
            authGeneration === apiClient.getAuthGeneration() &&
            requestId === activeTestRequestIdRef.current &&
            !controller.signal.aborted
        const runningMessage = t('ai_providers.openai_test_running')
        setIsTesting(true)
        setTestStatus('loading')
        setTestMessage(runningMessage)
        let successCount = 0
        let failureCount = 0

        try {
            for (const index of indices) {
                if (!isCurrentTest()) {
                    return
                }
                const keyEntry = form.apiKeyEntries[index]
                const authIndex = keyEntry?.authIndex?.trim()
                const apiKey = keyEntry?.apiKey?.trim()
                let status: 'success' | 'error' = 'error'
                let message = t('notification.openai_test_key_required')
                if (index >= 0) {
                    setDraftKeyTestStatus(index, { status: 'loading', message: runningMessage })
                }
                try {
                    if (apiKey || authIndex || hasHeader(headerObject, 'authorization')) {
                        const preparedAuth = prepareApiCallAuth({
                            headers: headerObject,
                            apiKey,
                            authIndex,
                            preferredHeader: 'Authorization',
                            authorizationScheme: 'Bearer',
                        })
                        const proxyUrl = keyEntry?.originalProxyUrl
                            ? await resolveProviderProbeProxy(
                                  keyEntry.proxyUrl,
                                  keyEntry.originalProxyUrl,
                                  controller.signal
                              )
                            : keyEntry?.proxyUrl?.trim() || undefined
                        if (!isCurrentTest()) {
                            return
                        }
                        const sendProbe = (limitField: typeof tokenLimitField, timeout: number) =>
                            apiCallApi.request(
                                {
                                    method: 'POST',
                                    url: endpoint,
                                    header: { 'Content-Type': 'application/json', ...preparedAuth.headers },
                                    data: JSON.stringify(
                                        responses
                                            ? {
                                                  model: resolvedTestModel,
                                                  input: 'Hi',
                                                  stream: false,
                                                  store: false,
                                                  max_output_tokens: 16,
                                              }
                                            : {
                                                  model: resolvedTestModel,
                                                  messages: [{ role: 'user', content: 'Hi' }],
                                                  [limitField]: 8,
                                              }
                                    ),
                                    proxyUrl,
                                    authIndex,
                                    draftToken: preparedAuth.draftToken,
                                },
                                { timeout, signal: controller.signal }
                            )
                        const startedAt = performance.now()
                        let result = await sendProbe(tokenLimitField, OPENAI_TEST_TIMEOUT_MS)
                        const remainingTimeout = OPENAI_TEST_TIMEOUT_MS - Math.ceil(performance.now() - startedAt)
                        const canRetry =
                            tokenLimitField === 'max_tokens' && result.statusCode === 400 && remainingTimeout > 0
                        const adaptTokenLimit =
                            canRetry &&
                            isCurrentTest() &&
                            /\bmax_tokens\b.*\buse ['"]?max_completion_tokens['"]? instead\b/is.test(
                                getApiCallErrorMessage(result)
                            )
                        if (adaptTokenLimit) {
                            result = await sendProbe('max_completion_tokens', remainingTimeout)
                        }
                        const body = result.body
                        const response = body && typeof body === 'object' ? body : null
                        const failed = response && 'error' in response && response.error
                        const ok = result.statusCode >= 200 && result.statusCode < 300 && !failed
                        const completed = response && 'status' in response && response.status === 'completed'
                        const hasOutput = response && 'output' in response && Array.isArray(response.output)
                        const completeResponse = completed && hasOutput
                        if (ok && responses && !completeResponse) {
                            message = t('ai_providers.codex_test_unfinished')
                        } else if (ok) {
                            status = 'success'
                            message = t('ai_providers.openai_test_success')
                            if (adaptTokenLimit) {
                                message += ` · ${t('ai_providers.model_max_completion_tokens_label')}`
                            }
                        } else {
                            message = `${t('ai_providers.openai_test_failed')}: ${
                                getApiCallErrorMessage(result) || t('common.unknown_error')
                            }`
                        }
                    }
                } catch (err: unknown) {
                    const detail = getErrorMessage(err)
                    const errorCode =
                        typeof err === 'object' && err !== null && 'code' in err
                            ? String((err as { code?: string }).code)
                            : ''
                    if (errorCode === 'ERR_CANCELED') {
                        return
                    }
                    const isTimeout = errorCode === 'ECONNABORTED' || detail.toLowerCase().includes('timeout')
                    message = isTimeout
                        ? t('ai_providers.openai_test_timeout', { seconds: OPENAI_TEST_TIMEOUT_MS / 1000 })
                        : `${t('ai_providers.openai_test_failed')}: ${detail || t('common.unknown_error')}`
                }
                if (!isCurrentTest()) {
                    return
                }
                if (index >= 0) {
                    setDraftKeyTestStatus(index, { status, message })
                }
                if (status === 'success') {
                    ++successCount
                } else {
                    ++failureCount
                }
                if (!allKeys) {
                    setTestStatus(status)
                    setTestMessage(message)
                    showNotification(message, status)
                }
            }
            if (allKeys) {
                const status = failureCount ? 'error' : 'success'
                const message = t('ai_providers.openai_test_all_result', {
                    success: successCount,
                    failed: failureCount,
                    total: indices.length,
                })
                setTestStatus(status)
                setTestMessage(message)
                showNotification(message, status)
            }
        } finally {
            if (requestId === activeTestRequestIdRef.current) {
                activeTestAbortRef.current = null
                if (authGeneration === apiClient.getAuthGeneration() && !controller.signal.aborted) {
                    setIsTesting(false)
                }
            }
        }
    }

    const renderKeyEntries = (entries: ApiKeyEntry[]) => {
        const list = entries.length ? entries : [buildApiKeyEntry()]

        const updateEntry = (idx: number, patch: Partial<ApiKeyEntry>) => {
            const next = list.map((entry, i) => (i === idx ? { ...entry, ...patch } : entry))
            setForm(prev => ({ ...prev, apiKeyEntries: next }))
            setDraftKeyTestStatus(idx, idleKeyTestStatus())
        }

        const removeEntry = (idx: number) => {
            const remove = () => {
                if (authGeneration !== apiClient.getAuthGeneration()) {
                    throw new Error(t('common.connection_changed'))
                }
                const next = list.filter((_, i) => i !== idx)
                setForm(prev => {
                    if (
                        prev.apiKeyEntries.length !== list.length ||
                        prev.apiKeyEntries.some((entry, index) => entry !== list[index])
                    ) {
                        throw new Error(t('ai_providers.openai_key_changed'))
                    }
                    return { ...prev, apiKeyEntries: next.length ? next : [buildApiKeyEntry()] }
                })
                const nextStatuses = keyTestStatuses.filter((_, i) => i !== idx)
                setDraftKeyTestStatuses(next.length ? nextStatuses : [idleKeyTestStatus()])
                setVisibleApiKeyRows(prev => {
                    const shifted: Record<number, boolean> = {}
                    Object.entries(prev).forEach(([rawIndex, value]) => {
                        const rowIndex = Number(rawIndex)
                        if (!Number.isInteger(rowIndex) || rowIndex === idx) {
                            return
                        }
                        shifted[rowIndex > idx ? rowIndex - 1 : rowIndex] = value
                    })
                    return shifted
                })
            }
            if (hasIndexParam && (list[idx]?.apiKey.trim() || list[idx]?.authIndex?.trim())) {
                showConfirmation({
                    title: t('common.delete'),
                    message: t('ai_providers.openai_remove_key_confirm'),
                    variant: 'danger',
                    confirmText: t('common.delete'),
                    cancelText: t('common.cancel'),
                    onConfirm: remove,
                })
            } else {
                remove()
            }
        }

        const addEntry = () => {
            setForm(prev => ({ ...prev, apiKeyEntries: [...list, buildApiKeyEntry()] }))
            setDraftKeyTestStatuses([...keyTestStatuses, idleKeyTestStatus()])
        }

        return (
            <div className={styles.keyEntriesList}>
                <div className={styles.keyEntriesToolbar}>
                    <span className={styles.keyEntriesCount}>
                        {t('ai_providers.openai_keys_count')}: {list.length}
                    </span>
                    <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void runOpenAIConnectivityTest('all')}
                        disabled={controlsDisabled || !form.apiKeyEntries.length}
                    >
                        {t('ai_providers.openai_test_all_action')}
                    </Button>
                    <Button
                        variant="secondary"
                        size="sm"
                        onClick={addEntry}
                        disabled={controlsDisabled}
                        className={styles.addKeyButton}
                    >
                        {t('ai_providers.openai_keys_add_btn')}
                    </Button>
                </div>
                <div className={styles.keyTableShell}>
                    <div className={styles.keyTableHeader}>
                        <div className={styles.keyTableColIndex}>#</div>
                        <div className={styles.keyTableColKey}>{t('common.api_key')}</div>
                        <div className={styles.keyTableColProxy}>{t('common.proxy_url')}</div>
                        <div className={styles.keyTableColAuth}>{t('usage_stats.request_events_auth_index')}</div>
                        <div className={styles.keyTableColWeight}>{t('ai_providers.weight_label')}</div>
                        <div className={styles.keyTableColAction}>{t('common.action')}</div>
                    </div>

                    {list.map((entry, index) => (
                        <div
                            key={index}
                            className={styles.keyTableRow}
                            role="group"
                            aria-label={`${t('common.api_key')} ${index + 1}`}
                        >
                            <div className={styles.keyTableColIndex}>{index + 1}</div>

                            <div className={styles.keyTableColKey}>
                                <div className={styles.keyInputWrapper}>
                                    <input
                                        type={visibleApiKeyRows[index] ? 'text' : 'password'}
                                        value={entry.apiKey}
                                        onChange={e => updateEntry(index, { apiKey: e.target.value })}
                                        disabled={controlsDisabled}
                                        className={`input ${styles.keyTableInput} ${styles.keyTableSecretInput}`}
                                        aria-label={t('common.api_key')}
                                        placeholder={t('ai_providers.openai_key_placeholder')}
                                        autoComplete="new-password"
                                        data-lpignore="true"
                                        data-1p-ignore="true"
                                        spellCheck={false}
                                        autoCapitalize="none"
                                        autoCorrect="off"
                                    />
                                    <button
                                        type="button"
                                        className={styles.keyVisibilityButton}
                                        onClick={() =>
                                            setVisibleApiKeyRows(prev => ({ ...prev, [index]: !prev[index] }))
                                        }
                                        disabled={controlsDisabled}
                                        aria-label={
                                            visibleApiKeyRows[index]
                                                ? t('login.hide_key', { defaultValue: 'Hide key' })
                                                : t('login.show_key', { defaultValue: 'Show key' })
                                        }
                                    >
                                        {visibleApiKeyRows[index] ? <IconEyeOff size={16} /> : <IconEye size={16} />}
                                    </button>
                                </div>
                            </div>

                            <div className={styles.keyTableColProxy}>
                                <input
                                    type="text"
                                    value={entry.proxyUrl ?? ''}
                                    onChange={e => updateEntry(index, { proxyUrl: e.target.value })}
                                    disabled={controlsDisabled}
                                    className={`input ${styles.keyTableInput}`}
                                    aria-label={t('common.proxy_url')}
                                    placeholder={t('ai_providers.openai_proxy_placeholder')}
                                    autoComplete="off"
                                    spellCheck={false}
                                    autoCapitalize="none"
                                    autoCorrect="off"
                                />
                            </div>

                            <div className={styles.keyTableColAuth}>
                                <input
                                    type="text"
                                    value={entry.authIndex ?? ''}
                                    readOnly
                                    disabled={controlsDisabled}
                                    className={`input ${styles.keyTableInput}`}
                                    aria-label={t('usage_stats.request_events_auth_index')}
                                    placeholder="auth_index"
                                    autoComplete="off"
                                    spellCheck={false}
                                    autoCapitalize="none"
                                    autoCorrect="off"
                                />
                            </div>

                            <div className={styles.keyTableColWeight}>
                                <input
                                    type="number"
                                    step={1}
                                    max={MAX_CREDENTIAL_WEIGHT}
                                    value={entry.weight ?? ''}
                                    onChange={e =>
                                        updateEntry(index, {
                                            weight: e.target.value.trim() === '' ? undefined : Number(e.target.value),
                                        })
                                    }
                                    disabled={controlsDisabled}
                                    className={`input ${styles.keyTableInput}`}
                                    placeholder="1"
                                    aria-label={t('ai_providers.weight_label')}
                                    aria-describedby={keyWeightHintId}
                                />
                            </div>

                            <div className={styles.keyTableColAction}>
                                {entry.headers && Object.keys(entry.headers).length > 0 && (
                                    <div role="status" className="hint">
                                        {t('ai_providers.openai_legacy_key_headers')}
                                    </div>
                                )}
                                <Button
                                    variant={keyTestStatuses[index]?.status === 'error' ? 'danger' : 'secondary'}
                                    size="sm"
                                    onClick={() => runOpenAIConnectivityTest(index)}
                                    loading={keyTestStatuses[index]?.status === 'loading'}
                                    disabled={controlsDisabled}
                                >
                                    {t('ai_providers.openai_test_single_action')}
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => removeEntry(index)}
                                    disabled={controlsDisabled || list.length <= 1}
                                >
                                    {t('common.delete')}
                                </Button>
                                {keyTestStatuses[index]?.message && (
                                    <div
                                        className={[
                                            'status-badge',
                                            keyTestStatuses[index]?.status === 'error' ||
                                            keyTestStatuses[index]?.status === 'success'
                                                ? keyTestStatuses[index].status
                                                : 'muted',
                                            styles.keyTestStatusBadge,
                                        ].join(' ')}
                                    >
                                        {keyTestStatuses[index]?.message}
                                    </div>
                                )}
                            </div>
                            <CredentialConnectionPoolFields
                                className={styles.keyTablePool}
                                keyNumber={index + 1}
                                value={entry.connectionPool}
                                inherited={form.connectionPool}
                                disabled={controlsDisabled}
                                onChange={pool => updateEntry(index, { connectionPool: pool })}
                            />
                        </div>
                    ))}
                </div>
                <div id={keyWeightHintId} className="hint">
                    {t('ai_providers.weight_hint')}
                </div>
            </div>
        )
    }

    return (
        <ProviderEditShell
            swipeRef={swipeRef}
            title={title}
            loading={loading}
            saving={saving}
            canSave={canSave}
            invalidIndexParam={invalidIndexParam}
            invalidIndex={invalidIndex}
            onBack={handleBack}
            onSave={handleSave}
        >
            <div className={styles.openaiEditForm}>
                <QuickFillField
                    presets={OPENAI_QUICK_FILL_PRESETS}
                    disabled={controlsDisabled}
                    onApply={preset => setForm(prev => applyProviderQuickFill(prev, preset))}
                />
                <Input
                    label={t('ai_providers.openai_add_modal_name_label')}
                    value={form.name}
                    onChange={e => setForm(prev => ({ ...prev, name: e.target.value }))}
                    disabled={controlsDisabled}
                />
                <PriorityField form={form} setForm={setForm} disabled={controlsDisabled} />
                <CredentialOverrideFields
                    disableCooling={form.disableCooling}
                    requestRetry={form.requestRetry}
                    disabled={controlsDisabled}
                    onChange={overrides => setForm(previous => ({ ...previous, ...overrides }))}
                />
                <RequestScopedErrorsField
                    rules={form.requestScopedErrors}
                    onChange={rules => setForm(previous => ({ ...previous, requestScopedErrors: rules }))}
                    disabled={controlsDisabled}
                />
                <PrefixField form={form} setForm={setForm} disabled={controlsDisabled} />
                <Input
                    label={t('ai_providers.openai_add_modal_url_label')}
                    value={form.baseUrl}
                    onChange={e => setForm(prev => ({ ...prev, baseUrl: e.target.value }))}
                    disabled={controlsDisabled}
                />
                <div className="form-group">
                    <label htmlFor="openai-api-format">{t('channels_tools.protocol')}</label>
                    <Select
                        id="openai-api-format"
                        ariaLabel={t('channels_tools.protocol')}
                        value={form.apiFormat ?? 'chat'}
                        options={[
                            { value: 'chat', label: 'Chat Completions' },
                            { value: 'responses', label: 'Responses' },
                        ]}
                        onChange={value =>
                            setForm(prev => ({ ...prev, apiFormat: value === 'responses' ? 'responses' : 'chat' }))
                        }
                        disabled={controlsDisabled}
                    />
                    <div className="hint">{t('channels_tools.protocol_hint')}</div>
                </div>
                <div className="form-group">
                    <ToggleSwitch
                        label={t('ai_providers.openai_disabled_label')}
                        checked={Boolean(form.disabled)}
                        onChange={value => setForm(prev => ({ ...prev, disabled: value }))}
                        disabled={controlsDisabled}
                        ariaLabel={t('ai_providers.openai_disabled_label')}
                    />
                    <div className="hint">{t('ai_providers.openai_disabled_hint')}</div>
                </div>
                <div className="form-group">
                    <ToggleSwitch
                        label={t('ai_providers.openai_prompt_cache_key_label')}
                        checked={Boolean(form.supportPromptCacheKey)}
                        onChange={value => setForm(prev => ({ ...prev, supportPromptCacheKey: value }))}
                        disabled={controlsDisabled}
                    />
                    <div className="hint">{t('ai_providers.openai_prompt_cache_key_hint')}</div>
                </div>

                <HeadersField
                    entries={form.headers}
                    onChange={entries => setForm(prev => ({ ...prev, headers: entries }))}
                    disabled={controlsDisabled}
                />

                <ModelConfigSection
                    provider="openai"
                    title={
                        hasIndexParam
                            ? t('ai_providers.openai_edit_modal_models_label')
                            : t('ai_providers.openai_add_modal_models_label')
                    }
                    hint={t('ai_providers.openai_models_hint')}
                    addLabel={t('ai_providers.openai_models_add_btn')}
                    fetchLabel={t('ai_providers.openai_models_fetch_button')}
                    entries={form.modelEntries}
                    viewStateRef={modelListViewRef}
                    setForm={setForm}
                    onFetchModels={openOpenaiModelDiscovery}
                    fetchButtonId={OPENAI_MODEL_DISCOVERY_BUTTON_ID}
                    disabled={controlsDisabled}
                >
                    <ModelTestPanel
                        testModel={resolvedTestModel}
                        testHint={
                            !resolvedTestModel && form.modelEntries.some(model => model.name.trim())
                                ? t('channels_tools.text_only')
                                : resolvedTestModel && tokenLimitField === 'max_output_tokens'
                                  ? t('channels_tools.responses_probe')
                                  : undefined
                        }

                        setTestModel={setTestModel}
                        testStatus={testStatus}
                        setTestStatus={setTestStatus}
                        testMessage={testMessage}
                        setTestMessage={setTestMessage}
                        modelSelectOptions={modelSelectOptions}
                        availableModels={availableModels}
                        isTesting={isTesting}
                        disabled={controlsDisabled}
                        i18nPrefix="ai_providers.openai"
                        onTest={() => runOpenAIConnectivityTest()}
                    />
                </ModelConfigSection>

                <ClaudeCodeConfigPanel models={form.modelEntries} disabled={controlsDisabled} />

                <div className={styles.keyEntriesSection}>
                    <div className={styles.keyEntriesHeader}>
                        <label className={styles.keyEntriesTitle}>
                            {t('ai_providers.openai_add_modal_keys_label')}
                        </label>
                        <span className={styles.keyEntriesHint}>{t('ai_providers.openai_keys_hint')}</span>
                    </div>
                    {renderKeyEntries(form.apiKeyEntries)}
                </div>
            </div>
        </ProviderEditShell>
    )
}

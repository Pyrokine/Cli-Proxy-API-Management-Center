import { ModelTestPanel } from '@/components/common/ModelTestPanel'
import type { ProviderFormState } from '@/components/providers'
import { excludedModelsToText, parseTextList } from '@/components/providers/utils'
import { entriesToModels, modelsToEntries } from '@/components/ui/modelInputListUtils'
import { Select } from '@/components/ui/Select'
import { ToggleSwitch } from '@/components/ui/ToggleSwitch'
import { useModelDiscovery } from '@/hooks/useModelDiscovery'
import { useModelSelectOptions } from '@/hooks/useModelSelectOptions'
import { useProviderConnectivityTestState } from '@/hooks/useProviderConnectivityTestState'
import {
    buildBaseSignatureFields,
    normalizeModelEntriesForSignature,
    type ProviderEditFormConfig,
    useProviderEditForm,
} from '@/hooks/useProviderEditForm'
import { apiCallApi, modelsApi, prepareApiCallAuth, providersApi } from '@/services/api'
import { resolveProviderProbeProxy } from '@/services/api/providers'
import type { ProviderKeyConfig } from '@/types'
import { getRequestScopedErrorsValidationKey } from '@/utils/credentialOverrides'
import { getCredentialWeightValidationKey } from '@/utils/credentialWeight'
import { buildHeaderObject, hasHeader, headersToEntries } from '@/utils/headers'
import { getErrorMessage } from '@/utils/helpers'
import { supportsTextProbe } from '@/utils/providerModels'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ProviderEditShell } from './ProviderEditShell'
import { ProviderConnectionFields, ProviderModelSection, QuickFillField } from './ProviderFormFields'
import { CODEX_QUICK_FILL_PRESETS } from './providerQuickFill'

// ---- Form helpers ----

const CODEX_TEST_TIMEOUT_MS = 30000
const DEFAULT_CODEX_TEST_MODEL = 'gpt-5.4-mini'

const buildCodexResponsesEndpoint = (baseUrl: string) => `${baseUrl.replace(/\/$/, '')}/responses`

type CodexProbeResult = Awaited<ReturnType<typeof apiCallApi.request>>

const validateCodexProbeResponse = (result: CodexProbeResult, unfinishedMessage: string): CodexProbeResult => {
    if (result.statusCode < 200 || result.statusCode >= 300) {
        return result
    }
    const body = result.body
    if (body && typeof body === 'object') {
        const response = 'object' in body && body.object === 'response'
        const completed = 'status' in body && body.status === 'completed'
        if (('error' in body && body.error) || (response && completed)) {
            return result
        }
    }
    for (const line of result.bodyText.split(/\r?\n/)) {
        if (!line.startsWith('data:')) {
            continue
        }
        let event: { type?: string; error?: unknown; response?: { error?: unknown } } | null
        try {
            event = JSON.parse(line.slice(5)) as typeof event
        } catch {
            continue
        }
        if (event?.type === 'response.completed') {
            return result
        }
        if (event?.type === 'error' || event?.type === 'response.failed' || event?.type === 'response.incomplete') {
            return {
                ...result,
                bodyText: '',
                body: { error: event.response?.error ?? event.error ?? { message: unfinishedMessage } },
            }
        }
    }
    return { ...result, bodyText: '', body: { error: { message: unfinishedMessage } } }
}

const buildEmptyForm = (): ProviderFormState => ({
    apiKey: '',
    priority: undefined,
    weight: undefined,
    prefix: '',
    baseUrl: '',
    websockets: false,
    httpToWebsockets: false,
    alphaSearch: false,
    proxyUrl: '',
    headers: [],
    models: [],
    excludedModels: [],
    modelEntries: [{ name: '', alias: '' }],
    excludedText: '',
})

const buildSignature = (form: ProviderFormState) =>
    JSON.stringify({
        ...buildBaseSignatureFields(form),
        websockets: Boolean(form.websockets),
        httpToWebsockets: Boolean(form.httpToWebsockets),
        alphaSearch: Boolean(form.alphaSearch),
        disableCodexCloaking: form.disableCodexCloaking ?? null,
        models: normalizeModelEntriesForSignature(form.modelEntries),
        excludedModels: parseTextList(form.excludedText ?? '', /\r?\n/),
    })

// ---- Page component ----

export function AiProvidersCodexEditPage() {
    const { t } = useTranslation()

    const editOptions: ProviderEditFormConfig<ProviderFormState, ProviderKeyConfig> = {
        configKey: 'codex-api-key',
        buildEmptyForm,
        buildSignature,
        loadConfigs: () => providersApi.getCodexConfigs(),
        configToForm: config => ({
            ...config,
            originalProxyUrl: config.proxyUrl,
            websockets: Boolean(config.websockets),
            httpToWebsockets: Boolean(config.httpToWebsockets),
            alphaSearch: Boolean(config.alphaSearch),
            headers: headersToEntries(config.headers),
            modelEntries: modelsToEntries(config.models),
            excludedText: excludedModelsToText(config.excludedModels),
        }),
        formToPayload: form => ({
            apiKey: form.apiKey.trim(),
            connectionPool: form.connectionPool,
            priority: form.priority === undefined ? undefined : Math.trunc(form.priority),
            weight: form.weight,
            disableCooling: form.disableCooling,
            requestRetry: form.requestRetry,
            requestScopedErrors: form.requestScopedErrors,
            prefix: form.prefix?.trim() || undefined,
            baseUrl: (form.baseUrl ?? '').trim() || undefined,
            websockets: Boolean(form.websockets),
            httpToWebsockets: Boolean(form.httpToWebsockets),
            alphaSearch: Boolean(form.alphaSearch),
            disableCodexCloaking: form.disableCodexCloaking,
            proxyUrl: form.proxyUrl?.trim() || undefined,
            headers: buildHeaderObject(form.headers),
            models: entriesToModels(form.modelEntries),
            excludedModels: parseTextList(form.excludedText, /\r?\n/),
        }),
        createConfig: config => providersApi.createCodexConfig(config),
        updateConfig: (index, config, original) => providersApi.patchCodexConfig(index, config, original),
        validateBeforeSave: (form, original) => {
            const validationError =
                getCredentialWeightValidationKey(form.weight) ??
                getRequestScopedErrorsValidationKey(form.requestScopedErrors, original?.requestScopedErrors)
            if (validationError) {
                return validationError
            }
            if (!(form.baseUrl ?? '').trim()) {
                return 'notification.codex_base_url_required'
            }
            return undefined
        },
        i18n: {
            editTitle: 'ai_providers.codex_edit_modal_title',
            addTitle: 'ai_providers.codex_add_modal_title',
            saveSuccessEdit: 'notification.codex_config_updated',
            saveSuccessAdd: 'notification.codex_config_added',
        },
    }

    const {
        form,
        setForm,
        loading,
        saving,
        error,
        invalidIndexParam,
        invalidIndex,
        disableControls,
        canSave,
        disabled,
        title,
        handleSave,
        handleBack,
        swipeRef,
    } = useProviderEditForm<ProviderFormState, ProviderKeyConfig>(editOptions)

    // ---- Model discovery ----

    const discovery = useModelDiscovery(
        form,
        setForm,
        { disableControls, saving, loading, invalidIndexParam, invalidIndex },
        {
            buildEndpoint: baseUrl => modelsApi.buildV1ModelsEndpoint(baseUrl),
            fetchModels: (baseUrl, apiKey, headers, proxyUrl, signal) => {
                const hasCustomAuthorization = Object.keys(headers).some(key => key.toLowerCase() === 'authorization')
                return modelsApi.fetchV1ModelsViaApiCall(
                    baseUrl,
                    hasCustomAuthorization ? undefined : apiKey,
                    headers,
                    proxyUrl,
                    form.authIndex,
                    signal
                )
            },
            canAutoFetch: (apiKey, headers) => {
                const hasCustomAuthorization = Object.keys(headers).some(key => key.toLowerCase() === 'authorization')
                return Boolean(apiKey) || hasCustomAuthorization
            },
            buildErrorMessage: err => `${t('ai_providers.codex_models_fetch_error')}: ${getErrorMessage(err)}`,
            i18nPrefix: 'codex',
        }
    )

    const [selectedModel, setTestModel] = useState('')
    const textModels = useMemo(() => form.modelEntries.filter(supportsTextProbe), [form.modelEntries])
    const modelSelectOptions = useModelSelectOptions(textModels)
    const availableModels = useMemo(() => modelSelectOptions.map(option => option.value), [modelSelectOptions])
    const testModel = availableModels.includes(selectedModel) ? selectedModel : (availableModels[0] ?? '')
    const hasConfiguredModels = form.modelEntries.some(entry => entry.name.trim())
    const canOpenDiscovery = discovery.canOpen && Boolean((form.baseUrl ?? '').trim())

    const { testStatus, setTestStatus, testMessage, setTestMessage, isTesting, runConnectivityTest, showTestError } =
        useProviderConnectivityTestState({
            authIndex: form.authIndex,
            apiKey: form.apiKey,
            baseUrl: form.baseUrl,
            proxyUrl: form.proxyUrl,
            testModel,
            headers: form.headers,
            modelEntries: form.modelEntries,
        })
    const controlsDisabled = disabled || isTesting
    const cloakingMode = form.disableCodexCloaking ? 'disabled' : 'enabled'

    const runCodexConnectivityTest = async () => {
        if (isTesting) {
            return
        }

        const baseUrl = (form.baseUrl ?? '').trim()
        if (!baseUrl) {
            showTestError(t('notification.codex_base_url_required'))
            return
        }

        try {
            if (!availableModels.length && form.modelEntries?.some(entry => entry.name.trim())) {
                showTestError(t('channels_tools.text_only'))
                return
            }
            const modelName = testModel.trim() || availableModels[0] || DEFAULT_CODEX_TEST_MODEL
            const customHeaders = buildHeaderObject(form.headers)
            const apiKey = form.apiKey.trim()
            const hasAuth = hasHeader(customHeaders, 'authorization')
            if (!apiKey && !hasAuth) {
                showTestError(t('ai_providers.codex_test_key_required'))
                return
            }

            const endpoint = buildCodexResponsesEndpoint(baseUrl)
            const preparedAuth = prepareApiCallAuth({
                headers: customHeaders,
                apiKey,
                authIndex: form.authIndex,
                preferredHeader: 'Authorization',
                authorizationScheme: 'Bearer',
            })
            const headers: Record<string, string> = {
                'Content-Type': 'application/json',
                ...(hasHeader(preparedAuth.headers, 'accept') ? {} : { Accept: 'text/event-stream' }),
                ...preparedAuth.headers,
            }

            await runConnectivityTest(
                async () => {
                    const result = await apiCallApi.request(
                        {
                            method: 'POST',
                            url: endpoint,
                            header: headers,
                            data: JSON.stringify({
                                model: modelName,
                                instructions: 'Reply with OK.',
                                input: [
                                    {
                                        type: 'message',
                                        role: 'user',
                                        content: [{ type: 'input_text', text: 'Hi' }],
                                    },
                                ],
                                stream: true,
                                store: false,
                            }),
                            proxyUrl: form.originalProxyUrl
                                ? await resolveProviderProbeProxy(form.proxyUrl, form.originalProxyUrl)
                                : form.proxyUrl?.trim() || undefined,
                            authIndex: form.authIndex?.trim() || undefined,
                            draftToken: preparedAuth.draftToken,
                        },
                        { timeout: CODEX_TEST_TIMEOUT_MS }
                    )
                    return validateCodexProbeResponse(
                        result,
                        t('ai_providers.codex_test_unfinished', {
                            defaultValue: 'The upstream did not complete the Responses request',
                        })
                    )
                },
                {
                    running: t('ai_providers.codex_test_running'),
                    success: t('ai_providers.codex_test_success'),
                    failed: t('ai_providers.codex_test_failed'),
                    timeout: t('ai_providers.codex_test_timeout', { seconds: CODEX_TEST_TIMEOUT_MS / 1000 }),
                    unknownError: t('common.unknown_error'),
                }
            )
        } catch (error: unknown) {
            showTestError(getErrorMessage(error) || t('common.unknown_error'))
        }
    }

    return (
        <ProviderEditShell
            title={title}
            loading={loading}
            saving={saving}
            canSave={canSave && !isTesting}
            error={error}
            invalidIndexParam={invalidIndexParam}
            invalidIndex={invalidIndex}
            onBack={handleBack}
            onSave={handleSave}
            swipeRef={swipeRef}
        >
            <QuickFillField
                presets={CODEX_QUICK_FILL_PRESETS}
                disabled={controlsDisabled}
                onApply={preset => setForm(prev => ({ ...prev, baseUrl: preset.baseUrl }))}
            />
            <ProviderConnectionFields
                form={form}
                setForm={setForm}
                disabled={controlsDisabled}
                apiKeyLabel={t('ai_providers.codex_add_modal_key_label')}
                baseUrlLabel={t('ai_providers.codex_add_modal_url_label')}
                proxyUrlLabel={t('ai_providers.codex_add_modal_proxy_label')}
                afterBaseUrl={
                    <>
                        <div className="form-group">
                            <ToggleSwitch
                                label={t('channels_tools.native_websockets')}
                                checked={Boolean(form.websockets)}
                                onChange={value => setForm(prev => ({ ...prev, websockets: value }))}
                                disabled={controlsDisabled}
                            />
                        </div>
                        <div className="form-group">
                            <ToggleSwitch
                                label={t('channels_tools.http_to_websockets')}
                                checked={Boolean(form.httpToWebsockets)}
                                onChange={value => setForm(prev => ({ ...prev, httpToWebsockets: value }))}
                                disabled={controlsDisabled}
                            />
                            <div className="hint">{t('channels_tools.websocket_hint')}</div>
                        </div>
                    </>
                }
            />
            <div className="form-group">
                <ToggleSwitch
                    label={t('ai_providers.codex_alpha_search_label')}
                    checked={Boolean(form.alphaSearch)}
                    onChange={value => setForm(prev => ({ ...prev, alphaSearch: value }))}
                    disabled={controlsDisabled}
                />
                <div className="hint">{t('ai_providers.codex_alpha_search_hint')}</div>
            </div>
            <div className="form-group">
                <label htmlFor="codex-credential-cloaking">{t('ai_providers.codex_cloaking_label')}</label>
                <Select
                    id="codex-credential-cloaking"
                    ariaLabel={t('ai_providers.codex_cloaking_label')}
                    ariaDescribedBy="codex-credential-cloaking-hint"
                    value={form.disableCodexCloaking === undefined ? 'inherit' : cloakingMode}
                    options={[
                        { value: 'inherit', label: t('ai_providers.codex_cloaking_inherit') },
                        { value: 'enabled', label: t('ai_providers.codex_cloaking_enabled') },
                        { value: 'disabled', label: t('ai_providers.codex_cloaking_disabled') },
                    ]}
                    onChange={value =>
                        setForm(prev => ({
                            ...prev,
                            disableCodexCloaking: value === 'inherit' ? undefined : value === 'disabled',
                        }))
                    }
                    disabled={controlsDisabled}
                />
                <div className="hint" id="codex-credential-cloaking-hint">
                    {t('ai_providers.codex_cloaking_hint')}
                </div>
            </div>
            <ProviderModelSection
                form={form}
                setForm={setForm}
                disabled={controlsDisabled}
                discovery={discovery}
                discoveryDisabled={!canOpenDiscovery}
                i18nPrefix="codex"
            >
                <ModelTestPanel
                    testModel={testModel}
                    setTestModel={setTestModel}
                    testStatus={testStatus}
                    setTestStatus={setTestStatus}
                    testMessage={testMessage}
                    setTestMessage={setTestMessage}
                    modelSelectOptions={modelSelectOptions}
                    availableModels={availableModels}
                    isTesting={isTesting}
                    disabled={controlsDisabled}
                    i18nPrefix="ai_providers.codex"
                    onTest={runCodexConnectivityTest}
                    allowEmptyModelTest={!hasConfiguredModels}
                    testHint={
                        hasConfiguredModels && !availableModels.length
                            ? t('channels_tools.text_only')
                            : t('channels_tools.codex_probe')
                    }
                />
            </ProviderModelSection>
        </ProviderEditShell>
    )
}

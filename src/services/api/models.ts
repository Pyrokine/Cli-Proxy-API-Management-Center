/**
 * 可用模型获取
 */

import i18n from '@/i18n'
import { normalizeApiBase } from '@/utils/connection'
import { REQUEST_TIMEOUT_MS } from '@/utils/constants'
import { isRecord } from '@/utils/helpers'
import { normalizeModelList, readModelListEntries, readModelName } from '@/utils/models'
import axios, { type AxiosRequestConfig, HttpStatusCode } from 'axios'
import { apiCallApi, getApiCallErrorMessage, isCredentialHeaderName, prepareApiCallAuth } from './apiCall'
import { apiClient, MUTATION_TARGET_REACHED } from './client'
import { type CostRecalculationStatus, modelPricesApi } from './modelPrices'
import type { RequestSpeed } from './usage'

const DEFAULT_CLAUDE_BASE_URL = 'https://api.anthropic.com'
const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com'
const DEFAULT_ANTHROPIC_VERSION = '2023-06-01'
const CLAUDE_MODELS_IN_FLIGHT = new Map<string, Promise<ReturnType<typeof normalizeModelList>>>()
const GEMINI_MODELS_IN_FLIGHT = new Map<string, Promise<ReturnType<typeof normalizeModelList>>>()

export type ClaudeModelDiscoveryOptions = {
    endpoint: string
    authMode: 'anthropic' | 'bearer'
    addAnthropicVersion: boolean
}

export type ModelCatalogPriceStatus = 'complete' | 'partial' | 'unpriced'

export type ModelCatalogTokenRates = {
    prompt?: number
    completion?: number
    cache?: number
    cache_read?: number
    cache_write?: number
    cache_write_5m?: number
    cache_write_1h?: number
    cache_write_30m?: number
    cache_write_12h?: number
}

export type ModelCatalogUtcRateBand = ModelCatalogTokenRates & {
    weekdays: string[]
    start: string
    end: string
}

export type ModelCatalogSpeedRate = {
    speed: Exclude<RequestSpeed, 'unknown'>
    provider?: string
    multiplier: number
    multipliers?: Partial<
        Record<
            | 'prompt'
            | 'completion'
            | 'cache_read'
            | 'cache_write'
            | 'cache_write_5m'
            | 'cache_write_1h'
            | 'cache_write_30m'
            | 'cache_write_12h',
            number
        >
    >
    effective_from?: string
    effective_until?: string
    source?: string
}

export type ModelCatalogConditionalRate = Omit<ModelCatalogTokenRates, 'cache'> & {
    id?: string
    provider?: string
    region?: string
    speed?: Exclude<RequestSpeed, 'unknown'>
    min_input_tokens?: number
    max_input_tokens?: number
    effective_from?: string
    effective_until?: string
    multiplier?: number
    unpriced_buckets?: string[]
    source?: string
}

export type ModelCatalogModalityRate = Omit<ModelCatalogTokenRates, 'cache'> & {
    modality: 'text' | 'image' | 'audio' | 'video'
}

export type ModelCatalogChargeRate = {
    kind: string
    unit: string
    price: number
    per_units: number
    provider?: string
    region?: string
    speed?: Exclude<RequestSpeed, 'unknown'>
    resolution?: string
    source?: string
}

export type ModelCatalogCoverageGap = {
    dimension: 'input_length' | 'cache_write_ttl' | 'region' | 'modality' | 'tools' | 'unconditional' | 'calendar'
    reason: string
}

export type ModelCatalogPrice = ModelCatalogTokenRates & {
    utc_rate_bands?: ModelCatalogUtcRateBand[]
    speed_rates?: ModelCatalogSpeedRate[]
    conditional_rates?: ModelCatalogConditionalRate[]
    modality_rates?: ModelCatalogModalityRate[]
    charge_rates?: ModelCatalogChargeRate[]
    request_scoped?: boolean
    coverage_gaps?: ModelCatalogCoverageGap[]
    status?: ModelCatalogPriceStatus
    auto_apply?: boolean
    currency?: string
    source?: string
    checked_at?: string
    effective_from?: string
    effective_until?: string
    region?: string
    service_tier?: string
    unpriced_reason?: string
    limitations?: string[]
}

export type ModelCatalogFileModel = {
    name: string
    provider: string
    channel: string
    group: string
    display_name?: string
    user_created: boolean
    enabled: boolean
    speed?: string
    aliases?: string[]
    price?: ModelCatalogPrice
}

export type ModelCatalogRow = ModelCatalogFileModel & {
    id: string
    runtime_available: boolean
    runtime_only?: boolean
    runtime_providers?: string[]
    runtime_available_providers?: string[]
    runtime_configured_clients?: number
    runtime_available_clients?: number
    runtime_quota_cooldown_clients?: number
    runtime_suspended_clients?: number
    runtime_ambiguous_aliases?: string[]
    requestable: boolean
    speed_options?: string[]
    not_requestable_reason?: string
    api_key_eligible_count?: number
    runtime_ids?: string[]
    billing_prices?: ModelBillingPrice[]
    api_key_blocked_count?: number
    credential_excluded_count?: number
    credential_configured_count?: number
}

export type ModelCatalogLoadSource = 'current' | 'previous' | 'initialized'

export type ModelBillingPrice = { name: string; price?: ModelCatalogPrice }

export type ModelCatalogMeta = {
    revision?: string
    impact_revision?: string
    models_config: string
    previous_models_config: string
    load_source: ModelCatalogLoadSource
    recovered_from_previous: boolean
    current_error?: string
    defaults_version: string
    schema_version: number
    removed_default_count: number
}

export type ModelCatalogResponse = {
    models: ModelCatalogRow[]
    meta: ModelCatalogMeta
    recalculation_pending?: boolean
}

export type ModelCatalogPatchRequest = {
    name: string
    provider?: string
    channel?: string
    group?: string
    display_name?: string
    'display-name'?: string
    enabled?: boolean
    speed?: string
    aliases?: string[]
    alias_channel?: string
    price?: ModelCatalogPrice
    clear_price?: boolean
    recalculate_costs?: boolean
    revision?: string
}

export type CostRecalculationScope = { model?: string; from?: string; to?: string }
export type CostPreviewRequest = { scope: CostRecalculationScope; price?: ModelCatalogPrice; clear_price?: boolean }
export type CostPreview = {
    scope: CostRecalculationScope
    revision: string
    price_revision: string
    min_event_id: string
    max_event_id: string
    first_request?: string
    last_request?: string
    event_count: number
    changed_events: number
    before_micro: string
    after_micro: string
    delta_micro: string
    unpriced_before: number
    unpriced_after: number
    partial_before: number
    partial_after: number
}
export type CostReview = { preview: CostPreview; catalog_revision: string }

export type ModelCatalogFieldChange = {
    current?: unknown
    default?: unknown
}

export type ModelCatalogDefaultUpdateChange = {
    id: string
    name: string
    type: 'new_default' | 'changed_default' | 'restore_removed_default' | 'default_removed_upstream'
    custom?: boolean
    unpriced?: boolean
    current?: ModelCatalogFileModel
    default?: ModelCatalogFileModel
    fields?: Record<string, ModelCatalogFieldChange>
}

export type ModelCatalogDefaultUpdatePreview = {
    selective?: boolean
    current_defaults_version: string
    latest_defaults_version: string
    revision?: string
    changes: ModelCatalogDefaultUpdateChange[]
}

export type ModelCatalogApplyDecision = {
    name: string
    action:
        | 'use_default'
        | 'restore'
        | 'adopt'
        | 'remove_default'
        | 'keep_current'
        | 'skip'
        | 'use_price'
        | 'use_definition'
        | 'remove_definition'
}

export type ModelCatalogApplyResult = {
    status: string
    backup_path?: string
    applied: number
}

export type ModelCatalogApplyDefaultUpdateResponse = {
    result: ModelCatalogApplyResult
    catalog: ModelCatalogResponse
}

type ModelRequestOptions = {
    proxyUrl?: string
    authIndex?: string
    signal?: AbortSignal
}

function ensureModelRequestActive(authGeneration: number, signal?: AbortSignal): void {
    signal?.throwIfAborted()
    if (authGeneration !== apiClient.getAuthGeneration()) {
        throw new axios.Cancel(i18n.t('common.connection_changed'))
    }
}

function readModelPage(
    result: Awaited<ReturnType<typeof apiCallApi.request>>,
    authGeneration: number,
    signal?: AbortSignal
): unknown {
    ensureModelRequestActive(authGeneration, signal)
    if (result.statusCode < HttpStatusCode.Ok || result.statusCode >= HttpStatusCode.MultipleChoices) {
        throw new Error(getApiCallErrorMessage(result))
    }
    return result.body ?? result.bodyText
}

/** Fetch models from an endpoint via apiCall proxy and return a deduplicated list. */
async function fetchModelList(
    endpoint: string,
    { headers, draftToken }: ReturnType<typeof prepareApiCallAuth>,
    { proxyUrl, authIndex, signal }: ModelRequestOptions
): Promise<ReturnType<typeof normalizeModelList>> {
    const authGeneration = apiClient.getAuthGeneration()
    signal?.throwIfAborted()
    const result = await apiCallApi.request(
        {
            method: 'GET',
            url: endpoint,
            header: Object.keys(headers).length ? headers : undefined,
            proxyUrl,
            authIndex: authIndex?.trim() || undefined,
            draftToken,
        },
        { signal }
    )
    return parseModelListResponse(readModelPage(result, authGeneration, signal))
}

function isValidModelListEntry(entry: unknown): boolean {
    if (typeof entry === 'string') {
        return entry.trim().length > 0
    }
    const name = isRecord(entry) ? readModelName(entry) : undefined
    return typeof name === 'string' && name.trim().length > 0
}

function parseModelListResponse(
    input: unknown,
    { dedupe = true, runtime = false } = {}
): ReturnType<typeof normalizeModelList> {
    let payload = input
    if (typeof input === 'string') {
        try {
            payload = JSON.parse(input)
        } catch {
            throw new Error(i18n.t('models.invalid_discovery_response'))
        }
    }
    const entries = readModelListEntries(payload)
    if (!entries || !entries.every(isValidModelListEntry)) {
        throw new Error(i18n.t('models.invalid_discovery_response'))
    }
    return normalizeModelList(payload, { dedupe, runtime })
}

const TOKEN_HEADER_TEMPLATE_PATTERN = /^(?:\$TOKEN\$|(?:Bearer|Basic|ApiKey)\s+\$TOKEN\$)$/i

const canDeduplicateModelRequest = (headers: Record<string, string>, proxyUrl?: string, draftToken?: string) => {
    if (draftToken || proxyUrl?.trim()) {
        return false
    }
    return Object.entries(headers).every(
        ([key, value]) => !isCredentialHeaderName(key) || TOKEN_HEADER_TEMPLATE_PATTERN.test(value.trim())
    )
}

const buildRequestSignature = (url: string, headers: Record<string, string>, authIndex?: string) => {
    const headerSignature = Object.entries(headers)
        .sort(([a], [b]) => a.toLowerCase().localeCompare(b.toLowerCase()))
        .map(([key, value]) => [key, value])
    return JSON.stringify({
        authGeneration: apiClient.getAuthGeneration(),
        url,
        authIndex: authIndex ?? '',
        headers: headerSignature,
    })
}

const buildModelsEndpoint = (baseUrl: string): string => {
    const normalized = normalizeApiBase(baseUrl)
    if (!normalized) {
        return ''
    }
    const trimmed = normalized.replace(/\/+$/g, '').replace(/\/(?:chat\/completions|completions|responses)$/i, '')
    if (/\/models$/i.test(trimmed)) {
        return trimmed
    }
    return `${trimmed}/models`
}

const buildV1ModelsEndpoint = (baseUrl: string): string => {
    const normalized = normalizeApiBase(baseUrl)
    if (!normalized) {
        return ''
    }
    const trimmed = normalized.replace(/\/+$/g, '').replace(/\/(?:chat\/completions|completions|responses)$/i, '')
    if (/\/v1\/models$/i.test(trimmed)) {
        return trimmed
    }
    if (/\/v1$/i.test(trimmed)) {
        return `${trimmed}/models`
    }
    return `${trimmed}/v1/models`
}

const buildClaudeModelsEndpoint = (baseUrl: string, discovery?: ClaudeModelDiscoveryOptions): string => {
    const discoveryEndpoint = normalizeApiBase(discovery?.endpoint)
    if (discoveryEndpoint) {
        return discoveryEndpoint
    }
    const normalized = normalizeApiBase(baseUrl)
    const fallback = normalized || DEFAULT_CLAUDE_BASE_URL
    let trimmed = fallback.replace(/\/+$/g, '')
    trimmed = trimmed.replace(/\/v1\/models$/i, '')
    trimmed = trimmed.replace(/\/v1(?:\/.*)?$/i, '')
    return `${trimmed}/v1/models`
}

const buildGeminiModelsEndpoint = (baseUrl: string): string => {
    const normalized = normalizeApiBase(baseUrl)
    const fallback = normalized || DEFAULT_GEMINI_BASE_URL
    const trimmed = fallback.replace(/\/+$/g, '')
    const version = trimmed.match(/\/(?<version>v1(?:beta|alpha)?)(?:\/|$)/i)?.[1] ?? 'v1beta'
    return `${trimmed.replace(/\/v1(?:beta|alpha)?(?:\/.*)?$/i, '')}/${version}/models`
}

const stripGeminiModelResourceName = (value: string): string => {
    const trimmed = String(value ?? '').trim()
    if (!trimmed) {
        return ''
    }
    return trimmed.replace(/^\/?models\//i, '')
}

const headerKeys = (headers: Record<string, string>, name: string) => {
    const target = name.toLowerCase()
    return Object.keys(headers).filter(key => key.toLowerCase() === target)
}

const hasHeader = (headers: Record<string, string>, name: string) => headerKeys(headers, name).length > 0

const assertSingleCredentialHeaders = (headers: Record<string, string>) => {
    const credentialNames = ['authorization', 'x-api-key']
    credentialNames.forEach(name => {
        const keys = headerKeys(headers, name)
        if (keys.length > 1) {
            throw new Error(`Duplicate credential header: ${keys[1]}`)
        }
    })
}

const removeHeader = (headers: Record<string, string>, name: string) => {
    headerKeys(headers, name).forEach(key => delete headers[key])
}

type NormalizedDiscoveryHeaders = {
    headers: Record<string, string>
    maskedHeaderNames?: string[]
}

const renameMaskedHeader = (names: string[] | undefined, from: string, to: string): string[] | undefined =>
    names?.map(name => (name.toLowerCase() === from ? to : name))

const normalizeBearerDiscoveryHeaders = (
    headers: Record<string, string>,
    maskedHeaderNames?: string[]
): NormalizedDiscoveryHeaders => {
    const normalized = { ...headers }
    assertSingleCredentialHeaders(normalized)

    const authorizationKey = headerKeys(normalized, 'authorization')[0]
    const apiKeyHeader = headerKeys(normalized, 'x-api-key')[0]
    let normalizedMaskedHeaderNames = maskedHeaderNames
    if (!authorizationKey && apiKeyHeader) {
        normalized.Authorization = normalized[apiKeyHeader]
        delete normalized[apiKeyHeader]
        normalizedMaskedHeaderNames = renameMaskedHeader(maskedHeaderNames, 'x-api-key', 'authorization')
    }
    return { headers: normalized, maskedHeaderNames: normalizedMaskedHeaderNames }
}

const normalizeAnthropicDiscoveryHeaders = (
    headers: Record<string, string>,
    maskedHeaderNames?: string[]
): NormalizedDiscoveryHeaders => {
    const normalized = { ...headers }
    assertSingleCredentialHeaders(normalized)

    const authorizationKey = headerKeys(normalized, 'authorization')[0]
    const apiKeyHeader = headerKeys(normalized, 'x-api-key')[0]
    let normalizedMaskedHeaderNames = maskedHeaderNames
    if (!apiKeyHeader && authorizationKey) {
        const authorization = normalized[authorizationKey].trim()
        normalized['x-api-key'] = authorization.replace(/^Bearer\s+/i, '')
        delete normalized[authorizationKey]
        normalizedMaskedHeaderNames = renameMaskedHeader(maskedHeaderNames, 'authorization', 'x-api-key')
    }
    return { headers: normalized, maskedHeaderNames: normalizedMaskedHeaderNames }
}

const fetchModelsViaApiCallWithEndpoint = async (
    endpoint: string,
    apiKey: string | undefined,
    headers: Record<string, string>,
    options: ModelRequestOptions
) => {
    if (!endpoint) {
        throw new Error('Invalid base url')
    }

    const prepared = prepareApiCallAuth({
        headers,
        apiKey,
        authIndex: options.authIndex,
        preferredHeader: 'Authorization',
        authorizationScheme: 'Bearer',
    })

    return fetchModelList(endpoint, prepared, options)
}

export const modelsApi = {
    async fetchRuntimeModels(config?: AxiosRequestConfig) {
        const response = await apiClient.get<{ models?: unknown[]; data?: unknown[] } | unknown[]>(
            '/runtime-models',
            config
        )
        return parseModelListResponse(response, { runtime: true })
    },

    async fetchModelCatalog() {
        return apiClient.get<ModelCatalogResponse>('/model-catalog')
    },

    async previewCosts(request: CostPreviewRequest, revision?: string, signal?: AbortSignal) {
        return apiClient.post<CostReview>('/usage/recalculate-costs/preview', request, {
            ...(revision ? { headers: { 'If-Match': revision } } : {}),
            signal,
            timeout: 610_000,
        })
    },

    async confirmCosts({ preview, catalog_revision }: CostReview) {
        return apiClient.post<CostRecalculationStatus>(
            '/usage/recalculate-costs/confirm',
            { preview, confirm: true },
            {
                headers: { 'If-Match': catalog_revision },
                timeout: 130_000,
                mutationReadback: () => modelPricesApi.getRecalculationStatus(),
            }
        )
    },

    async setModelsEnabled(names: string[], enabled: boolean, revision: string) {
        return apiClient.patch<ModelCatalogResponse>(
            '/model-catalog/enabled',
            { names, enabled },
            {
                headers: { 'If-Match': revision },
                mutationReadback: () => modelsApi.fetchModelCatalog(),
            }
        )
    },

    async patchModelCatalogModel({ revision, ...request }: ModelCatalogPatchRequest) {
        return apiClient.patch<ModelCatalogResponse>('/model-catalog', request, {
            ...(revision ? { headers: { 'If-Match': revision } } : {}),
            mutationReadback: () => modelsApi.fetchModelCatalog(),
        })
    },

    async deleteModelCatalogModel(name: string) {
        return apiClient.delete<ModelCatalogResponse>('/model-catalog', {
            ...{ params: { name } },
            mutationReadback: () => modelsApi.fetchModelCatalog(),
        })
    },

    async fetchDefaultUpdatePreview() {
        return apiClient.get<ModelCatalogDefaultUpdatePreview>('/model-catalog/default-update')
    },

    async applyDefaultUpdate(decisions: ModelCatalogApplyDecision[], revision?: string, recalculateCosts?: boolean) {
        return apiClient.post<ModelCatalogApplyDefaultUpdateResponse>(
            '/model-catalog/default-update/apply',
            { decisions, ...(recalculateCosts === undefined ? {} : { recalculate_costs: recalculateCosts }) },
            {
                ...(revision ? { headers: { 'If-Match': revision } } : {}),
                mutationReadback: async data => {
                    const catalog = await modelsApi.fetchModelCatalog()
                    const keptCurrent = decisions.every(({ action }) => action === 'keep_current' || action === 'skip')
                    const result = isRecord(data) && isRecord(data.result) ? data.result : undefined
                    if (keptCurrent && result?.status === 'ok' && result.applied === 0) {
                        return MUTATION_TARGET_REACHED
                    }
                    return catalog
                },
            }
        )
    },

    /** Fetch available models from the public /v1/models endpoint. */
    async fetchModels(
        baseUrl: string,
        apiKey?: string,
        headers: Record<string, string> = {},
        config?: AxiosRequestConfig
    ) {
        const endpoint = buildV1ModelsEndpoint(baseUrl)
        if (!endpoint) {
            throw new Error('Invalid base url')
        }

        const resolvedHeaders = { ...headers }
        if (apiKey) {
            resolvedHeaders.Authorization = `Bearer ${apiKey}`
        }

        const response = await axios.get(endpoint, {
            ...config,
            timeout: config?.timeout ?? REQUEST_TIMEOUT_MS,
            headers: {
                ...config?.headers,
                ...resolvedHeaders,
            },
        })
        const payload = response.data?.data ?? response.data?.models ?? response.data
        return parseModelListResponse(payload)
    },

    /**
     * Fetch models from /v1/models endpoint via api-call.
     * Useful when the configured baseUrl is the upstream host root (e.g. https://api.example.com).
     */
    async fetchV1ModelsViaApiCall(
        baseUrl: string,
        apiKey?: string,
        headers: Record<string, string> = {},
        proxyUrl?: string,
        authIndex?: string,
        signal?: AbortSignal
    ) {
        return fetchModelsViaApiCallWithEndpoint(buildV1ModelsEndpoint(baseUrl), apiKey, headers, {
            proxyUrl,
            authIndex,
            signal,
        })
    },

    /**
     * Fetch models from /models endpoint via api-call (for OpenAI provider discovery)
     */
    async fetchModelsViaApiCall(
        baseUrl: string,
        apiKey?: string,
        headers: Record<string, string> = {},
        proxyUrl?: string,
        authIndex?: string,
        signal?: AbortSignal
    ) {
        return fetchModelsViaApiCallWithEndpoint(buildModelsEndpoint(baseUrl), apiKey, headers, {
            proxyUrl,
            authIndex,
            signal,
        })
    },

    buildV1ModelsEndpoint(baseUrl: string) {
        return buildV1ModelsEndpoint(baseUrl)
    },

    buildClaudeModelsEndpoint(baseUrl: string, discovery?: ClaudeModelDiscoveryOptions) {
        return buildClaudeModelsEndpoint(baseUrl, discovery)
    },

    buildGeminiModelsEndpoint(baseUrl: string) {
        return buildGeminiModelsEndpoint(baseUrl)
    },

    /**
     * Fetch Claude models from /v1/models via api-call.
     * Anthropic requires `x-api-key` and `anthropic-version` headers.
     */
    async fetchClaudeModelsViaApiCall(
        baseUrl: string,
        apiKey?: string,
        headers: Record<string, string> = {},
        proxyUrl?: string,
        authIndex?: string,
        discovery?: ClaudeModelDiscoveryOptions,
        apiKeyIsMasked?: boolean,
        maskedHeaderNames?: string[],
        signal?: AbortSignal
    ) {
        const endpoint = buildClaudeModelsEndpoint(baseUrl, discovery)
        if (!endpoint) {
            throw new Error('Invalid base url')
        }

        const usesBearerAuth = discovery?.authMode === 'bearer'
        const normalizedAuth = usesBearerAuth
            ? normalizeBearerDiscoveryHeaders(headers, maskedHeaderNames)
            : normalizeAnthropicDiscoveryHeaders(headers, maskedHeaderNames)
        const prepared = prepareApiCallAuth({
            headers: normalizedAuth.headers,
            apiKey,
            authIndex,
            preferredHeader: usesBearerAuth ? 'Authorization' : 'x-api-key',
            headerNames: usesBearerAuth ? ['x-api-key'] : ['Authorization'],
            authorizationScheme: usesBearerAuth ? 'Bearer' : undefined,
            apiKeyIsMasked,
            maskedHeaderNames: normalizedAuth.maskedHeaderNames,
        })
        if (usesBearerAuth) {
            const credentialHeaders = Object.entries(prepared.headers)
                .filter(([name, value]) => isCredentialHeaderName(name) || value.includes('$TOKEN$'))
                .map(([name]) => name)
            if (prepared.draftToken || credentialHeaders.length > 0) {
                for (const name of credentialHeaders) {
                    removeHeader(prepared.headers, name)
                }
                removeHeader(prepared.headers, 'authorization')
                prepared.headers.Authorization = 'Bearer $TOKEN$'
            }
        }
        if (discovery?.addAnthropicVersion === false) {
            removeHeader(prepared.headers, 'anthropic-version')
        } else if (!hasHeader(prepared.headers, 'anthropic-version')) {
            prepared.headers['anthropic-version'] = DEFAULT_ANTHROPIC_VERSION
        }

        const options = { proxyUrl, authIndex, signal }
        if (signal || !canDeduplicateModelRequest(prepared.headers, proxyUrl, prepared.draftToken)) {
            return fetchModelList(endpoint, prepared, options)
        }

        const signature = buildRequestSignature(endpoint, prepared.headers, authIndex)
        const existing = CLAUDE_MODELS_IN_FLIGHT.get(signature)
        if (existing) {
            return existing
        }

        const request = fetchModelList(endpoint, prepared, options)
        CLAUDE_MODELS_IN_FLIGHT.set(signature, request)
        try {
            return await request
        } finally {
            CLAUDE_MODELS_IN_FLIGHT.delete(signature)
        }
    },

    /**
     * Fetch Gemini model metadata through the configured endpoint.
     * Gemini API accepts API key via query param or `x-goog-api-key` header.
     */
    async fetchGeminiModelsViaApiCall(
        baseUrl: string,
        apiKey?: string,
        headers: Record<string, string> = {},
        proxyUrl?: string,
        authIndex?: string,
        signal?: AbortSignal
    ) {
        const authGeneration = apiClient.getAuthGeneration()
        const endpoint = buildGeminiModelsEndpoint(baseUrl)
        if (!endpoint) {
            throw new Error('Invalid base url')
        }

        const prepared = prepareApiCallAuth({
            headers,
            apiKey,
            authIndex,
            preferredHeader: 'x-goog-api-key',
            headerNames: ['Authorization'],
        })

        const fetchPages = async () => {
            const seen = new Set<string>()
            const collected: ReturnType<typeof normalizeModelList> = []
            let pageToken = ''

            for (let page = 0; page < 20; page += 1) {
                ensureModelRequestActive(authGeneration, signal)
                const url = new URL(endpoint)
                if (pageToken) {
                    url.searchParams.set('pageToken', pageToken)
                }

                const result = await apiCallApi.request(
                    {
                        method: 'GET',
                        url: url.toString(),
                        header: Object.keys(prepared.headers).length ? prepared.headers : undefined,
                        proxyUrl,
                        authIndex: authIndex?.trim() || undefined,
                        draftToken: prepared.draftToken,
                    },
                    { signal }
                )

                const payload = readModelPage(result, authGeneration, signal)
                const normalized = parseModelListResponse(payload, { dedupe: false })
                normalized.forEach(model => {
                    const name = stripGeminiModelResourceName(model.name)
                    const key = name
                    if (!key || seen.has(key)) {
                        return
                    }
                    seen.add(key)
                    const resolved = { ...model, name }
                    if (resolved.alias && resolved.alias.trim() === name) {
                        resolved.alias = undefined
                    }
                    collected.push(resolved)
                })

                pageToken = isRecord(payload) && typeof payload.nextPageToken === 'string' ? payload.nextPageToken : ''
                if (!pageToken) {
                    return collected
                }
            }

            throw new Error(i18n.t('models.incomplete_discovery_response'))
        }

        if (signal || !canDeduplicateModelRequest(prepared.headers, proxyUrl, prepared.draftToken)) {
            return fetchPages()
        }

        const signature = buildRequestSignature(endpoint, prepared.headers, authIndex)
        const existing = GEMINI_MODELS_IN_FLIGHT.get(signature)
        if (existing) {
            return existing
        }

        const request = fetchPages()
        GEMINI_MODELS_IN_FLIGHT.set(signature, request)
        try {
            return await request
        } finally {
            GEMINI_MODELS_IN_FLIGHT.delete(signature)
        }
    },
}

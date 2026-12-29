/**
 * Axios API 客户端
 * 替代原项目 src/core/api-client.js
 */

import i18n from '@/i18n'
import type { ApiClientConfig, ApiError } from '@/types'
import type { ManagementMutationReceipt, ManagementMutationResult } from '@/types/api'
import { computeApiUrl } from '@/utils/connection'
import { BUILD_DATE_HEADER_KEYS, REQUEST_TIMEOUT_MS, VERSION_HEADER_KEYS } from '@/utils/constants'
import axios, { AxiosInstance, AxiosRequestConfig, AxiosResponse, HttpStatusCode } from 'axios'

type AuthScopedRequestConfig = AxiosRequestConfig & {
    __authGeneration?: number
    __mutationId?: string
    onMutationReceipt?: (receipt: ManagementMutationReceipt) => void
    /** GET 创建操作通过此回调声明意图并读回资源 */
    mutationReadback?: (data: unknown, receipt: ManagementMutationReceipt) => Promise<unknown>
}

export const MUTATION_TARGET_REACHED = Symbol('mutation-target-reached')
export const MUTATION_PARTIAL_CONFIRMED = Symbol('mutation-partial-confirmed')
export const MANAGEMENT_SESSION_HEADER = 'X-CPA-Management-Session-Token'
export const isManagementSessionToken = (value: unknown): value is string =>
    typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)

const UUID_VERSION_RANDOM_BITS = 0x0f
const UUID_V4_VERSION_BITS = 0x40
const UUID_VARIANT_RANDOM_BITS = 0x3f
const UUID_RFC_VARIANT_BITS = 0x80

const OAUTH_CREATION_PATHS = new Set([
    '/anthropic-auth-url',
    '/codex-auth-url',
    '/gemini-cli-auth-url',
    '/google-ultra-auth-url',
    '/antigravity-auth-url',
    '/qwen-auth-url',
    '/kimi-auth-url',
    '/kimi-ai-auth-url',
    '/xai-auth-url',
    '/meta-auth-url',
    '/devin-auth-url',
    '/iflow-auth-url',
])

function isMutationEffect(value: unknown): boolean {
    if (!value || typeof value !== 'object') {
        return false
    }
    const { kind, target } = value as Record<string, unknown>
    return [kind, target].every(field => typeof field === 'string' && field.length > 0)
}

export function parseManagementMutationResult(
    value: unknown,
    mutationId: string
): ManagementMutationResult | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return undefined
    }
    const result = value as Record<string, unknown>
    const validRequest = typeof result.request_id === 'string' && result.request_id.trim()
    const validOutcome =
        typeof result.outcome === 'string' && ['succeeded', 'rejected', 'partial', 'uncertain'].includes(result.outcome)
    if (result.mutation_id !== mutationId || !validRequest || !validOutcome) {
        return undefined
    }
    if (typeof result.confirmed_effect !== 'boolean' || typeof result.audit_available !== 'boolean') {
        return undefined
    }
    if (!Array.isArray(result.effects) || !result.effects.every(isMutationEffect)) {
        return undefined
    }
    const hasEffects = result.effects.length > 0
    if (result.confirmed_effect !== hasEffects) {
        return undefined
    }
    const reportsChanges = result.outcome === 'succeeded' || result.outcome === 'partial'
    if (reportsChanges && (!result.confirmed_effect || !result.audit_available)) {
        return undefined
    }
    if (result.outcome === 'rejected' && (result.confirmed_effect || !result.audit_available)) {
        return undefined
    }
    return result as unknown as ManagementMutationResult
}

export function mutationReceiptError(receipt: ManagementMutationReceipt): ApiError {
    const outcome = receipt.recovery ?? receipt.result?.outcome ?? 'uncertain'
    const message = i18n.t(`common.mutation_${outcome}`)
    const identity = i18n.t('common.mutation_identity', {
        mutationId: receipt.mutation_id,
        requestId: receipt.request_id ?? '—',
    })
    return Object.assign(new Error(`${message} ${identity}`), {
        name: 'ApiError',
        mutation: receipt,
        requestId: receipt.request_id,
    })
}

const finiteNonNegativeNumber = (value: unknown): number | undefined => {
    if (typeof value !== 'number' && typeof value !== 'string') {
        return undefined
    }
    const parsed = Number(value)
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
}

export function parseRetryAfterSeconds(value: unknown, nowMs = Date.now()): number | undefined {
    const seconds = finiteNonNegativeNumber(value)
    if (seconds !== undefined) {
        return Math.ceil(seconds)
    }
    if (typeof value !== 'string') {
        return undefined
    }
    const retryAt = Date.parse(value)
    if (!Number.isFinite(retryAt)) {
        return undefined
    }
    return Math.max(0, Math.ceil((retryAt - nowMs) / 1000))
}

function usageBackupMissingMessage(url?: string): string | undefined {
    const [path, query] = url?.split('?') ?? []
    if (path === '/usage/export') {
        return 'usage backup encryption key unavailable'
    }
    if (path === '/usage/import') {
        return 'usage backup decryption key unavailable'
    }
    if (path === '/usage/events' && new URLSearchParams(query).get('export') === 'true') {
        return 'usage event export key unavailable'
    }
}

function responseErrorMessage(body: Record<string, unknown> | null, fallback: string): string {
    const message = typeof body?.message === 'string' ? body.message : undefined
    const error = body?.error
    if (typeof error === 'string') {
        return message?.trim() && message !== error ? `${error}: ${message}` : error
    }
    if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
        return error.message
    }
    return message ?? (fallback || 'Request failed')
}

function retryTiming(responseRecord: Record<string, unknown> | null, header: string | null) {
    const bodyRetryAfter = finiteNonNegativeNumber(responseRecord?.retry_after_seconds)
    const headerRetryAfter = parseRetryAfterSeconds(header)
    const retryAfterSeconds = Math.max(
        bodyRetryAfter === undefined ? 0 : Math.ceil(bodyRetryAfter),
        headerRetryAfter ?? 0
    )
    const retryAt = retryAfterSeconds > 0 ? new Date(Date.now() + retryAfterSeconds * 1000) : undefined
    const retryDate = retryAt && Number.isFinite(retryAt.getTime()) ? retryAt.toISOString() : undefined
    const bannedUntil =
        typeof responseRecord?.banned_until === 'string' && responseRecord.banned_until.trim()
            ? responseRecord.banned_until
            : retryDate
    return { retryAfterSeconds: retryAfterSeconds > 0 ? retryAfterSeconds : undefined, rateLimitUntil: bannedUntil }
}

class ApiClient {
    private instance: AxiosInstance
    private apiBase: string = ''
    private sessionToken: string = ''

    /** 标记认证已失败，阻止后续请求继续发送 */
    private authFailed: boolean = false

    /** 请求所属的认证会话，配置变化时递增 */
    private authGeneration: number = 0

    constructor() {
        this.instance = axios.create({
            timeout: REQUEST_TIMEOUT_MS,
            headers: {
                'Content-Type': 'application/json',
            },
        })

        this.setupInterceptors()
    }

    /**
     * 设置 API 配置
     */
    setConfig(config: ApiClientConfig): void
    setConfig(config: ApiClientConfig, rotateResourceSession: true): Promise<void>
    setConfig(config: ApiClientConfig, rotateResourceSession = false): void | Promise<void> {
        this.authGeneration += 1
        this.apiBase = computeApiUrl(config.apiBase)
        this.sessionToken = config.sessionToken ?? ''
        this.authFailed = false

        if (config.timeout) {
            this.instance.defaults.timeout = config.timeout
        } else {
            this.instance.defaults.timeout = REQUEST_TIMEOUT_MS
        }
        if (rotateResourceSession) {
            const generation = this.authGeneration
            const base = this.apiBase.replace(/\/v0\/management$/, '')
            const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
            let started = false
            const rotate = async () => {
                signal.throwIfAborted()
                if (generation !== this.authGeneration) {
                    throw new Error(i18n.t('common.connection_changed'))
                }
                started = true
                const response = await fetch(`${base}/v0/resource/plugins/session`, {
                    method: 'POST',
                    credentials: 'include',
                    redirect: 'error',
                    signal,
                    headers: { [MANAGEMENT_SESSION_HEADER]: this.sessionToken },
                })
                if (generation !== this.authGeneration) {
                    throw new Error(i18n.t('common.connection_changed'))
                }
                if (
                    response.status === HttpStatusCode.NotFound ||
                    response.status === HttpStatusCode.MethodNotAllowed
                ) {
                    console.warn('Server does not support plugin resource session rotation', response.status)
                    return
                }
                if (response.status !== 204) {
                    throw await this.fetchResponseError(response)
                }
            }
            return typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function'
                ? navigator.locks
                      .request(`cpam:plugin-resource-session:${new URL(base).hostname}`, { signal }, rotate)
                      .catch((error: unknown) => {
                          if (started || signal.aborted) {
                              throw error
                          }
                          console.warn('Plugin session cross-tab coordination unavailable:', error)
                          return rotate()
                      })
                : rotate()
        }
    }

    async createManagementSession(apiBase: string, key: string): Promise<string> {
        const baseURL = computeApiUrl(apiBase)
        if (!baseURL || !key) {
            throw Object.assign(new Error(i18n.t('login.error_required')), { status: 400 })
        }
        const response = await fetch(`${baseURL}/session`, {
            method: 'POST',
            credentials: 'omit',
            redirect: 'error',
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            headers: { Authorization: `Bearer ${key}` },
        }).catch((error: unknown) => {
            const timeout = error instanceof Error && error.name === 'TimeoutError'
            throw Object.assign(new Error(timeout ? 'Request timed out' : 'Network Error'), {
                code: timeout ? 'ECONNABORTED' : 'ERR_NETWORK',
            })
        })
        if (response.status === HttpStatusCode.NotFound || response.status === HttpStatusCode.MethodNotAllowed) {
            throw Object.assign(new Error(i18n.t('login.error_session_unsupported')), {
                status: response.status,
                backendCode: 'management_session_unsupported',
            })
        }
        if (response.status !== HttpStatusCode.Created) {
            throw await this.fetchResponseError(response)
        }
        const data = (await response.json().catch(() => null)) as { session_token?: unknown } | null
        if (!isManagementSessionToken(data?.session_token)) {
            throw Object.assign(new Error(i18n.t('login.error_session_response')), {
                backendCode: 'management_session_invalid_response',
            })
        }
        return data.session_token
    }

    async revokeManagementSession(apiBase: string, sessionToken: string): Promise<void> {
        const response = await fetch(`${computeApiUrl(apiBase)}/session`, {
            method: 'DELETE',
            credentials: 'omit',
            redirect: 'error',
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            headers: { [MANAGEMENT_SESSION_HEADER]: sessionToken },
        })
        if (response.status !== HttpStatusCode.NoContent && response.status !== HttpStatusCode.Unauthorized) {
            throw await this.fetchResponseError(response)
        }
    }

    invalidateSession(): void {
        if (!this.authFailed || this.sessionToken) {
            this.authGeneration += 1
            this.sessionToken = ''
            this.authFailed = true
        }
    }

    getAuthGeneration(): number {
        return this.authGeneration
    }

    /**
     * GET 请求
     */
    async get<T = unknown>(url: string, config?: AuthScopedRequestConfig): Promise<T> {
        const response = await this.instance.get<T>(url, this.scopeRequest(config))
        return response.data
    }

    /**
     * POST 请求
     */
    async post<T = unknown>(url: string, data?: unknown, config?: AuthScopedRequestConfig): Promise<T> {
        const response = await this.instance.post<T>(url, data, this.scopeRequest(config))
        return response.data
    }

    /**
     * PUT 请求
     */
    async put<T = unknown>(url: string, data?: unknown, config?: AuthScopedRequestConfig): Promise<T> {
        const response = await this.instance.put<T>(url, data, this.scopeRequest(config))
        return response.data
    }

    /**
     * PATCH 请求
     */
    async patch<T = unknown>(url: string, data?: unknown, config?: AuthScopedRequestConfig): Promise<T> {
        const response = await this.instance.patch<T>(url, data, this.scopeRequest(config))
        return response.data
    }

    /**
     * DELETE 请求
     */
    async delete<T = unknown>(url: string, config?: AuthScopedRequestConfig): Promise<T> {
        const response = await this.instance.delete<T>(url, this.scopeRequest(config))
        return response.data
    }

    /**
     * 获取原始响应（用于下载等场景）
     */
    async getRaw(url: string, config?: AxiosRequestConfig): Promise<AxiosResponse> {
        return this.instance.get(url, this.scopeRequest(config))
    }

    /**
     * 发送 FormData
     */
    async postForm<T = unknown>(url: string, formData: FormData, config?: AuthScopedRequestConfig): Promise<T> {
        const response = await this.instance.post<T>(
            url,
            formData,
            this.scopeRequest({
                ...config,
                headers: {
                    ...(config?.headers || {}),
                    'Content-Type': 'multipart/form-data',
                },
            })
        )
        return response.data
    }

    async reconcileMutation(receipt: ManagementMutationReceipt): Promise<ManagementMutationReceipt> {
        const { result: previousResult } = receipt
        const hasAuditedOutcome = previousResult?.audit_available && previousResult.outcome !== 'uncertain'
        if (receipt.authGeneration !== this.authGeneration || hasAuditedOutcome) {
            return receipt
        }
        try {
            const value = await this.get<unknown>(
                `/mutations/${encodeURIComponent(receipt.mutation_id)}`,
                this.scopeRequest({ __authGeneration: receipt.authGeneration })
            )
            if (receipt.authGeneration !== this.authGeneration) {
                return receipt
            }
            const result = parseManagementMutationResult(value, receipt.mutation_id)
            return result
                ? { ...receipt, recovery: undefined, request_id: result.request_id, result }
                : { ...receipt, recovery: 'unavailable' }
        } catch (error: unknown) {
            if (receipt.authGeneration !== this.authGeneration) {
                return receipt
            }
            return {
                ...receipt,
                recovery: (error as ApiError)?.status === HttpStatusCode.NotFound ? 'unknown' : 'unavailable',
            }
        }
    }

    private async fetchResponseError(response: Response): Promise<ApiError> {
        const config = { headers: new axios.AxiosHeaders() }
        const data: unknown = await response.json().catch(() => null)
        return this.handleError(
            new axios.AxiosError(`${response.status} ${response.statusText}`.trim(), undefined, config, undefined, {
                status: response.status,
                statusText: response.statusText,
                data,
                headers: Object.fromEntries(response.headers.entries()),
                config,
            })
        )
    }

    private scopeRequest(config?: AuthScopedRequestConfig): AuthScopedRequestConfig {
        return { ...config, __authGeneration: config?.__authGeneration ?? this.authGeneration }
    }

    private async reconcileResourceMutation(
        receipt: ManagementMutationReceipt,
        readback: NonNullable<AuthScopedRequestConfig['mutationReadback']>,
        data: unknown,
        status: number | undefined,
        error?: ApiError
    ): Promise<void> {
        if (receipt.authGeneration !== this.authGeneration) {
            return
        }
        const current = receipt.metadata_present || error ? await this.reconcileMutation(receipt) : receipt
        if (receipt.authGeneration !== this.authGeneration) {
            return
        }
        let readbackError: Error | undefined
        let targetState: unknown
        try {
            targetState = await readback(data, current)
        } catch (cause: unknown) {
            readbackError = cause instanceof Error ? cause : new Error(String(cause))
        }
        if (receipt.authGeneration !== this.authGeneration) {
            return
        }
        const { result } = current
        const lacksConfirmedEffect = result?.confirmed_effect === false && result.effects.length === 0
        const unchangedTarget =
            targetState === MUTATION_TARGET_REACHED && result?.outcome === 'uncertain' && lacksConfirmedEffect
        const partialResponse = status === HttpStatusCode.MultiStatus && result?.outcome === 'partial'
        const confirmedPartial = partialResponse && !current.recovery && targetState === MUTATION_PARTIAL_CONFIRMED
        const needsConfirmation = current.metadata_present && (current.recovery || result?.outcome !== 'succeeded')
        const unconfirmedMutation = needsConfirmation && !unchangedTarget && !confirmedPartial
        if (error || readbackError || unconfirmedMutation) {
            const failure = error ?? mutationReceiptError(current)
            failure.mutation = current
            failure.requestId = current.request_id
            if (error) {
                failure.message = `${failure.message} ${mutationReceiptError(current).message}`
            }
            if (readbackError) {
                failure.message += ` ${i18n.t('notification.refresh_failed')}: ${readbackError.message}`
            }
            throw failure
        }
    }

    private mutationReceipt(
        config: AuthScopedRequestConfig | undefined,
        headers?: Record<string, unknown>
    ): ManagementMutationReceipt | undefined {
        if (!config?.__mutationId) {
            return undefined
        }
        const encoded = this.readHeader(headers, ['X-CPA-Mutation-Result'])
        let result: ManagementMutationResult | undefined
        if (encoded !== null) {
            try {
                result = parseManagementMutationResult(JSON.parse(encoded), config.__mutationId)
            } catch {
                result = undefined
            }
        }
        return {
            mutation_id: config.__mutationId,
            authGeneration: config.__authGeneration ?? this.authGeneration,
            metadata_present:
                encoded !== null ||
                Object.keys(headers ?? {}).some(key => key.toLowerCase() === 'x-cpa-mutation-result'),
            request_id:
                result?.request_id ?? this.readHeader(headers, ['X-Request-ID', 'X-CPA-Request-ID']) ?? undefined,
            ...(result ? { result } : {}),
        }
    }

    private readHeader(headers: Record<string, unknown> | undefined, keys: string[]): string | null {
        if (!headers) {
            return null
        }

        const normalizeValue = (value: unknown): string | null => {
            if (value === undefined || value === null) {
                return null
            }
            if (Array.isArray(value)) {
                const first = value.find(entry => entry !== undefined && entry !== null && String(entry).trim())
                return first === undefined ? null : String(first)
            }
            const text = String(value)
            return text ? text : null
        }

        const headerGetter = (headers as { get?: (name: string) => unknown }).get
        if (typeof headerGetter === 'function') {
            for (const key of keys) {
                const match = normalizeValue(headerGetter.call(headers, key))
                if (match) {
                    return match
                }
            }
        }

        const entries =
            typeof (headers as { entries?: () => Iterable<[string, unknown]> }).entries === 'function'
                ? Array.from((headers as { entries: () => Iterable<[string, unknown]> }).entries())
                : Object.entries(headers)

        const normalized = Object.fromEntries(entries.map(([key, value]) => [String(key).toLowerCase(), value]))
        for (const key of keys) {
            const match = normalizeValue(normalized[key.toLowerCase()])
            if (match) {
                return match
            }
        }
        return null
    }

    /**
     * 设置请求/响应拦截器
     */
    private setupInterceptors(): void {
        // 请求拦截器
        this.instance.interceptors.request.use(
            config => {
                // 认证已失败，阻止后续请求发出
                if (this.authFailed) {
                    return Promise.reject(new axios.Cancel('Authentication failed, request aborted'))
                }

                // 记录请求发起时的认证会话
                const authScopedConfig = config as AuthScopedRequestConfig
                if (
                    authScopedConfig.__authGeneration !== undefined &&
                    authScopedConfig.__authGeneration !== this.authGeneration
                ) {
                    return Promise.reject(new axios.Cancel(i18n.t('common.connection_changed')))
                }
                authScopedConfig.__authGeneration = this.authGeneration

                // 设置 baseURL
                config.baseURL = this.apiBase
                if (config.url) {
                    // Normalize deprecated Gemini endpoint to the current path.
                    config.url = config.url.replace(/\/generative-language-api-key\b/g, '/gemini-api-key')
                }

                const path = config.url?.split(/[?#]/, 1)[0] ?? ''
                const preview =
                    config.method === 'post' &&
                    (path === '/routing/preview' || path === '/usage/recalculate-costs/preview')
                const trackedWrite = !preview && ['post', 'put', 'patch', 'delete'].includes(config.method ?? '')
                const createsOAuthSession = OAUTH_CREATION_PATHS.has(path)
                const readsBackMutation = typeof authScopedConfig.mutationReadback === 'function'
                const trackedGet = config.method === 'get' && (createsOAuthSession || readsBackMutation)
                if (trackedWrite || trackedGet) {
                    const bytes = crypto.getRandomValues(new Uint8Array(16))
                    bytes[6] = (bytes[6] & UUID_VERSION_RANDOM_BITS) | UUID_V4_VERSION_BITS
                    bytes[8] = (bytes[8] & UUID_VARIANT_RANDOM_BITS) | UUID_RFC_VARIANT_BITS
                    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
                    const id =
                        this.readHeader(config.headers, ['X-CPA-Mutation-ID']) ??
                        `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(
                            16,
                            20
                        )}-${hex.slice(20)}`
                    authScopedConfig.__mutationId = id
                    config.headers['X-CPA-Mutation-ID'] = id
                }

                if (this.sessionToken) {
                    config.headers.set(MANAGEMENT_SESSION_HEADER, this.sessionToken)
                    config.allowAbsoluteUrls = false
                    config.withCredentials = false
                    config.adapter = typeof config.adapter === 'function' ? config.adapter : 'fetch'
                    config.fetchOptions = { ...config.fetchOptions, redirect: 'error' }
                }

                return config
            },
            error => Promise.reject(this.handleError(error))
        )

        // 响应拦截器
        this.instance.interceptors.response.use(
            async response => {
                const responseGeneration = (response.config as AuthScopedRequestConfig).__authGeneration
                if (responseGeneration !== this.authGeneration) {
                    return response
                }

                const headers = response.headers as Record<string, string | undefined>
                const receipt = this.mutationReceipt(response.config as AuthScopedRequestConfig, headers)
                if (receipt) {
                    ;(response.config as AuthScopedRequestConfig).onMutationReceipt?.(receipt)
                }
                const readback = (response.config as AuthScopedRequestConfig).mutationReadback
                if (receipt && (readback || response.config.method === 'get')) {
                    try {
                        await this.reconcileResourceMutation(
                            receipt,
                            readback ?? (async () => undefined),
                            response.data,
                            response.status
                        )
                    } catch (error: unknown) {
                        const failure = error as ApiError
                        failure.status ??= response.status
                        failure.data = response.data
                        failure.details = response.data
                        throw failure
                    }
                }
                if (responseGeneration !== this.authGeneration) {
                    return response
                }
                const version = this.readHeader(headers, VERSION_HEADER_KEYS)
                const buildDate = this.readHeader(headers, BUILD_DATE_HEADER_KEYS)

                // 触发版本更新事件（后续通过 store 处理）
                if (version || buildDate) {
                    window.dispatchEvent(
                        new CustomEvent('server-version-update', {
                            detail: { version: version || null, buildDate: buildDate || null },
                        })
                    )
                }

                return response
            },
            async error => {
                const config = error?.config as AuthScopedRequestConfig | undefined
                if (
                    axios.isAxiosError(error) &&
                    error.response?.data instanceof Blob &&
                    usageBackupMissingMessage(config?.url)
                ) {
                    try {
                        error.response.data = JSON.parse(await error.response.data.text())
                    } catch {
                        // Preserve the HTTP error when the server returns a non-JSON body.
                    }
                }
                const failure = this.handleError(error)
                if (failure.mutation && (config?.mutationReadback || config?.method === 'get')) {
                    await this.reconcileResourceMutation(
                        failure.mutation,
                        config.mutationReadback ?? (async () => undefined),
                        failure.data,
                        failure.status,
                        failure
                    )
                }
                return Promise.reject(failure)
            }
        )
    }

    /**
     * 错误处理
     */
    private handleError(error: unknown): ApiError {
        if (axios.isAxiosError(error)) {
            const responseData: unknown = error.response?.data
            const responseRecord =
                responseData && typeof responseData === 'object' ? (responseData as Record<string, unknown>) : null
            const apiError = new Error(responseErrorMessage(responseRecord, error.message)) as ApiError
            const headers = error.response?.headers as Record<string, unknown> | undefined
            const timing = retryTiming(responseRecord, this.readHeader(headers, ['Retry-After']))
            apiError.name = 'ApiError'
            apiError.status = error.response?.status
            apiError.code = error.code
            apiError.backendCode = typeof responseRecord?.code === 'string' ? responseRecord.code : undefined
            apiError.retryAfterSeconds = timing.retryAfterSeconds
            apiError.rateLimitUntil = timing.rateLimitUntil
            apiError.details = responseData
            apiError.data = responseData
            apiError.mutation = this.mutationReceipt(error.config as AuthScopedRequestConfig | undefined, headers)
            apiError.requestId =
                apiError.mutation?.request_id ??
                this.readHeader(headers, ['X-Request-ID', 'X-CPA-Request-ID']) ??
                undefined

            // 只有当前认证会话的 401 可以使会话失效
            const requestGeneration = (error.config as AuthScopedRequestConfig | undefined)?.__authGeneration
            if (
                error.response?.status === HttpStatusCode.Unauthorized &&
                requestGeneration === this.authGeneration &&
                !this.authFailed
            ) {
                const missingBackupPassword = usageBackupMissingMessage(error.config?.url)
                if (
                    missingBackupPassword &&
                    (apiError.backendCode === 'usage_backup_password_required' ||
                        responseRecord?.error === missingBackupPassword)
                ) {
                    return apiError
                }
                this.invalidateSession()
                window.dispatchEvent(new Event('unauthorized'))
            }

            return apiError
        }

        const fallbackMessage = typeof error === 'string' ? error : 'Unknown error occurred'
        const fallback = new Error(error instanceof Error ? error.message : fallbackMessage) as ApiError
        fallback.name = 'ApiError'
        return fallback
    }
}

// 导出单例
export const apiClient = new ApiClient()

export async function reconcileMutationFailure(error: unknown): Promise<void> {
    const failure = error as ApiError
    if (failure?.mutation) {
        const receipt = await apiClient.reconcileMutation(failure.mutation)
        failure.mutation = receipt
        failure.requestId = receipt.request_id
        failure.message = `${failure.message} ${mutationReceiptError(receipt).message}`
    }
}

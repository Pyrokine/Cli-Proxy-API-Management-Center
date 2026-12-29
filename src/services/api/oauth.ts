/**
 * OAuth 与设备码登录相关 API
 */

import type { ManagementMutationReceipt } from '@/types/api'
import type { AuthFileItem } from '@/types/authFile'
import { apiClient, MUTATION_TARGET_REACHED } from './client'

export type OAuthProvider = string

export function isSessionProxyValid(value: string): boolean {
    const trimmed = value.trim()
    if (!trimmed || /^(?:direct|none)$/i.test(trimmed)) {
        return true
    }
    if (!/^(?:https?|socks5h?):\/\//.test(trimmed) || /\s/.test(trimmed)) {
        return false
    }
    try {
        const url = new URL(trimmed)
        const hasEndpoint = Boolean(url.hostname) && ['', '/'].includes(url.pathname)
        return hasEndpoint && !url.search && !url.hash
    } catch {
        return false
    }
}

export function isSiwcCallbackForState(value: string, state: string): boolean {
    try {
        const url = new URL(value)
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
            return false
        }
        const states = url.searchParams.getAll('state')
        if (url.hash || states.length !== 1 || states[0] !== state) {
            return false
        }
        return Boolean(url.searchParams.get('code') || url.searchParams.get('error'))
    } catch {
        return false
    }
}

interface OAuthStartResponse {
    status?: string
    url: string
    state?: string
    user_code?: string
    flow?: string
    expires_in?: number
    nonce?: string
}

export interface OAuthCredentialTarget {
    name: string
    authIndex: string
}

export type SiwcStatus = 'off' | 'valid' | 'invalid'

interface OAuthCallbackResponse {
    status: 'ok'
}

interface OAuthCancelResponse {
    status: 'ok'
    cancelled: boolean
}

export interface OAuthStatusResponse {
    status: 'ok' | 'wait' | 'error'
    phase?:
        | 'pending'
        | 'accepted'
        | 'exchanging'
        | 'authorized'
        | 'saving'
        | 'publishing_file'
        | 'publishing_auth'
        | 'success'
        | 'error'
        | 'expired'
    error?: string
    authorized?: boolean
    saved?: boolean
    adopted?: boolean
    credential?: OAuthCredentialReceipt
}

export interface OAuthCredentialReceipt {
    auth_id: string
    auth_index: string
    name: string
    generation: number
}

export function publishedCredential(result: OAuthStatusResponse): OAuthCredentialReceipt | undefined {
    const receipt = result.credential
    const authorized = result.status === 'ok' && result.phase === 'success' && result.authorized !== false
    if (!authorized || result.saved !== true || result.adopted !== true) {
        return undefined
    }
    if (!receipt || !Number.isSafeInteger(receipt.generation) || receipt.generation < 1) {
        return undefined
    }
    const identity: unknown[] = [receipt.auth_id, receipt.auth_index, receipt.name]
    return identity.every(value => typeof value === 'string' && value.trim()) ? receipt : undefined
}

export function findOAuthCredential(files: AuthFileItem[], receipt: OAuthCredentialReceipt): AuthFileItem | undefined {
    const matches = files.filter(file => {
        const sameFile = file.id === receipt.auth_id && file.name === receipt.name
        const sameVersion =
            file.auth_generation === receipt.generation && String(file.authIndex ?? '').trim() === receipt.auth_index
        const runtimeOnly =
            String(file.runtimeOnly ?? '')
                .trim()
                .toLowerCase() === 'true'
        return sameFile && sameVersion && !runtimeOnly
    })
    return matches.length === 1 ? matches[0] : undefined
}

interface OAuthRequestOptions {
    projectId?: string
    plugin?: boolean
    pluginId?: string
    nonce?: string
    signal?: AbortSignal
    proxyUrl?: string
    target?: OAuthCredentialTarget
}

interface IFlowCookieAuthResponse {
    status: 'ok' | 'error'
    error?: string
    saved_path?: string
    email?: string
    expired?: string
    type?: string
}

export const WEBUI_SUPPORTED: OAuthProvider[] = [
    'codex',
    'anthropic',
    'antigravity',
    'gemini-cli',
    'google-ultra',
    'xai',
    'devin',
]
const CALLBACK_PROVIDER_MAP: Partial<Record<OAuthProvider, string>> = {
    'gemini-cli': 'gemini',
}
const oauthProof = (nonce?: string) => (nonce ? { 'X-CPA-OAuth-Token': nonce } : undefined)

const readBackStartedSession =
    (nonce?: string, signal?: AbortSignal) => async (data: unknown, receipt: ManagementMutationReceipt) => {
        const isCurrent = () => !signal?.aborted && receipt.authGeneration === apiClient.getAuthGeneration()
        if (!receipt.metadata_present || !isCurrent()) {
            return undefined
        }
        const state = (data as Partial<OAuthStartResponse> | null)?.state
        if (typeof state !== 'string' || !state.trim()) {
            return undefined
        }
        const observed = await oauthApi.getAuthStatus(state.trim(), nonce, signal)
        if (!isCurrent()) {
            return undefined
        }
        const pending =
            observed.status === 'wait' &&
            [
                'pending',
                'accepted',
                'exchanging',
                'authorized',
                'saving',
                'publishing_file',
                'publishing_auth',
            ].includes(observed.phase ?? '')
        const succeeded = observed.status === 'ok' && observed.phase === 'success'
        return pending || succeeded ? MUTATION_TARGET_REACHED : undefined
    }

export const oauthApi = {
    startAuth: (provider: OAuthProvider, options?: OAuthRequestOptions) => {
        const plugin = options?.plugin || options?.pluginId !== undefined
        const params: Record<string, string | boolean> = {}
        if (plugin || WEBUI_SUPPORTED.includes(provider)) {
            params.is_webui = true
        }
        if (!plugin && provider === 'gemini-cli' && options?.projectId) {
            params.project_id = options.projectId
        }
        const request = {
            params: Object.keys(params).length ? params : undefined,
            headers: oauthProof(options?.nonce),
            signal: options?.signal,
            mutationReadback: readBackStartedSession(options?.nonce, options?.signal),
        }
        if (options?.pluginId !== undefined) {
            return apiClient.post<OAuthStartResponse>(
                '/oauth/start',
                {
                    plugin_id: options.pluginId,
                    provider,
                    nonce: options.nonce,
                },
                request
            )
        }
        if (options && (options.target || options.proxyUrl !== undefined)) {
            return apiClient.post<OAuthStartResponse>(
                '/oauth/start',
                {
                    provider: provider === 'anthropic' ? 'claude' : provider,
                    nonce: options.nonce,
                    ...(options.target ? { name: options.target.name, auth_index: options.target.authIndex } : {}),
                    ...(options.proxyUrl !== undefined && { proxy_url: options.proxyUrl }),
                },
                request
            )
        }
        return apiClient.get<OAuthStartResponse>(`/${encodeURIComponent(provider)}-auth-url`, request)
    },

    startSiwcBinding: (name: string, nonce: string, signal?: AbortSignal) =>
        apiClient.post<OAuthStartResponse>(
            '/oauth/siwc/bind',
            { name, nonce },
            {
                headers: oauthProof(nonce),
                signal,
                mutationReadback: readBackStartedSession(nonce, signal),
            }
        ),

    getSiwcStatus: (target: OAuthCredentialTarget, signal?: AbortSignal) =>
        apiClient.get<{ status: SiwcStatus; bindable: unknown }>('/oauth/siwc/status', {
            params: { auth_index: target.authIndex },
            signal,
        }),

    submitSiwcCallback: (redirectUrl: string, nonce: string, state: string, signal?: AbortSignal) =>
        apiClient.post<OAuthCallbackResponse>(
            '/oauth/siwc/callback',
            {
                state,
                provider: 'siwc',
                redirect_url: redirectUrl,
            },
            {
                headers: oauthProof(nonce),
                signal,
                mutationReadback: () => oauthApi.getAuthStatus(state, nonce, signal),
            }
        ),

    getAuthStatus: (state: string, nonce?: string, signal?: AbortSignal) =>
        apiClient.get<OAuthStatusResponse>(`/get-auth-status`, {
            params: { state },
            headers: oauthProof(nonce),
            signal,
        }),

    cancelSession: (state: string, nonce?: string, signal?: AbortSignal) =>
        apiClient.delete<OAuthCancelResponse>('/oauth-session', {
            params: { state },
            headers: oauthProof(nonce),
            signal,
            mutationReadback: async () => {
                if (!signal?.aborted) {
                    await oauthApi.getAuthStatus(state, nonce, signal)
                }
            },
        }),

    submitCallback: (
        provider: OAuthProvider,
        redirectUrl: string,
        nonce: string,
        signal?: AbortSignal,
        plugin = false
    ) => {
        const callbackProvider = plugin ? provider : (CALLBACK_PROVIDER_MAP[provider] ?? provider)
        return apiClient.post<OAuthCallbackResponse>(
            '/oauth-callback',
            {
                provider: callbackProvider,
                redirect_url: redirectUrl,
            },
            { headers: oauthProof(nonce), signal, mutationReadback: () => apiClient.get('/auth-files') }
        )
    },

    /** iFlow cookie 认证 */
    iflowCookieAuth: (cookie: string) =>
        apiClient.post<IFlowCookieAuthResponse>(
            '/iflow-auth-url',
            { cookie },
            {
                mutationReadback: () => apiClient.get('/auth-files'),
            }
        ),
}

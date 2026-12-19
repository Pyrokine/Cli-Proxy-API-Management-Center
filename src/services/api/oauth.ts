/**
 * OAuth 与设备码登录相关 API
 */

import type { ManagementMutationReceipt } from '@/types/api'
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
        return Boolean(url.hostname) && ['', '/'].includes(url.pathname) && !url.search && !url.hash
    } catch {
        return false
    }
}

export function isSiwcCallbackForState(value: string, state: string): boolean {
    try {
        const url = new URL(value)
        return (
            (url.protocol === 'http:' || url.protocol === 'https:') &&
            !url.username &&
            !url.password &&
            !url.hash &&
            url.searchParams.getAll('state').length === 1 &&
            url.searchParams.get('state') === state &&
            Boolean(url.searchParams.get('code') || url.searchParams.get('error'))
        )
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
        | 'saving'
        | 'publishing_file'
        | 'publishing_auth'
        | 'success'
        | 'error'
        | 'expired'
    error?: string
    saved?: boolean
    adopted?: boolean
    credential?: { auth_id: string; auth_index: string; name: string; generation: number }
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
        if (!receipt.metadata_present || signal?.aborted || receipt.authGeneration !== apiClient.getAuthGeneration()) {
            return
        }
        const state = (data as Partial<OAuthStartResponse> | null)?.state
        if (typeof state !== 'string' || !state.trim()) {
            return
        }
        const observed = await oauthApi.getAuthStatus(state.trim(), nonce, signal)
        if (signal?.aborted || receipt.authGeneration !== apiClient.getAuthGeneration()) {
            return
        }
        if (
            (observed.status === 'wait' &&
                ['pending', 'accepted', 'exchanging', 'saving', 'publishing_file', 'publishing_auth'].includes(
                    observed.phase ?? ''
                )) ||
            (observed.status === 'ok' && observed.phase === 'success')
        ) {
            return MUTATION_TARGET_REACHED
        }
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

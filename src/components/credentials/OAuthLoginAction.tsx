import { Button } from '@/components/ui/Button'
import { IconCheck, IconCopy, IconExternalLink, IconX } from '@/components/ui/icons'
import { Input } from '@/components/ui/Input'
import { ToggleSwitch } from '@/components/ui/ToggleSwitch'
import { authFilesApi } from '@/services/api/authFiles'
import { apiClient } from '@/services/api/client'
import {
    isSessionProxyValid,
    isSiwcCallbackForState,
    oauthApi,
    type OAuthCredentialReceipt,
    type OAuthCredentialTarget,
    type OAuthProvider,
    publishedCredential,
    type SiwcStatus,
    WEBUI_SUPPORTED as CALLBACK_SUPPORTED,
} from '@/services/api/oauth'
import { useAuthStore } from '@/stores/useAuthStore'
import { useConfigStore } from '@/stores/useConfigStore'
import { useNotificationStore } from '@/stores/useNotificationStore'
import { copyToClipboard } from '@/utils/clipboard'
import { safeExternalUrl } from '@/utils/validation'
import { type ChangeEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { validateDevinCallback } from './devinOAuth'
import { createOAuthAttempts, type OAuthAttempt, shouldFinalizeOAuthAttempt } from './oauthAttempts'
import styles from './OAuthLoginAction.module.scss'

const POLL_INTERVAL = 3000
const XAI_CALLBACK_URL = 'http://127.0.0.1:56121/callback'

function generateNonce(): string {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

function isAbsoluteUrl(value: string): boolean {
    try {
        const url = new URL(value)
        return url.protocol === 'http:' || url.protocol === 'https:'
    } catch {
        return false
    }
}

function readQueryLikeCallbackInput(value: string): URLSearchParams | null {
    const trimmed = value.trim()
    const queryStart = trimmed.indexOf('?')
    const delimiter = queryStart >= 0 ? queryStart : trimmed.indexOf('#')
    const params = new URLSearchParams(trimmed.slice(delimiter + 1))
    return params.has('code') || params.has('state') || params.has('error') ? params : null
}

function extractDisplayedXaiCode(value: string): string {
    const trimmed = value.trim()
    const codeMatch = trimmed.match(/\bcode\s*[:=]\s*(?<code>[^\s&]+)/i)
    return (codeMatch?.groups?.code ?? trimmed).trim()
}

function buildXaiCallbackUrl(input: string, state?: string): string | null {
    const trimmed = input.trim()
    if (!trimmed) {
        return null
    }
    if (isAbsoluteUrl(trimmed)) {
        return trimmed
    }

    const params = readQueryLikeCallbackInput(trimmed)
    if (params) {
        const code = params.get('code')?.trim()
        const error = params.get('error')?.trim()
        const errorDescription = params.get('error_description')?.trim()
        const callbackState = params.get('state')?.trim() || state?.trim()
        if (!callbackState) {
            return null
        }

        const callbackUrl = new URL(XAI_CALLBACK_URL)
        callbackUrl.searchParams.set('state', callbackState)
        if (code) {
            callbackUrl.searchParams.set('code', code)
        }
        if (error) {
            callbackUrl.searchParams.set('error', error)
        }
        if (errorDescription) {
            callbackUrl.searchParams.set('error_description', errorDescription)
        }
        return callbackUrl.toString()
    }

    const code = extractDisplayedXaiCode(trimmed)
    const callbackState = state?.trim()
    if (!code || !callbackState) {
        return null
    }

    const callbackUrl = new URL(XAI_CALLBACK_URL)
    callbackUrl.searchParams.set('code', code)
    callbackUrl.searchParams.set('state', callbackState)
    return callbackUrl.toString()
}

function resolveCallbackUrl(provider: OAuthProvider, input: string, state?: string): string | null {
    if (provider !== 'xai') {
        return input.trim()
    }
    return buildXaiCallbackUrl(input, state)
}

type OAuthSessionDetails = {
    credential?: OAuthCredentialReceipt
    target?: OAuthCredentialTarget
    siwc?: boolean
    proxyMode?: 'explicit' | 'inherit'
    expiresAt?: number
}

async function verifyCredentialTarget(target: OAuthCredentialTarget, signal: AbortSignal, uniqueName = false) {
    const { files } = await authFilesApi.list(signal)
    const matches = files.filter(
        file =>
            file.name === target.name &&
            String(file.runtimeOnly ?? '')
                .trim()
                .toLowerCase() !== 'true'
    )
    return (
        (!uniqueName || matches.length === 1) &&
        matches.filter(file => String(file.authIndex ?? '').trim() === target.authIndex).length === 1
    )
}

interface OAuthLoginActionProps {
    provider: OAuthProvider
    plugin?: { id: string; authGeneration: number; exact: boolean }
    allowSessionProxy?: boolean
    target?: OAuthCredentialTarget
    siwc?: boolean
    disableControls: boolean
    onSuccess: () => void
    onLocate?: (receipt: OAuthCredentialReceipt) => 'located' | 'hidden' | 'changed'
    onFailure?: () => void
    onCancel: () => void
}

const oauthPhaseMessages: Record<string, string> = {
    accepted: 'credentials.oauth_callback_accepted',
    exchanging: 'credentials.oauth_token_exchange',
    authorized: 'login_tools.authorized',
    saving: 'credentials.oauth_publishing_file',
    publishing_file: 'credentials.oauth_publishing_file',
    publishing_auth: 'credentials.oauth_publishing_auth',
}

export function OAuthLoginAction({
    provider,
    plugin,
    allowSessionProxy = false,
    target,
    siwc,
    disableControls,
    onSuccess,
    onLocate,
    onFailure,
    onCancel,
}: OAuthLoginActionProps) {
    const { i18n, t } = useTranslation()
    const showNotification = useNotificationStore(state => state.showNotification)
    const [url, setUrl] = useState('')
    const [userCode, setUserCode] = useState('')
    const [status, setStatus] = useState<'idle' | 'starting' | 'waiting' | 'saved' | 'success' | 'error'>('idle')
    const [error, setError] = useState('')
    const [projectId, setProjectId] = useState('')
    const [callbackUrl, setCallbackUrl] = useState('')
    const [loginProxy, setLoginProxy] = useState('')
    const [inheritProxy, setInheritProxy] = useState(false)
    const [sessionDetails, setSessionDetails] = useState<OAuthSessionDetails>()
    const scopedSession = useRef<{
        generation: number
        state: string
        nonce: string
    } | null>(null)
    const mountedRef = useRef(false)
    const [callbackSubmitting, setCallbackSubmitting] = useState(false)
    const [callbackAccepted, setCallbackAccepted] = useState(false)
    const [phase, setPhase] = useState('pending')
    const [oauthState, setOauthState] = useState('')
    const [cancelSubmitting, setCancelSubmitting] = useState(false)
    const nonceRef = useRef('')
    const attemptsRef = useRef(
        createOAuthAttempts({
            setTimeout: (callback, delay) => window.setTimeout(callback, delay),
            clearTimeout: timer => window.clearTimeout(timer),
            getGeneration: () => apiClient.getAuthGeneration(),
        })
    )

    const needsProjectId = !plugin && provider === 'gemini-cli'
    const deviceFlow = !plugin && ['copilot', 'kimi', 'kimi-ai'].includes(provider)
    const supportsCallback = siwc || plugin || CALLBACK_SUPPORTED.includes(provider)
    const devinSessionNotice =
        !plugin && provider === 'devin' ? (
            <div className={styles.callbackHint}>{t('auth_login.devin_session_hint')}</div>
        ) : null

    const handleCopy = useCallback(
        async (value: string) => {
            const generation = apiClient.getAuthGeneration()
            const copied = await copyToClipboard(value)
            if (generation === apiClient.getAuthGeneration()) {
                showNotification(t(copied ? 'common.copied' : 'auth_login.copy_failed'), copied ? 'success' : 'error')
            }
        },
        [showNotification, t]
    )

    const authIndex = target?.authIndex
    const targetName = target?.name
    const authGeneration = useAuthStore(() => apiClient.getAuthGeneration())
    const bindingKey = JSON.stringify([authGeneration, authIndex, targetName])
    const [binding, setBinding] = useState<{ key: string; status?: SiwcStatus; bindable?: boolean; failed?: boolean }>()
    const bindingStatus = binding?.key === bindingKey ? binding : undefined

    useEffect(() => {
        const currentGeneration = authGeneration === apiClient.getAuthGeneration()
        if (!siwc || !currentGeneration) {
            return undefined
        }
        if (!authIndex || !targetName) {
            return undefined
        }
        const controller = new AbortController()
        const isCurrent = () => !controller.signal.aborted && authGeneration === apiClient.getAuthGeneration()
        oauthApi.getSiwcStatus({ name: targetName, authIndex }, controller.signal).then(
            result => {
                if (isCurrent()) {
                    const status = result?.status
                    setBinding(
                        status === 'off' || status === 'valid' || status === 'invalid'
                            ? { key: bindingKey, status, bindable: result.bindable === true }
                            : { key: bindingKey, failed: true }
                    )
                }
            },
            () => {
                if (isCurrent()) {
                    setBinding({ key: bindingKey, failed: true })
                }
            }
        )
        return () => controller.abort()
    }, [authGeneration, authIndex, bindingKey, siwc, targetName])

    useLayoutEffect(() => {
        mountedRef.current = true
        const attempts = attemptsRef.current
        let observedGeneration = apiClient.getAuthGeneration()
        const unsubscribe = useAuthStore.subscribe((current, previous) => {
            const nextGeneration = apiClient.getAuthGeneration()
            if (
                nextGeneration === observedGeneration &&
                current.apiBase === previous.apiBase &&
                current.isAuthenticated === previous.isAuthenticated
            ) {
                return
            }
            observedGeneration = nextGeneration
            attempts.invalidateAll()
            nonceRef.current = ''
            setUrl('')
            setUserCode('')
            setStatus('idle')
            setError('')
            setProjectId('')
            setLoginProxy('')
            setInheritProxy(false)
            setSessionDetails(undefined)
            scopedSession.current = null
            setCallbackUrl('')
            setCallbackSubmitting(false)
            setCallbackAccepted(false)
            setOauthState('')
            setCancelSubmitting(false)
        })
        return () => {
            mountedRef.current = false
            unsubscribe()
            attempts.invalidateAll()
            const owned = scopedSession.current
            scopedSession.current = null
            if (owned && owned.generation === apiClient.getAuthGeneration()) {
                oauthApi.cancelSession(owned.state, owned.nonce).catch(() => {
                    if (owned.generation === apiClient.getAuthGeneration()) {
                        showNotification(i18n.t('credentials.oauth_cancel_failed'), 'error')
                    }
                })
            }
        }
    }, [i18n, showNotification])

    const startPolling = useCallback(
        (stateValue: string, nonce: string, attempt: OAuthAttempt, session?: OAuthSessionDetails) => {
            attempt.poll(
                async () => {
                    const observed = await oauthApi.getAuthStatus(stateValue, nonce, attempt.signal)
                    if (observed.status === 'ok' && session?.target && attempt.isCurrent()) {
                        if (observed.phase !== 'success') {
                            throw new Error(t('credentials.oauth_error'))
                        }
                        if (!session.siwc) {
                            const receipt = observed.credential
                            const published = observed.saved === true && observed.adopted === true
                            if (!published || !receipt?.auth_id) {
                                throw new Error(t('credentials.oauth_error'))
                            }
                            const matchesTarget =
                                receipt.name === session.target.name && receipt.auth_index === session.target.authIndex
                            const validGeneration = Number.isSafeInteger(receipt.generation) && receipt.generation > 0
                            if (!matchesTarget || !validGeneration) {
                                throw new Error(t('credentials.oauth_error'))
                            }
                        }
                        if (!(await verifyCredentialTarget(session.target, attempt.signal, session.siwc))) {
                            throw new Error(t('auth_login.credential_target_changed'))
                        }
                        if (session.siwc && attempt.isCurrent()) {
                            const binding = await oauthApi.getSiwcStatus(session.target, attempt.signal)
                            if (binding.status !== 'valid') {
                                throw new Error(t('auth_login.siwc_status_unconfirmed'))
                            }
                        }
                    }
                    return observed
                },
                result => {
                    setPhase(result.phase ?? 'pending')
                    if (result.status === 'ok') {
                        const newLogin = !session?.target
                        if (newLogin && result.saved === true && result.adopted !== true) {
                            scopedSession.current = null
                            setStatus('saved')
                            return false
                        }
                        const hasReceipt =
                            result.credential ||
                            [result.authorized, result.saved, result.adopted].some(value => value !== undefined)
                        if (newLogin && hasReceipt) {
                            const credential = publishedCredential(result)
                            if (!credential) {
                                setStatus('error')
                                setError(t('login_tools.unconfirmed'))
                                return false
                            }
                            setSessionDetails({ ...session, credential })
                        }
                        scopedSession.current = null
                        attempt.invalidate()
                        nonceRef.current = ''
                        setOauthState('')
                        setUserCode('')
                        setStatus('success')
                        onSuccess()
                        return false
                    }
                    if (result.status === 'error') {
                        if (session?.target) {
                            onFailure?.()
                        }
                        if (result.authorized || shouldFinalizeOAuthAttempt(result)) {
                            scopedSession.current = null
                            attempt.invalidate()
                            nonceRef.current = ''
                            setOauthState('')
                        }
                        setStatus('error')
                        const reason =
                            session?.proxyMode === 'explicit'
                                ? t('credentials.oauth_error')
                                : result.error || t('credentials.oauth_error')
                        if (result.saved === true) {
                            setError(t('login_tools.sync_failed'))
                        } else {
                            setError(
                                result.authorized && !session?.target ? t('login_tools.unsaved', { reason }) : reason
                            )
                        }
                        return false
                    }
                    return true
                },
                pollError => {
                    setStatus('error')
                    setError(
                        session?.proxyMode !== 'explicit' && pollError instanceof Error
                            ? pollError.message
                            : t('credentials.oauth_error')
                    )
                },
                POLL_INTERVAL
            )
        },
        [onFailure, onSuccess, t]
    )

    const startAuth = useCallback(
        async (options?: { target?: OAuthCredentialTarget; siwc?: boolean; proxyUrl?: string }) => {
            if (plugin) {
                const stale = plugin.authGeneration !== apiClient.getAuthGeneration()
                if (disableControls || !mountedRef.current || stale) {
                    return
                }
            }
            const proxyUrl = options?.proxyUrl
            if (proxyUrl && !isSessionProxyValid(proxyUrl)) {
                setError(t('auth_login.session_proxy_invalid'))
                return
            }
            const startGeneration = apiClient.getAuthGeneration()
            const attempt = attemptsRef.current.begin(provider)
            const nonce = generateNonce()
            nonceRef.current = nonce
            setCallbackAccepted(false)
            setPhase('pending')
            setCancelSubmitting(false)
            setOauthState('')
            setUserCode('')
            setStatus('starting')
            setError('')
            const failStart = (message?: string) => {
                if (!attempt.isCurrent()) {
                    return
                }
                attempt.invalidate()
                nonceRef.current = ''
                setStatus('error')
                setError(!proxyUrl && message !== undefined ? message : t('credentials.oauth_error'))
            }
            try {
                const googleUltraLogin = !plugin && provider === 'google-ultra'
                if (googleUltraLogin) {
                    const { googleUltra } = await useConfigStore.getState().fetchConfig(undefined, true)
                    if (!attempt.isCurrent()) {
                        return
                    }
                    if (!googleUltra?.configured) {
                        failStart(t('auth_login.google_ultra_config_required'))
                        return
                    }
                }
                if (options?.target && !(await verifyCredentialTarget(options.target, attempt.signal, options.siwc))) {
                    failStart(t('auth_login.credential_target_changed'))
                    return
                }
                if (!attempt.isCurrent()) {
                    return
                }
                if (options?.siwc && options.target) {
                    const status = await oauthApi.getSiwcStatus(options.target, attempt.signal)
                    if (!attempt.isCurrent()) {
                        return
                    }
                    if (status.bindable !== true) {
                        failStart(t('auth_login.siwc_not_bindable'))
                        return
                    }
                }
                const requestOptions: NonNullable<Parameters<typeof oauthApi.startAuth>[1]> = {
                    nonce,
                    signal: attempt.signal,
                }
                if (plugin?.exact) {
                    requestOptions.pluginId = plugin.id
                } else if (plugin) {
                    requestOptions.plugin = true
                }
                if (needsProjectId && projectId) {
                    requestOptions.projectId = projectId
                }
                if (options?.target) {
                    requestOptions.target = options.target
                }
                let proxyMode: OAuthSessionDetails['proxyMode']
                if (proxyUrl !== undefined) {
                    requestOptions.proxyUrl = proxyUrl
                    proxyMode = proxyUrl ? 'explicit' : 'inherit'
                    setLoginProxy('')
                    setInheritProxy(false)
                }
                const response =
                    options?.siwc && options.target
                        ? await oauthApi.startSiwcBinding(options.target.name, nonce, attempt.signal)
                        : await oauthApi.startAuth(provider, requestOptions)
                if (!attempt.isCurrent()) {
                    const state = typeof response?.state === 'string' ? response.state.trim() : ''
                    if (state && startGeneration === apiClient.getAuthGeneration()) {
                        await oauthApi.cancelSession(state, nonce).catch(() => {
                            if (startGeneration === apiClient.getAuthGeneration()) {
                                showNotification(t('credentials.oauth_cancel_failed'), 'error')
                            }
                        })
                    }
                    return
                }
                const authUrl = typeof response?.url === 'string' ? safeExternalUrl(response.url) : null
                const copilot = !plugin && provider === 'copilot'
                const deviceUrl = copilot && authUrl ? new URL(authUrl) : null
                const invalidDeviceUrl =
                    deviceUrl &&
                    (deviceUrl.origin !== 'https://github.com' ||
                        deviceUrl.pathname !== '/login/device' ||
                        Boolean(deviceUrl.username || deviceUrl.password))
                const insecureBinding = options?.siwc && !authUrl?.startsWith('https://')
                if (!authUrl || invalidDeviceUrl || insecureBinding) {
                    attempt.invalidate()
                    nonceRef.current = ''
                    setError(t('credentials.oauth_invalid_url'))
                    setStatus('error')
                    return
                }
                if (typeof response.state !== 'string' || !response.state.trim()) {
                    attempt.invalidate()
                    nonceRef.current = ''
                    setError(t('auth_login.missing_state'))
                    setStatus('error')
                    return
                }

                const stateValue = response.state.trim()
                const userCode = typeof response.user_code === 'string' ? response.user_code.trim() : ''
                const invalidDevice = copilot && (response.status !== 'ok' || response.flow !== 'device' || !userCode)
                const invalidBinding =
                    options?.siwc &&
                    (response.status !== 'ok' || response.flow !== 'siwc_bind' || response.nonce !== nonce)
                if (invalidDevice || invalidBinding) {
                    failStart()
                    return
                }
                const lifetime = response.expires_in
                const maxLifetimeSeconds = 86_400
                const validLifetime = typeof lifetime === 'number' && Number.isSafeInteger(lifetime)
                const expiresAt =
                    validLifetime && lifetime > 0 && lifetime <= maxLifetimeSeconds
                        ? Date.now() + lifetime * 1000
                        : undefined
                const scoped = options?.target || proxyMode !== undefined
                const session: OAuthSessionDetails | undefined =
                    scoped || copilot || googleUltraLogin
                        ? { target: options?.target, siwc: options?.siwc, proxyMode, expiresAt }
                        : undefined
                if (session) {
                    setSessionDetails(session)
                }
                if (plugin || session) {
                    scopedSession.current = { generation: apiClient.getAuthGeneration(), state: stateValue, nonce }
                }
                setUrl(response.url)
                setUserCode(userCode)
                setOauthState(stateValue)
                setStatus('waiting')
                window.open(authUrl, '_blank', 'noopener,noreferrer')
                if (session) {
                    startPolling(stateValue, nonce, attempt, session)
                } else {
                    startPolling(stateValue, nonce, attempt)
                }
            } catch (err) {
                failStart(err instanceof Error ? err.message : undefined)
            }
        },
        [disableControls, provider, plugin, projectId, needsProjectId, showNotification, startPolling, t]
    )

    const submitCallback = useCallback(
        async (session?: OAuthSessionDetails) => {
            const attempt = attemptsRef.current.get(provider)
            if (!attempt?.isCurrent()) {
                return
            }
            const xai = !plugin && provider === 'xai'
            if (!callbackUrl.trim()) {
                setError(t(xai ? 'auth_login.xai_callback_required' : 'auth_login.oauth_callback_required'))
                return
            }
            if (!plugin && provider === 'devin') {
                const callbackError = validateDevinCallback(callbackUrl, oauthState)
                if (callbackError) {
                    setError(t(`auth_login.devin_callback_${callbackError}`))
                    return
                }
            }
            const redirectUrl = plugin ? callbackUrl.trim() : resolveCallbackUrl(provider, callbackUrl, oauthState)
            if (!redirectUrl) {
                setError(t(xai ? 'auth_login.xai_callback_state_missing' : 'auth_login.missing_state'))
                return
            }
            if (session?.target && !session.siwc && !isSiwcCallbackForState(redirectUrl, oauthState)) {
                setError(t('auth_login.oauth_callback_invalid'))
                return
            }
            setCallbackSubmitting(true)
            setError('')
            try {
                if (session?.siwc) {
                    if (!isSiwcCallbackForState(redirectUrl, oauthState)) {
                        setError(t('auth_login.siwc_callback_invalid'))
                        return
                    }
                    await oauthApi.submitSiwcCallback(redirectUrl, nonceRef.current, oauthState, attempt.signal)
                } else {
                    await oauthApi.submitCallback(
                        provider,
                        redirectUrl,
                        nonceRef.current,
                        attempt.signal,
                        Boolean(plugin)
                    )
                }
                if (attempt.isCurrent()) {
                    setCallbackAccepted(true)
                    if (oauthState && nonceRef.current && !attempt.isPolling()) {
                        setStatus('waiting')
                        setError('')
                        if (session) {
                            startPolling(oauthState, nonceRef.current, attempt, session)
                        } else {
                            startPolling(oauthState, nonceRef.current, attempt)
                        }
                    }
                }
            } catch (err) {
                if (attempt.isCurrent()) {
                    setError(
                        session?.proxyMode !== 'explicit' && err instanceof Error
                            ? err.message
                            : t('credentials.oauth_error')
                    )
                }
            } finally {
                if (attempt.isCurrent()) {
                    setCallbackSubmitting(false)
                }
            }
        },
        [provider, plugin, callbackUrl, oauthState, startPolling, t]
    )

    const resumePolling = useCallback(
        (session?: OAuthSessionDetails) => {
            const currentAttempt = attemptsRef.current.get(provider)
            if (!oauthState || !nonceRef.current || !currentAttempt?.isCurrent()) {
                currentAttempt?.invalidate()
                nonceRef.current = ''
                setOauthState('')
                setStatus('idle')
                return
            }
            const attempt = attemptsRef.current.begin(provider)
            setCallbackSubmitting(false)
            setStatus('waiting')
            setError('')
            if (session) {
                startPolling(oauthState, nonceRef.current, attempt, session)
            } else {
                startPolling(oauthState, nonceRef.current, attempt)
            }
        },
        [oauthState, provider, startPolling]
    )

    const handleCancel = useCallback(
        async (session?: OAuthSessionDetails) => {
            const stateValue = oauthState
            const nonce = nonceRef.current
            const loginAttempt = attemptsRef.current.get(provider)
            const ownsLoginFlow = loginAttempt?.isCurrent() ?? false
            loginAttempt?.invalidate()
            setCallbackSubmitting(false)

            if (!stateValue || !nonce || !ownsLoginFlow) {
                nonceRef.current = ''
                setOauthState('')
                setUserCode('')
                onCancel()
                return
            }

            const cancelAttempt = attemptsRef.current.begin(provider)
            setCancelSubmitting(true)
            setError('')
            try {
                const result = await oauthApi.cancelSession(stateValue, nonce, cancelAttempt.signal)
                if (!cancelAttempt.isCurrent()) {
                    return
                }
                if (result.cancelled) {
                    scopedSession.current = null
                    setCancelSubmitting(false)
                    cancelAttempt.invalidate()
                    nonceRef.current = ''
                    setOauthState('')
                    setUserCode('')
                    onCancel()
                    return
                }
            } catch (err) {
                if (!cancelAttempt.isCurrent()) {
                    return
                }
                setError(
                    session?.proxyMode !== 'explicit' && err instanceof Error
                        ? err.message
                        : t('credentials.oauth_cancel_failed')
                )
            }
            if (!cancelAttempt.isCurrent()) {
                return
            }
            setCancelSubmitting(false)
            setStatus('waiting')
            if (session) {
                startPolling(stateValue, nonce, cancelAttempt, session)
            } else {
                startPolling(stateValue, nonce, cancelAttempt)
            }
        },
        [oauthState, onCancel, provider, startPolling, t]
    )

    const hasSession = Boolean(url && oauthState && nonceRef.current)
    const canContinueAfterError =
        status === 'error' && hasSession && Boolean(attemptsRef.current.get(provider)?.isCurrent())

    if (status === 'saved' || (status === 'waiting' && phase === 'success')) {
        return (
            <div className={styles.flow}>
                <div className={styles.waitingArea}>
                    <span role="status">{t('login_tools.saved')}</span>
                    <div className={styles.flowButtons}>
                        <Button
                            variant="secondary"
                            size="sm"
                            loading={status === 'waiting'}
                            onClick={() => resumePolling(sessionDetails)}
                        >
                            {t('common.refresh')}
                        </Button>
                        <Button variant="secondary" size="sm" onClick={onCancel}>
                            {t('common.close')}
                        </Button>
                    </div>
                </div>
            </div>
        )
    }

    if (status === 'success') {
        const receipt = sessionDetails?.credential
        return (
            <div className={styles.flow}>
                <div className={styles.successArea}>
                    <div className={styles.successMessage} role="status">
                        <IconCheck size={16} />
                        <span>{t(receipt ? 'login_tools.adopted' : 'credentials.oauth_success')}</span>
                    </div>
                    <div className={styles.flowButtons}>
                        {receipt && onLocate && (
                            <Button
                                variant="primary"
                                size="sm"
                                disabled={disableControls}
                                onClick={() => {
                                    const result = onLocate(receipt)
                                    if (result !== 'located') {
                                        showNotification(t(`login_tools.${result}`), 'warning')
                                    }
                                }}
                            >
                                {t('login_tools.locate')}
                            </Button>
                        )}
                        {!target && (
                            <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => {
                                    attemptsRef.current.invalidateAll()
                                    nonceRef.current = ''
                                    setStatus('idle')
                                    setUrl('')
                                    setUserCode('')
                                    setSessionDetails(undefined)
                                    setError('')
                                    setCallbackUrl('')
                                    setCallbackAccepted(false)
                                    setCancelSubmitting(false)
                                    setOauthState('')
                                }}
                            >
                                {t('auth_login.login_another_account', { defaultValue: '登录另一个账号' })}
                            </Button>
                        )}
                        <Button variant="secondary" size="sm" onClick={onCancel}>
                            {target || receipt
                                ? t('common.close')
                                : t('auth_login.view_auth_files', { defaultValue: '查看认证文件' })}
                        </Button>
                    </div>
                </div>
            </div>
        )
    }

    if (status === 'error' && !canContinueAfterError) {
        return (
            <div className={styles.flow}>
                <div className={styles.errorArea}>
                    <IconX size={16} />
                    <span>{error || t('credentials.oauth_error')}</span>
                    <div className={styles.flowButtons}>
                        <Button variant="secondary" size="sm" onClick={() => resumePolling(sessionDetails)}>
                            {t('common.refresh')}
                        </Button>
                        <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => void handleCancel(sessionDetails)}
                            loading={cancelSubmitting}
                        >
                            {t('common.cancel')}
                        </Button>
                    </div>
                </div>
            </div>
        )
    }

    if (status === 'waiting' || canContinueAfterError) {
        const waitingLabel = callbackAccepted ? 'credentials.oauth_callback_processing' : 'credentials.oauth_waiting'
        let callbackPlaceholder = 'auth_login.oauth_callback_placeholder'
        let callbackHint = 'auth_login.oauth_callback_hint'
        if (!plugin && provider === 'xai') {
            callbackPlaceholder = 'auth_login.xai_callback_placeholder'
            callbackHint = 'auth_login.xai_callback_hint'
        } else if (!plugin && provider === 'devin') {
            callbackPlaceholder = 'auth_login.devin_callback_placeholder'
            callbackHint = 'auth_login.devin_callback_hint'
        }
        return (
            <div className={styles.flow}>
                <div className={styles.waitingArea}>
                    {devinSessionNotice}
                    {sessionDetails?.proxyMode && (
                        <div className={styles.callbackHint}>
                            {t(
                                sessionDetails.proxyMode === 'explicit'
                                    ? 'auth_login.session_proxy_active'
                                    : 'auth_login.session_proxy_inherit'
                            )}
                        </div>
                    )}
                    {sessionDetails?.expiresAt && (
                        <div className={styles.callbackHint}>
                            {t('auth_login.flow_expires_at', {
                                time: new Intl.DateTimeFormat(i18n.language, {
                                    dateStyle: 'short',
                                    timeStyle: 'short',
                                }).format(sessionDetails.expiresAt),
                            })}
                        </div>
                    )}
                    {canContinueAfterError ? (
                        <div className={styles.errorArea}>
                            <IconX size={16} />
                            <span>{error || t('credentials.oauth_error')}</span>
                            <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => resumePolling(sessionDetails)}
                                disabled={cancelSubmitting}
                            >
                                {t('common.refresh')}
                            </Button>
                        </div>
                    ) : (
                        <div className={styles.statusLine}>
                            <span className="loading-spinner" aria-hidden="true" />
                            <span>{t(oauthPhaseMessages[phase] ?? waitingLabel)}</span>
                        </div>
                    )}

                    {url && (
                        <div className={styles.urlArea}>
                            <code className={styles.url}>{url}</code>
                            <div className={styles.urlActions}>
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => handleCopy(url)}
                                    title={t('credentials.oauth_copy_url')}
                                >
                                    <IconCopy size={14} />
                                </Button>
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => {
                                        const authUrl = safeExternalUrl(url)
                                        if (authUrl) {
                                            window.open(authUrl, '_blank', 'noopener,noreferrer')
                                        }
                                    }}
                                    title={t('credentials.oauth_open_url')}
                                >
                                    <IconExternalLink size={14} />
                                </Button>
                            </div>
                        </div>
                    )}
                    {userCode && (
                        <div className={styles.urlArea}>
                            <span>{t('auth_login.device_code_label')}</span>
                            <code className={styles.url}>{userCode}</code>
                            <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => handleCopy(userCode)}
                                title={t('auth_login.device_code_copy')}
                            >
                                <IconCopy size={14} />
                            </Button>
                        </div>
                    )}

                    {supportsCallback && !callbackAccepted && (
                        <div className={styles.callbackArea}>
                            <div className={styles.callbackInputRow}>
                                <Input
                                    label={t(
                                        !plugin && provider === 'xai'
                                            ? 'auth_login.xai_callback_label'
                                            : 'credentials.oauth_callback_hint'
                                    )}
                                    placeholder={t(callbackPlaceholder)}
                                    value={callbackUrl}
                                    onChange={(e: ChangeEvent<HTMLInputElement>) => setCallbackUrl(e.target.value)}
                                    disabled={
                                        callbackSubmitting ||
                                        cancelSubmitting ||
                                        (!plugin && provider === 'devin' && canContinueAfterError)
                                    }
                                />
                                <Button
                                    variant="primary"
                                    size="sm"
                                    onClick={() => void submitCallback(sessionDetails)}
                                    loading={callbackSubmitting}
                                    disabled={
                                        cancelSubmitting ||
                                        !callbackUrl.trim() ||
                                        (!plugin && provider === 'devin' && canContinueAfterError)
                                    }
                                >
                                    {t('credentials.oauth_callback_submit')}
                                </Button>
                            </div>
                            <div className={styles.callbackHint}>
                                {t(siwc ? 'auth_login.siwc_callback_hint' : callbackHint)}
                            </div>
                        </div>
                    )}
                    {status === 'waiting' && error && (
                        <div className={styles.callbackError} role="alert">
                            {error}
                        </div>
                    )}

                    <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void handleCancel(sessionDetails)}
                        loading={cancelSubmitting}
                    >
                        {t('common.cancel')}
                    </Button>
                </div>
            </div>
        )
    }

    // idle or starting
    const bindingLabel = bindingStatus?.status ? `auth_login.siwc_status_${bindingStatus.status}` : 'common.loading'
    const sessionProxyAllowed = allowSessionProxy && !siwc
    return (
        <div className={styles.flow}>
            <div className={styles.startArea}>
                {devinSessionNotice}
                {siwc && (
                    <div className={styles.callbackHint} role="status">
                        {t(bindingStatus?.failed ? 'auth_login.siwc_status_unconfirmed' : bindingLabel)}
                        {bindingStatus?.bindable === false && <> · {t('auth_login.siwc_not_bindable')}</>}
                    </div>
                )}
                {deviceFlow && (
                    <div className={styles.callbackHint}>
                        {t(`auth_login.${provider.replace(/-/g, '_')}_oauth_hint`)}
                    </div>
                )}
                {needsProjectId && (
                    <Input
                        label={t('credentials.project_id')}
                        placeholder="my-gcp-project"
                        value={projectId}
                        onChange={(e: ChangeEvent<HTMLInputElement>) => setProjectId(e.target.value)}
                        disabled={disableControls || status === 'starting'}
                    />
                )}
                {!plugin && sessionProxyAllowed && (
                    <Input
                        label={t('auth_login.session_proxy_label')}
                        hint={t('auth_login.session_proxy_hint')}
                        value={loginProxy}
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        onChange={event => setLoginProxy(event.target.value)}
                        disabled={disableControls || status === 'starting' || inheritProxy}
                        error={error || undefined}
                    />
                )}
                {target && sessionProxyAllowed && (
                    <ToggleSwitch
                        checked={inheritProxy}
                        onChange={setInheritProxy}
                        disabled={disableControls || status === 'starting'}
                        label={t('auth_login.session_proxy_inherit_action')}
                    />
                )}
                <div className={styles.flowButtons}>
                    <Button
                        variant="primary"
                        size="sm"
                        onClick={() => {
                            let proxyUrl: string | undefined
                            if (sessionProxyAllowed) {
                                proxyUrl = inheritProxy ? '' : loginProxy.trim() || undefined
                            }
                            void startAuth({ target, siwc, proxyUrl })
                        }}
                        loading={status === 'starting'}
                        disabled={disableControls || Boolean(siwc && bindingStatus?.bindable !== true)}
                    >
                        {t('auth_login.login_button')}
                    </Button>
                    <Button variant="secondary" size="sm" onClick={() => void handleCancel()}>
                        {t('common.cancel')}
                    </Button>
                </div>
            </div>
        </div>
    )
}

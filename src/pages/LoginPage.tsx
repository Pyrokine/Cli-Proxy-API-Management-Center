import { INLINE_LOGO_JPEG } from '@/assets/logoInline'
import { Button } from '@/components/ui/Button'
import { IconEye, IconEyeOff } from '@/components/ui/icons'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { SelectionCheckbox } from '@/components/ui/SelectionCheckbox'
import { rateLimitsApi } from '@/services/api/rateLimits'
import { isSecureStorageProtected } from '@/services/storage/secureStorage'
import { useAuthStore, useLanguageStore, useNotificationStore } from '@/stores'
import { hasSavedManagementSession } from '@/stores/useAuthStore'
import type { ApiError } from '@/types'
import { detectApiBaseFromLocation, normalizeManagementBase } from '@/utils/connection'
import { LANGUAGE_LABEL_KEYS, LANGUAGE_ORDER } from '@/utils/constants'
import { formatDateTime } from '@/utils/format'
import { isSupportedLanguage } from '@/utils/language'
import { redactSensitiveText } from '@/utils/redaction'
import { type SubmitEvent, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Navigate, type To, useLocation } from 'react-router'
import styles from './LoginPage.module.scss'

const isRecord = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value)

const loginDestination = (state: unknown): To => {
    const from = isRecord(state) ? state.from : null
    if (!isRecord(from)) {
        return '/'
    }
    const { pathname, search, hash } = from
    if (typeof pathname !== 'string' || !pathname.startsWith('/') || /[\\?#\s]/.test(pathname)) {
        return '/'
    }
    try {
        const target = decodeURIComponent(pathname)
        const invalidPath = target.startsWith('//') || target.includes('\\') || /^\/login(?:\/|$)/i.test(target)
        if (invalidPath || target.split('/').some(segment => segment === '.' || segment === '..')) {
            return '/'
        }
    } catch {
        return '/'
    }
    return {
        pathname,
        search: typeof search === 'string' && search.startsWith('?') && !search.includes('#') ? search : '',
        hash: typeof hash === 'string' && hash.startsWith('#') ? hash : '',
    }
}

const firstTextValue = (...values: unknown[]) => {
    for (const value of values) {
        if (typeof value === 'string' || typeof value === 'number') {
            const text = String(value).trim()
            if (text) {
                return text
            }
        }
    }
    return ''
}

const readBackendErrorDetail = (value: unknown): string => {
    const direct = firstTextValue(value)
    if (direct) {
        return direct
    }
    if (!isRecord(value)) {
        return ''
    }

    const errorValue = value.error
    if (isRecord(errorValue)) {
        const nested = firstTextValue(errorValue.message, errorValue.details, errorValue.detail, errorValue.reason)
        if (nested) {
            return nested
        }
    }

    return firstTextValue(errorValue, value.message, value.details, value.detail, value.reason)
}

const appendBackendDetail = (baseMessage: string, detail: string) => {
    if (!detail || baseMessage.includes(detail)) {
        return baseMessage
    }
    return `${baseMessage}: ${detail}`
}

type Translate = (key: string) => string

const rateLimitDeadlineFromError = (error: unknown): number | null => {
    const apiError = error as Partial<ApiError> | null | undefined
    if (apiError?.status !== 429) {
        return null
    }
    if (typeof apiError.retryAfterSeconds === 'number' && apiError.retryAfterSeconds > 0) {
        return Date.now() + apiError.retryAfterSeconds * 1000
    }
    const explicitDeadline =
        typeof apiError.rateLimitUntil === 'string' ? Date.parse(apiError.rateLimitUntil) : Number.NaN
    if (Number.isFinite(explicitDeadline) && explicitDeadline > Date.now()) {
        return explicitDeadline
    }
    return null
}

function getLocalizedErrorMessage(error: unknown, t: Translate): string {
    const apiError = error as Partial<ApiError> | null | undefined
    const status = typeof apiError?.status === 'number' ? apiError.status : undefined
    const code = typeof apiError?.code === 'string' ? apiError.code : undefined
    let message = ''
    if (error instanceof Error) {
        message = error.message
    } else if (typeof apiError?.message === 'string') {
        message = apiError.message
    } else if (typeof error === 'string') {
        message = error
    }
    const detail = readBackendErrorDetail(apiError?.details) || readBackendErrorDetail(apiError?.data) || message
    const backendDetail = /^\s*</.test(detail) ? '' : redactSensitiveText(detail)

    if (apiError?.backendCode === 'management_session_unsupported') {
        return t('login.error_session_unsupported')
    }
    if (apiError?.backendCode === 'management_session_invalid_response') {
        return t('login.error_session_response')
    }
    if (status === 429) {
        return t('login.error_rate_limited')
    }
    const responseErrors: Partial<Record<number, string>> = {
        401: 'login.error_unauthorized',
        403: 'login.error_forbidden',
        404: 'login.error_not_found',
    }
    const responseError = status === undefined ? undefined : responseErrors[status]
    if (responseError) {
        return appendBackendDetail(t(responseError), backendDetail)
    }
    if (status && status >= 500) {
        return appendBackendDetail(t('login.error_server'), backendDetail)
    }

    const normalized = message.toLowerCase()
    if (code === 'ECONNABORTED' || normalized.includes('timeout')) {
        return appendBackendDetail(t('login.error_timeout'), backendDetail)
    }
    if (code === 'ERR_NETWORK' || normalized.includes('network error')) {
        return appendBackendDetail(t('login.error_network'), backendDetail)
    }
    if (code === 'ERR_CERT_AUTHORITY_INVALID' || normalized.includes('certificate')) {
        return appendBackendDetail(t('login.error_ssl'), backendDetail)
    }

    if (normalized.includes('cors') || normalized.includes('cross-origin')) {
        return appendBackendDetail(t('login.error_cors'), backendDetail)
    }

    return appendBackendDetail(t('login.error_invalid'), backendDetail)
}

export function LoginPage() {
    const { t } = useTranslation()
    const location = useLocation()
    const destination = loginDestination(location.state)
    const showNotification = useNotificationStore(state => state.showNotification)
    const addPersistentNotification = useNotificationStore(state => state.addPersistentNotification)
    const language = useLanguageStore(state => state.language)
    const setLanguage = useLanguageStore(state => state.setLanguage)
    const isAuthenticated = useAuthStore(state => state.isAuthenticated)
    const login = useAuthStore(state => state.login)
    const restoreSession = useAuthStore(state => state.restoreSession)
    const storedBase = useAuthStore(state => state.apiBase)
    const storedRememberPassword = useAuthStore(state => state.rememberPassword)

    const [customBase, setApiBase] = useState<string | null>(null)
    const [managementKey, setManagementKey] = useState('')
    const [customEnabled, setShowCustomBase] = useState<boolean | null>(null)
    const [showKey, setShowKey] = useState(false)
    const [remember, setRememberPassword] = useState<boolean | null>(null)
    const [loading, setLoading] = useState(false)
    const [autoLoading, setAutoLoading] = useState(hasSavedManagementSession)
    const submitting = useRef(false)
    const [error, setError] = useState('')
    const [storageWarning, setStorageWarning] = useState('')
    const [rateLimitUntil, setRateLimitUntil] = useState<number | null>(null)
    const [clock, setClock] = useState(() => Date.now())

    const rateLimitRemaining = rateLimitUntil === null ? 0 : Math.max(0, Math.ceil((rateLimitUntil - clock) / 1000))
    const displayedError =
        rateLimitRemaining > 0 ? t('login.error_rate_limited_countdown', { count: rateLimitRemaining }) : error
    const applyLoginError = useCallback(
        (nextError: unknown) => {
            const deadline = rateLimitDeadlineFromError(nextError)
            setRateLimitUntil(deadline)
            setClock(Date.now())
            setError(getLocalizedErrorMessage(nextError, t))
            return deadline
        },
        [t]
    )

    const detectedBase = useMemo(() => detectApiBaseFromLocation(), [])
    const insecureStorage = useMemo(() => !isSecureStorageProtected(), [])
    const address = customBase ?? (storedBase || detectedBase)
    const showCustomBase = customEnabled ?? Boolean(storedBase && storedBase !== detectedBase)
    const apiBase = showCustomBase ? normalizeManagementBase(address) : detectedBase
    const rememberPassword = !insecureStorage && (remember ?? storedRememberPassword)
    const languageOptions = useMemo(
        () =>
            LANGUAGE_ORDER.map(lang => ({
                value: lang,
                label: t(LANGUAGE_LABEL_KEYS[lang]),
            })),
        [t]
    )
    const handleLanguageChange = useCallback(
        (selectedLanguage: string) => {
            if (!isSupportedLanguage(selectedLanguage)) {
                return
            }
            setLanguage(selectedLanguage)
        },
        [setLanguage]
    )

    useEffect(() => {
        if (rateLimitUntil === null) {
            return
        }
        const tick = () => {
            const now = Date.now()
            setClock(now)
            if (now >= rateLimitUntil) {
                setRateLimitUntil(null)
                setError('')
            }
        }
        tick()
        const intervalID = window.setInterval(tick, 1000)
        return () => window.clearInterval(intervalID)
    }, [rateLimitUntil])

    const presentRestoreResult = useEffectEvent((restored: boolean, error?: unknown) => {
        const state = useAuthStore.getState()
        let warning: string | undefined
        if (state.storageClearFailed) {
            warning = 'login.storage_clear_failed'
        } else if (state.storageRestoreFailed) {
            warning = 'login.storage_restore_failed'
        } else if (insecureStorage || state.storagePersistenceFailed) {
            warning = 'login.storage_warning'
        }
        if (restored && state.isAuthenticated) {
            if (warning) {
                showNotification(t(warning), 'warning')
            }
        } else if (!submitting.current) {
            const failure = state.sessionRestoreError ?? error
            if (failure) {
                applyLoginError(failure)
            }
            setStorageWarning(warning ? t(warning) : '')
        }
        setAutoLoading(false)
    })

    useEffect(() => {
        let active = true
        restoreSession().then(
            restored => {
                if (active) {
                    presentRestoreResult(restored)
                }
            },
            (error: unknown) => {
                if (active) {
                    presentRestoreResult(false, error)
                }
            }
        )
        return () => {
            active = false
        }
    }, [restoreSession])

    const handleSubmit = useCallback(
        async (event: SubmitEvent<HTMLFormElement>) => {
            event.preventDefault()
            if (submitting.current || rateLimitRemaining > 0) {
                return
            }
            if (!managementKey.trim()) {
                setError(t('login.error_required'))
                return
            }

            if (!apiBase) {
                setError(t('daily_tools.invalid_address'))
                return
            }
            submitting.current = true
            setManagementKey('')
            setLoading(true)
            setError('')
            try {
                if ((await restoreSession()) && useAuthStore.getState().apiBase === apiBase) {
                    return
                }
                await login({
                    apiBase,
                    managementKey: managementKey.trim(),
                    rememberPassword,
                })
                const authState = useAuthStore.getState()
                const storagePersistenceFailed = authState.storagePersistenceFailed
                const storageClearFailed = authState.storageClearFailed
                const storageUnavailable = insecureStorage || storagePersistenceFailed
                let storageMessage = ''
                if (storageClearFailed) {
                    storageMessage = t('login.storage_clear_failed')
                } else if (storageUnavailable) {
                    storageMessage = t('login.storage_warning')
                }
                setRememberPassword(rememberPassword && !storageUnavailable)
                setStorageWarning(storageMessage)
                const rateLimitStatus = await rateLimitsApi
                    .getStatus({ consumeFailedLoginNotices: true })
                    .catch((error: unknown) => {
                        if ((error as Partial<ApiError> | null | undefined)?.status === 401) {
                            throw error
                        }
                        console.warn('Could not read previous login failure notices')
                        return null
                    })
                const failedLoginNotices = rateLimitStatus?.failed_login_notices ?? []
                const failedLoginCount = failedLoginNotices.reduce((sum, item) => sum + Math.max(0, item.count || 0), 0)
                if (failedLoginCount > 0) {
                    const latestFailure = failedLoginNotices
                        .map(item => Date.parse(item.last_failure_at || ''))
                        .filter(time => Number.isFinite(time))
                        .sort((a, b) => b - a)[0]
                    addPersistentNotification(
                        t('notifications.security_failed_login_notice', {
                            count: failedLoginCount,
                            sources: failedLoginNotices.length,
                            latest: latestFailure ? formatDateTime(new Date(latestFailure)) : '-',
                        }),
                        'warning',
                        'security',
                        { dedupeKey: `security:failed-login:${failedLoginCount}:${latestFailure || 0}` }
                    )
                }
                showNotification(t('common.connected_status'), 'success')
                if (storageMessage) {
                    showNotification(storageMessage, 'warning')
                }
            } catch (err: unknown) {
                const deadline = applyLoginError(err)
                const message = getLocalizedErrorMessage(err, t)
                const apiError = err as Partial<ApiError> | null | undefined
                if (useAuthStore.getState().storageClearFailed) {
                    const storageMessage = t('login.storage_clear_failed')
                    setStorageWarning(storageMessage)
                    showNotification(storageMessage, 'warning')
                }
                showNotification(`${t('notification.login_failed')}: ${message}`, 'error')
                addPersistentNotification(
                    apiError?.status === 429
                        ? t('notifications.security_login_rate_limited', {
                              count: apiError.retryAfterSeconds ?? 0,
                          })
                        : t('notifications.security_login_failed', {
                              defaultValue: '登录失败，请检查管理密钥',
                          }),
                    'error',
                    'security',
                    {
                        dedupeKey:
                            apiError?.status === 429
                                ? `security:login-rate-limited:${deadline ?? 0}`
                                : 'security:login-failed:current',
                    }
                )
            } finally {
                submitting.current = false
                setLoading(false)
            }
        },
        [
            addPersistentNotification,
            apiBase,
            applyLoginError,
            insecureStorage,
            login,
            managementKey,
            rateLimitRemaining,
            rememberPassword,
            restoreSession,
            showNotification,
            t,
        ]
    )

    if (isAuthenticated && !autoLoading && !loading) {
        return <Navigate to={destination} replace />
    }

    return (
        <div className={styles.container}>
            {/* 左侧品牌展示区 */}
            <div className={styles.brandPanel}>
                <div className={styles.brandContent}>
                    <span className={styles.brandWord}>CLI</span>
                    <span className={styles.brandWord}>PROXY</span>
                    <span className={styles.brandWord}>API</span>
                </div>
            </div>

            {/* 右侧功能交互区 */}
            <div className={styles.formPanel}>
                {autoLoading && (
                    /* 恢复管理会话 */
                    <div className={styles.splashContent} role="status">
                        <img src={INLINE_LOGO_JPEG} alt="CPAMC" className={styles.splashLogo} />
                        <h1 className={styles.splashTitle}>{t('splash.title')}</h1>
                        <p className={styles.splashSubtitle}>{t('splash.subtitle')}</p>
                        <div className={styles.splashLoader}>
                            <div className={styles.splashLoaderBar} />
                        </div>
                    </div>
                )}
                {!autoLoading && (
                    /* 登录表单 */
                    <div className={styles.formContent}>
                        {/* Logo */}
                        <img src={INLINE_LOGO_JPEG} alt="Logo" className={styles.logo} />

                        {/* 登录表单卡片 */}
                        <form className={styles.loginCard} onSubmit={handleSubmit} aria-busy={loading}>
                            <div className={styles.loginHeader}>
                                <div className={styles.titleRow}>
                                    <div className={styles.title}>{t('title.login')}</div>
                                    <Select
                                        className={styles.languageSelect}
                                        value={language}
                                        options={languageOptions}
                                        onChange={handleLanguageChange}
                                        fullWidth={false}
                                        ariaLabel={t('language.switch')}
                                    />
                                </div>
                                <div className={styles.subtitle}>{t('login.subtitle')}</div>
                            </div>

                            <div className={styles.connectionBox}>
                                <div className={styles.label}>{t('login.connection_current')}</div>
                                <div className={styles.value}>{apiBase || '—'}</div>
                                <div className={styles.hint}>
                                    {apiBase === detectedBase
                                        ? t('login.connection_auto_hint')
                                        : t('daily_tools.custom_address_hint', { address: detectedBase })}
                                </div>
                            </div>

                            <div className={styles.toggleAdvanced}>
                                <SelectionCheckbox
                                    checked={showCustomBase}
                                    disabled={loading}
                                    onChange={setShowCustomBase}
                                    ariaLabel={t('login.custom_connection_label')}
                                    label={t('login.custom_connection_label')}
                                    labelClassName={styles.toggleLabel}
                                />
                            </div>

                            {showCustomBase && (
                                <Input
                                    label={t('login.custom_connection_label')}
                                    placeholder={t('login.custom_connection_placeholder')}
                                    value={address}
                                    autoComplete="off"
                                    spellCheck={false}
                                    autoCapitalize="none"
                                    disabled={loading}
                                    error={apiBase ? undefined : t('daily_tools.invalid_address')}
                                    onChange={e => setApiBase(e.target.value)}
                                    hint={t('login.custom_connection_hint')}
                                />
                            )}

                            <Input
                                autoFocus
                                label={t('login.management_key_label')}
                                name="management-key"
                                autoComplete="current-password"
                                placeholder={t('login.management_key_placeholder')}
                                type={showKey ? 'text' : 'password'}
                                value={managementKey}
                                onChange={e => setManagementKey(e.target.value)}
                                aria-describedby={displayedError ? 'management-login-error' : undefined}
                                rightElement={
                                    <button
                                        type="button"
                                        className="btn btn-ghost btn-sm"
                                        onClick={() => setShowKey(prev => !prev)}
                                        aria-label={
                                            showKey
                                                ? t('login.hide_key', { defaultValue: '隐藏密钥' })
                                                : t('login.show_key', { defaultValue: '显示密钥' })
                                        }
                                        title={
                                            showKey
                                                ? t('login.hide_key', { defaultValue: '隐藏密钥' })
                                                : t('login.show_key', { defaultValue: '显示密钥' })
                                        }
                                    >
                                        {showKey ? <IconEyeOff size={16} /> : <IconEye size={16} />}
                                    </button>
                                }
                            />

                            <div className={styles.toggleAdvanced}>
                                <SelectionCheckbox
                                    checked={!insecureStorage && rememberPassword}
                                    onChange={setRememberPassword}
                                    ariaLabel={t('login.remember_password_label')}
                                    label={t('login.remember_password_label')}
                                    labelClassName={styles.toggleLabel}
                                    disabled={insecureStorage}
                                />
                            </div>

                            {storageWarning && (
                                <div className={styles.warningBox} role="status">
                                    {storageWarning}
                                </div>
                            )}

                            <Button fullWidth type="submit" loading={loading} disabled={rateLimitRemaining > 0}>
                                {loading ? t('login.submitting') : t('login.submit_button')}
                            </Button>

                            {displayedError && (
                                <div id="management-login-error" className={styles.errorBox} aria-live="polite">
                                    {displayedError}
                                </div>
                            )}
                        </form>
                    </div>
                )}
            </div>
        </div>
    )
}

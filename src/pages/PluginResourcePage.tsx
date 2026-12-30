import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh'
import { apiClient, MANAGEMENT_SESSION_HEADER } from '@/services/api/client'
import { pluginsApi } from '@/services/api/plugins'
import { useAuthStore } from '@/stores'
import { normalizeApiBase } from '@/utils/connection'
import { getErrorMessage } from '@/utils/helpers'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useParams } from 'react-router'
import styles from './PluginResourcePage.module.scss'
import {
    collectPluginResourceEntries,
    PLUGIN_RESOURCES_REFRESH_EVENT,
    pluginResourceKey,
    resolvePluginAssetURL,
} from './pluginResources'

const pluginResourcePathPrefix = '/v0/resource/plugins/'

const trustedPluginResourceURL = (src: string, apiBase: string): URL | null => {
    const base = normalizeApiBase(apiBase) || window.location.origin
    const baseURL = new URL(base)
    const resourceURL = new URL(src, baseURL)
    if (resourceURL.origin !== baseURL.origin) {
        return null
    }
    const allowedPrefix = `${baseURL.pathname.replace(/\/+$/, '')}${pluginResourcePathPrefix}`
    if (!resourceURL.pathname.startsWith(allowedPrefix)) {
        return null
    }
    return resourceURL
}

export function PluginResourcePage() {
    const { t } = useTranslation()
    const params = useParams<{ pluginId: string; resourceKey: string }>()
    const apiBase = useAuthStore(state => state.apiBase)
    const sessionToken = useAuthStore(state => state.sessionToken)
    const authGeneration = useAuthStore(() => apiClient.getAuthGeneration())
    const pluginID = useMemo(() => params.pluginId ?? '', [params.pluginId])
    const resourceKey = useMemo(() => pluginResourceKey(params.resourceKey ?? ''), [params.resourceKey])
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState('')
    const [iframeSrc, setIframeSrc] = useState('')
    const loadSeqRef = useRef(0)
    const loadAbortRef = useRef<AbortController | null>(null)

    const loadResource = useCallback(
        async (options?: { skipLeadingState?: boolean }) => {
            if (authGeneration !== apiClient.getAuthGeneration()) {
                return
            }
            const sequence = loadSeqRef.current + 1
            loadSeqRef.current = sequence
            loadAbortRef.current?.abort()
            const controller = new AbortController()
            loadAbortRef.current = controller
            const isCurrentRequest = () =>
                loadSeqRef.current === sequence &&
                !controller.signal.aborted &&
                authGeneration === apiClient.getAuthGeneration()

            if (!options?.skipLeadingState) {
                setLoading(true)
                setError('')
                setIframeSrc('')
            }
            try {
                const plugins = await pluginsApi.list({ signal: controller.signal })
                if (!isCurrentRequest()) {
                    return
                }
                const resource = collectPluginResourceEntries(plugins.plugins).find(
                    entry => entry.pluginID === pluginID && entry.resourceKey === resourceKey
                )
                if (!resource) {
                    throw new Error(t('plugin_resource.not_found', { defaultValue: 'Plugin page not found' }))
                }
                const src = resolvePluginAssetURL(resource.menu.path, apiBase)
                if (!src) {
                    throw new Error(t('plugin_resource.empty_src', { defaultValue: 'Plugin page path is empty' }))
                }
                const resourceURL = trustedPluginResourceURL(src, apiBase)
                if (!resourceURL) {
                    throw new Error(t('plugin_resource.invalid_src', { defaultValue: 'Plugin page path is invalid' }))
                }
                const headers = sessionToken ? { [MANAGEMENT_SESSION_HEADER]: sessionToken } : undefined
                const response = await fetch(resourceURL.toString(), {
                    credentials: 'include',
                    headers,
                    redirect: 'error',
                    signal: controller.signal,
                })
                if (!isCurrentRequest()) {
                    return
                }
                if (!response.ok) {
                    throw new Error(`${response.status} ${response.statusText}`.trim())
                }
                setIframeSrc(resourceURL.toString())
                return ''
            } catch (err: unknown) {
                if (isCurrentRequest()) {
                    const message = getErrorMessage(err) || t('plugin_resource.load_failed')
                    setError(message)
                    return message
                }
            } finally {
                if (isCurrentRequest()) {
                    setLoading(false)
                    if (loadAbortRef.current === controller) {
                        loadAbortRef.current = null
                    }
                }
            }
        },
        [apiBase, authGeneration, pluginID, resourceKey, sessionToken, t]
    )

    useHeaderRefresh(async () => {
        const failure = await loadResource()
        if (failure === undefined) {
            throw new DOMException('Resource refresh cancelled', 'AbortError')
        }
        if (failure) {
            throw new Error(failure)
        }
    })

    useEffect(() => {
        const id = window.setTimeout(loadResource, 0)
        return () => {
            window.clearTimeout(id)
            loadSeqRef.current += 1
            loadAbortRef.current?.abort()
        }
    }, [loadResource])

    useEffect(() => {
        const handleRefresh = () => loadResource()
        window.addEventListener(PLUGIN_RESOURCES_REFRESH_EVENT, handleRefresh)
        return () => window.removeEventListener(PLUGIN_RESOURCES_REFRESH_EVENT, handleRefresh)
    }, [loadResource])

    return (
        <div className={styles.page}>
            {loading && (
                <div className={styles.stateShell} role="status">
                    <div className={styles.statusPanel}>{t('common.loading')}</div>
                </div>
            )}
            {!loading && error && (
                <div className={styles.stateShell} role="alert">
                    <EmptyState
                        title={t('plugin_resource.unavailable', { defaultValue: 'Plugin page unavailable' })}
                        description={error}
                        action={
                            <Button type="button" variant="secondary" size="sm" onClick={() => loadResource()}>
                                {t('common.retry')}
                            </Button>
                        }
                    />
                </div>
            )}
            {!loading && !error && (
                <iframe
                    className={styles.frame}
                    src={iframeSrc}
                    title={t('plugin_resource.title', { defaultValue: 'Plugin page' })}
                    referrerPolicy="no-referrer"
                    sandbox="allow-scripts allow-forms allow-popups allow-downloads"
                    allow="clipboard-read; clipboard-write"
                />
            )}
        </div>
    )
}

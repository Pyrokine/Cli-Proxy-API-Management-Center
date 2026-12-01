import i18n from '@/i18n'
import type {ManagementMutationReceipt} from '@/types/api'
import {normalizeOAuthProviderKey} from '@/utils/providerKeys'
import type {AxiosRequestConfig} from 'axios'
import {apiClient} from './client'
import type {OAuthProvider} from './oauth'
import {parsePluginConfigJSON, type PluginConfigJSON} from './pluginConfigJSON'

export type PluginConfigValue = string | number | boolean | null | PluginConfigValue[] | {
    [key: string]: PluginConfigValue
}
export type PluginConfigObject = Record<string, PluginConfigValue>

export interface PluginConfigField {
    name: string
    type: 'string' | 'number' | 'integer' | 'boolean' | 'enum' | 'array' | 'object' | string
    enum_values: string[]
    description: string
}

export interface PluginMenu {
    path: string
    menu: string
    description: string
}

export interface PluginMetadata {
    name: string
    version: string
    author: string
    github_repository: string
    logo: string
    config_fields: PluginConfigField[]
}

export interface PluginOAuthEntry {
    identifier: OAuthProvider
    name?: string
    logo?: string
}

export interface PluginEntry {
    id: string
    path: string
    configured: boolean
    registered: boolean
    enabled: boolean
    effective_enabled: boolean
    supports_oauth: boolean
    oauth_provider?: OAuthProvider
    oauth_provider_entries?: PluginOAuthEntry[]
    logo: string
    config: PluginConfigObject
    config_fields: PluginConfigField[]
    menus: PluginMenu[]
    metadata: PluginMetadata | null
}

interface PluginListResponse {
    plugins_enabled: boolean
    plugins_dir: string
    oauth_plugin_selection?: boolean
    plugins: PluginEntry[]
}

type PluginWireEntry = PluginEntry & { oauth_providers?: OAuthProvider[] }
type PluginWireListResponse = PluginListResponse & { plugins: PluginWireEntry[] }

interface PluginDeleteResult {
    status: string
    id: string
    path: string
    file_deleted: boolean
    configured_removed: boolean
    runtime_unloaded: boolean
    restart_required: boolean
}

export interface PluginStorePlatform {
    goos: string
    goarch: string
}

export interface PluginStoreLocale {
    name?: string
    description?: string
    author?: string
    homepage?: string
    license?: string
    tags?: string[]
}

export interface PluginStoreEntry {
    store_id: string
    source_id: string
    source_name: string
    source_url: string
    id: string
    name: string
    description: string
    author: string
    version: string
    repository: string
    install_type: string
    auth_required: boolean
    auth_configured: boolean
    platforms?: PluginStorePlatform[]
    logo?: string
    homepage?: string
    license?: string
    tags?: string[]
    locales?: Record<string, PluginStoreLocale>
    installed: boolean
    installed_version: string
    path: string
    configured: boolean
    registered: boolean
    enabled: boolean
    effective_enabled: boolean
    update_available: boolean
}

export interface PluginStoreSource {
    id: string
    name: string
    url: string
}

export interface PluginStoreSourceError {
    source_id: string
    source_name: string
    source_url: string
    message: string
}

export interface PluginStoreResponse {
    plugins_enabled: boolean
    plugins_dir: string
    sources: PluginStoreSource[]
    source_errors?: PluginStoreSourceError[]
    plugins: PluginStoreEntry[]
}

interface PluginStoreInstallResult {
    status: string
    source_id: string
    source_name: string
    source_url: string
    id: string
    version: string
    install_type: string
    path: string
    plugins_enabled: boolean
    restart_required: boolean
}

interface PluginStoreInstallOptions {
    sourceId?: string
    version?: string
}

interface PluginStoreRelease {
    tag_name: string
    name: string
    published_at: string
    prerelease: boolean
    html_url: string
    asset_names: string[]
}

export const buildPluginStoreReleasesPath = (id: string, sourceId?: string): string => {
    const params = new URLSearchParams()
    if (sourceId?.trim()) {
        params.set('source', sourceId.trim())
    }
    const query = params.size > 0 ? `?${params.toString()}` : ''
    return `/plugin-store/${encodeURIComponent(id)}/releases${query}`
}

const OAUTH_PROVIDER_ALIASES = new Map<string, OAuthProvider>([
                                                                  ['anthropic', 'anthropic'],
                                                                  ['antigravity', 'antigravity'],
                                                                  ['claude', 'anthropic'],
                                                                  ['codex', 'codex'],
                                                                  ['gemini', 'gemini-cli'],
                                                                  ['gemini-cli', 'gemini-cli'],
                                                                  ['kimi', 'kimi'],
                                                                  ['meta', 'meta'],
                                                                  ['qwen', 'qwen'],
                                                                  ['xai', 'xai'],
                                                              ])

const normalizePluginOAuthProvider = (value: unknown): OAuthProvider | undefined => {
    if (typeof value !== 'string') {
        return undefined
    }
    const provider = normalizeOAuthProviderKey(value)
    return /^[a-z0-9-]+$/.test(provider) ? provider : undefined
}

const normalizePluginLoginPortal = (value: unknown): OAuthProvider | undefined => {
    const provider = typeof value === 'string' ? value.trim().toLowerCase() : ''
    return /^[a-z0-9-]+$/.test(provider) ? provider : undefined
}

const normalizePluginOAuthDetails = (entries?: PluginOAuthEntry[]): Map<OAuthProvider, PluginOAuthEntry> => {
    const details = new Map<OAuthProvider, PluginOAuthEntry>()
    for (const entry of Array.isArray(entries) ? entries : []) {
        const identifier = normalizePluginLoginPortal(entry?.identifier)
        if (!identifier) {
            continue
        }
        const detail: PluginOAuthEntry = details.get(identifier) ?? { identifier }
        for (const field of ['name', 'logo'] as const) {
            const value = entry[field]
            if (!detail[field] && typeof value === 'string') {
                detail[field] = value.trim() || undefined
            }
        }
        details.set(identifier, detail)
    }
    return details
}

const normalizePluginOAuthEntries = (plugin: PluginWireEntry, single?: OAuthProvider): PluginOAuthEntry[] => {
    const entries   = plugin.oauth_provider_entries
    const details   = normalizePluginOAuthDetails(entries)
    // When present, the ID list defines availability and order; entry details supply display metadata.
    const providers = plugin.oauth_providers !== undefined ?
                      (Array.isArray(plugin.oauth_providers) ? plugin.oauth_providers : []) :
                      entries !== undefined ? details.keys() : single ? [single] : []
    const ids       = new Set<OAuthProvider>()
    for (const value of providers) {
        const identifier = normalizePluginLoginPortal(value)
        if (identifier) {
            ids.add(identifier)
        }
    }
    return Array.from(ids, (identifier) => details.get(identifier) ?? { identifier })
}

const normalizePluginEntry = (plugin: PluginWireEntry, exact: boolean): PluginEntry => {
    const oauthProvider = !plugin.supports_oauth ? undefined :
                          exact ? normalizePluginLoginPortal(plugin.oauth_provider) :
                          plugin.oauth_provider !== undefined ? normalizePluginOAuthProvider(plugin.oauth_provider) :
                          OAUTH_PROVIDER_ALIASES.get(normalizeOAuthProviderKey(String(plugin.id)))
    const entries       = plugin.supports_oauth && exact ? normalizePluginOAuthEntries(plugin, oauthProvider) :
                          oauthProvider ? [{ identifier: oauthProvider }] : []
    return { ...plugin, oauth_provider: oauthProvider, oauth_provider_entries: entries }
}

const normalizePluginListResponse = (response: PluginWireListResponse): PluginListResponse => {
    const exact = response.oauth_plugin_selection === true
    return {
        ...response,
        plugins: (response.plugins ?? []).map((plugin) => normalizePluginEntry(plugin, exact)),
    }
}

type PluginReadback = (response: PluginListResponse, receipt: ManagementMutationReceipt) => void

const readPluginList = (onReadback?: PluginReadback) => async (_data: unknown, receipt: ManagementMutationReceipt) => {
    const response = await pluginsApi.list()
    if (receipt.authGeneration === apiClient.getAuthGeneration()) {
        onReadback?.(response, receipt)
    }
}

export const pluginsApi = {
    list: async (config?: AxiosRequestConfig): Promise<PluginListResponse> => normalizePluginListResponse(
        await apiClient.get<PluginWireListResponse>('/plugins', config),
    ),
    getConfig: async (id: string): Promise<PluginConfigJSON> => {
        const value = await apiClient.get<string>(`/plugins/${encodeURIComponent(id)}/config`, {
            responseType: 'text',
            transformResponse: [
                (data: unknown, _headers, status) => {
                    if (typeof data === 'string' && status !== undefined && status >= 400) {
                        try {
                            return JSON.parse(data) as unknown
                        } catch {
                            return data
                        }
                    }
                    return data
                },
            ],
        })
        try {
            return parsePluginConfigJSON(value)
        } catch {
            throw new Error(i18n.t('plugin_management.invalid_config_response'))
        }
    },
    setEnabled: (id: string, enabled: boolean, onReadback?: PluginReadback) =>
        apiClient.patch<void>(
            `/plugins/${encodeURIComponent(id)}/enabled`,
            { enabled },
            { mutationReadback: readPluginList(onReadback) },
        ),
    deletePlugin: (id: string, onReadback?: PluginReadback) => apiClient.delete<PluginDeleteResult>(
        `/plugins/${encodeURIComponent(id)}`,
        { mutationReadback: readPluginList(onReadback) },
    ),
    patchConfig: (id: string, config: PluginConfigObject | string, onReadback?: PluginReadback) =>
        apiClient.patch<void>(
            `/plugins/${encodeURIComponent(id)}/config`,
            config,
            { mutationReadback: readPluginList(onReadback) },
        ),
}

function normalizeStoreLocales(raw: unknown): PluginStoreEntry['locales'] {
    const locales: Record<string, PluginStoreLocale> = {}
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return undefined
    }
    for (const [locale, value] of Object.entries(raw)) {
        const key = locale.trim().toLowerCase().replace(/_/g, '-')
        if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(key) || Object.prototype.hasOwnProperty.call(locales, key) ||
            !value || typeof value !== 'object' || Array.isArray(value)) {
            continue
        }
        const fields                   = value as Record<string, unknown>
        const entry: PluginStoreLocale = {}
        for (const name of ['name', 'description', 'author', 'homepage', 'license'] as const) {
            const text = fields[name]
            if (typeof text === 'string' && text.trim()) {
                entry[name] = text.trim()
            }
        }
        if (Array.isArray(fields.tags)) {
            const tags = fields.tags.flatMap((tag: unknown) => typeof tag === 'string' && tag.trim() ?
                [tag.trim()] :
                [])
            if (tags.length) {
                entry.tags = [...new Set(tags)]
            }
        }
        if (Object.keys(entry).length > 0) {
            locales[key] = entry
        }
    }
    return Object.keys(locales).length > 0 ? locales : undefined
}

export const pluginStoreApi = {
    list: async (config?: AxiosRequestConfig) => {
        const response = await apiClient.get<PluginStoreResponse>('/plugin-store', config)
        return Array.isArray(response?.plugins) ? {
            ...response,
            plugins: response.plugins.map((entry) => entry?.locales ?
                { ...entry, locales: normalizeStoreLocales(entry.locales) } : entry),
        } : response
    },
    listReleases: (id: string, sourceId?: string, config?: AxiosRequestConfig) =>
        apiClient.get<PluginStoreRelease[]>(buildPluginStoreReleasesPath(id, sourceId), config),
    install: (id: string, options: PluginStoreInstallOptions = {}, config?: AxiosRequestConfig) => {
        const params   = new URLSearchParams()
        const sourceId = options.sourceId?.trim()
        const version  = options.version?.trim()
        if (sourceId) {
            params.set('source', sourceId)
        }
        if (version) {
            params.set('version', version)
        }
        const query = params.size > 0 ? `?${params.toString()}` : ''
        return apiClient.post<PluginStoreInstallResult>(
            `/plugin-store/${encodeURIComponent(id)}/install${query}`,
            version ? { version } : undefined,
            { ...(config), mutationReadback: () => pluginsApi.list() },
        )
    },
}


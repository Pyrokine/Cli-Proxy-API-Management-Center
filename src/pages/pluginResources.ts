import type {PluginEntry, PluginMenu, PluginStoreEntry} from '@/services/api/plugins'
import {normalizeApiBase} from '@/utils/connection'
import {safeExternalUrl} from '@/utils/validation'

export const PLUGIN_RESOURCES_REFRESH_EVENT = 'plugin-resources-refresh'

interface PluginResourceEntry {
    pluginID: string
    pluginTitle: string
    pluginLogo: string
    resourceKey: string
    menuIndex: number
    menu: PluginMenu
    label: string
    description: string
    route: string
}

export const notifyPluginResourcesChanged = () => {
    window.dispatchEvent(new Event(PLUGIN_RESOURCES_REFRESH_EVENT))
}

const getPluginTitle = (plugin: PluginEntry): string => plugin.metadata?.name?.trim() || plugin.id

export const pluginResourceKey = (path: string): string => path.trim()

export const buildPluginResourceRoute = (pluginID: string, path: string): string =>
    `/plugin-pages/${encodeURIComponent(pluginID)}/${encodeURIComponent(pluginResourceKey(path))}`

export const resolvePluginAssetURL = (value: string | undefined, apiBase: string): string => {
    const trimmed = (value ?? '').trim()
    if (!trimmed) {
        return ''
    }
    if (/^(?:https?:|data:|blob:)/i.test(trimmed)) {
        return trimmed
    }
    if (!trimmed.startsWith('/')) {
        return trimmed
    }
    const base = normalizeApiBase(apiBase)
    return base ? `${base}${trimmed}` : trimmed
}

export const buildRepositoryURL = (repository: string | undefined): string => {
    const trimmed = (repository ?? '').trim()
    if (!trimmed) {
        return ''
    }
    if (/^https?:\/\//i.test(trimmed)) {
        return trimmed
    }
    return `https://github.com/${trimmed.replace(/^\/+/, '')}`
}

const normalizeRepository = (value: string) =>
    buildRepositoryURL(value).replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase()

export function safePluginStoreLink(value: string | undefined): string | undefined {
    const link = safeExternalUrl(value)
    if (!link) {
        return undefined
    }
    const url = new URL(link)
    return url.username || url.password ? undefined : link
}

const localeKeys: Readonly<Record<string, readonly string[]>> = {
    'zh-cn': ['zh-cn', 'zh-hans', 'zh'],
    'zh-tw': ['zh-tw', 'zh-hk', 'zh-hant'],
    en: ['en'],
    ru: ['ru'],
}

export function getPluginStoreDisplay(entry: PluginStoreEntry, language: string) {
    const key      = language.toLowerCase()
    const selected = key.startsWith('en-') ? 'en' : key.startsWith('ru-') ? 'ru' : key
    const chain    = Object.prototype.hasOwnProperty.call(localeKeys, selected) ? localeKeys[selected]! : []
    const locale   = chain.map((localeKey) => entry.locales?.[localeKey]).find(Boolean)
    return {
        name: locale?.name ?? (entry.name?.trim() || entry.id),
        description: locale?.description ?? entry.description,
        author: locale?.author ?? entry.author,
        homepage: safePluginStoreLink(locale?.homepage) ?? safePluginStoreLink(entry.homepage),
        license: locale?.license ?? entry.license,
        tags: locale?.tags ?? entry.tags ?? [],
    }
}

export const pluginStoreEntryKey = (entry: PluginStoreEntry): string =>
    entry.store_id || `${entry.source_id}/${entry.id}`

export function findPluginStoreUpdate(
    plugin: PluginEntry, entries: readonly PluginStoreEntry[], failedSources: ReadonlySet<string>,
): PluginStoreEntry | undefined {
    const repository = plugin.metadata?.github_repository?.trim()
    const candidates = entries.filter((entry) => entry.id === plugin.id && entry.installed && entry.update_available &&
                                                 entry.source_id?.trim() && !failedSources.has(entry.source_id) &&
                                                 safePluginStoreLink(buildRepositoryURL(entry.repository)) &&
                                                 (!repository ||
                                                  normalizeRepository(entry.repository) ===
                                                  normalizeRepository(repository)))
    return candidates.length === 1 ? candidates[0] : undefined
}

export const pluginStoreUpdateTarget = (entry: PluginStoreEntry, generation: number) => ({
    generation,
    id: entry.id,
    sourceId: entry.source_id,
    sourceUrl: entry.source_url,
    key: pluginStoreEntryKey(entry),
    repository: normalizeRepository(entry.repository),
    version: entry.version,
    installedVersion: entry.installed_version,
    installType: entry.install_type,
})

export function resolvePluginStoreUpdate(
    target: unknown, entries: readonly PluginStoreEntry[], failedSources: ReadonlySet<string>, generation: number,
): PluginStoreEntry | undefined {
    if (!target || typeof target !== 'object') {
        return undefined
    }
    const { generation: expected, id, sourceId, sourceUrl, key, repository, version, installedVersion, installType } =
              target as Partial<ReturnType<typeof pluginStoreUpdateTarget>>
    if (expected !== generation || !sourceId || failedSources.has(sourceId)) {
        return undefined
    }
    const matches = entries.filter((entry) => entry.installed &&
                                              entry.update_available &&
                                              entry.id ===
                                              id &&
                                              entry.source_id ===
                                              sourceId &&
                                              entry.source_url ===
                                              sourceUrl &&
                                              pluginStoreEntryKey(entry) ===
                                              key &&
                                              entry.version ===
                                              version &&
                                              entry.installed_version ===
                                              installedVersion &&
                                              entry.install_type ===
                                              installType &&
                                              normalizeRepository(entry.repository) ===
                                              repository &&
                                              safePluginStoreLink(buildRepositoryURL(entry.repository)))
    return matches.length === 1 ? matches[0] : undefined
}

export const getPluginLogo = (plugin: PluginEntry, entries: PluginStoreEntry[]): string => {
    const ownLogo = plugin.logo?.trim() || plugin.metadata?.logo?.trim()
    if (ownLogo) {
        return ownLogo
    }
    const repository = plugin.metadata?.github_repository?.trim()
    const matches    = entries.filter((entry) =>
                                          entry.id ===
                                          plugin.id &&
                                          (!repository ||
                                           normalizeRepository(entry.repository) ===
                                           normalizeRepository(repository)))
    return matches.length === 1 ? matches[0].logo?.trim() ?? '' : ''
}

const OFFICIAL_PLUGIN_REPO_OWNER       = 'router-for-me'
const DEFAULT_PLUGIN_STORE_SOURCE_ID   = 'official'
const DEFAULT_PLUGIN_STORE_SOURCE_NAME = 'official'
const GITHUB_REPOSITORY_HOSTS          = new Set(['github.com', 'www.github.com'])

const getPluginRepositorySlug = (repository: string | undefined): string => {
    const trimmed = (repository ?? '').trim()
    if (!trimmed) {
        return ''
    }
    const withoutHost = /^https?:\/\/[^/]+\/(?<path>.+)$/i.exec(trimmed)?.groups?.path ?? trimmed
    const [owner      = '', repo = ''] = withoutHost.replace(/^\/+/, '').split('/')
    if (!owner) {
        return ''
    }
    return repo ? `${owner}/${repo.replace(/\.git$/i, '')}` : owner
}

const getGitHubRepositoryOwner = (repository: string | undefined): string => {
    const repositoryURL = buildRepositoryURL(repository)
    if (!repositoryURL) {
        return ''
    }
    try {
        const url = new URL(repositoryURL)
        if (url.protocol !== 'https:' || url.username || url.password ||
            !GITHUB_REPOSITORY_HOSTS.has(url.hostname.toLowerCase())) {
            return ''
        }
        const segments = url.pathname.split('/').filter(Boolean)
        if (segments.length !== 2) {
            return ''
        }
        const [owner = '', repo = ''] = segments
        return owner && repo ? owner.toLowerCase() : ''
    } catch {
        return ''
    }
}

export const isOfficialPlugin = (entry: PluginStoreEntry): boolean =>
    entry.source_id.trim().toLowerCase() === DEFAULT_PLUGIN_STORE_SOURCE_ID &&
    getGitHubRepositoryOwner(entry.repository) === OFFICIAL_PLUGIN_REPO_OWNER

export const isDefaultPluginStoreSource = (entry: Pick<PluginStoreEntry, 'source_id' | 'source_name'>): boolean => {
    const sourceID = entry.source_id.trim().toLowerCase()
    return sourceID === DEFAULT_PLUGIN_STORE_SOURCE_ID ||
           (!sourceID && entry.source_name.trim().toLowerCase() === DEFAULT_PLUGIN_STORE_SOURCE_NAME)
}

export const getPluginConfirmToken = (entry: PluginStoreEntry): string =>
    getPluginRepositorySlug(entry.repository) || entry.id

export const collectPluginResourceEntries = (plugins: PluginEntry[]): PluginResourceEntry[] =>
    plugins.flatMap((plugin) => {
        if (!plugin.effective_enabled) {
            return []
        }
        const pluginTitle = getPluginTitle(plugin)
        const pluginLogo  = plugin.logo || plugin.metadata?.logo || ''
        return plugin.menus
                     .map((menu, menuIndex): PluginResourceEntry | null => {
                         const path = menu.path.trim()
                         if (!path) {
                             return null
                         }
                         const menuLabel = menu.menu.trim()
                         return {
                             pluginID: plugin.id,
                             pluginTitle,
                             pluginLogo,
                             resourceKey: pluginResourceKey(path),
                             menuIndex,
                             menu: { ...menu, path },
                             label: menuLabel || pluginTitle,
                             description: menu.description.trim() || pluginTitle,
                             route: buildPluginResourceRoute(plugin.id, path),
                         }
                     })
                     .filter((entry): entry is PluginResourceEntry => Boolean(entry))
    })

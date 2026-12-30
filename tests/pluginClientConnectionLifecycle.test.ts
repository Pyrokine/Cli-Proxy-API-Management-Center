import { Sheet, type SheetColumn } from '@/components/common/Sheet'
import { OAuthLoginAction } from '@/components/credentials/OAuthLoginAction'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { IconSlidersHorizontal } from '@/components/ui/icons'
import { Modal } from '@/components/ui/Modal'
import { ToggleSwitch } from '@/components/ui/ToggleSwitch'
import i18n from '@/i18n'
import {
    getGitHubRepositorySlug,
    isValidManualReleaseTag,
    supportsPluginVersionSelection,
} from '@/pages/pluginReleaseVersions'
import {
    buildRepositoryURL,
    findPluginStoreUpdate,
    getPluginConfirmToken,
    getPluginLogo,
    getPluginStoreDisplay,
    isDefaultPluginStoreSource,
    isOfficialPlugin,
    pluginStoreEntryKey,
    resolvePluginAssetURL,
    safePluginStoreLink,
} from '@/pages/pluginResources'
import { apiClient } from '@/services/api/client'
import { encodePluginConfigPatch, pluginConfigFieldMatches } from '@/services/api/pluginConfigJSON'
import {
    type PluginEntry,
    pluginsApi,
    pluginStoreApi,
    type PluginStoreEntry,
    type PluginStoreResponse,
} from '@/services/api/plugins'
import { getErrorMessage } from '@/utils/helpers'
import { safeExternalUrl } from '@/utils/validation'
import { AxiosError, type AxiosInstance } from 'axios'
import { describe, expect, mock, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import React, { type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { sourceCallback, sourceInitializer } from './sourceCallbacks'

const managementPage = 'pages/PluginManagementPage.tsx'
const storePage = 'pages/PluginStorePage.tsx'
const pollingFile = 'pages/pluginPolling.ts'
const plugin: PluginEntry = {
    id: 'fixture',
    path: '',
    configured: true,
    registered: true,
    enabled: true,
    effective_enabled: true,
    supports_oauth: false,
    logo: '',
    config: {},
    config_fields: [],
    menus: [],
    metadata: null,
}
const entry: PluginStoreEntry = {
    store_id: 'fixture-store',
    source_id: 'fixture-source',
    source_name: 'Fixture',
    source_url: 'https://fixture.example',
    id: plugin.id,
    name: 'Fixture',
    description: '',
    author: '',
    version: '1.0.0',
    repository: 'https://github.com/example/fixture',
    install_type: 'github-release',
    auth_required: false,
    auth_configured: true,
    installed: true,
    installed_version: '1.0.0',
    path: '',
    configured: true,
    registered: true,
    enabled: true,
    effective_enabled: true,
    update_available: true,
}
const listing: PluginStoreResponse = { plugins_enabled: true, plugins_dir: 'fixtures', sources: [], plugins: [entry] }
const installResult = { status: 'ok', source_id: entry.source_id, restart_required: false }
const effects = [
    'setData',
    'setLoading',
    'setError',
    'setSavingPluginID',
    'setDeletingPluginID',
    'setDeletePluginTarget',
    'setEditingPlugin',
    'setConfigDraft',
    'setConfigError',
    'setConfigReadState',
    'setSavingConfig',
    'showNotification',
    'setInstallingKey',
    'setInstallEntry',
    'setInstallVersion',
    'setReleaseVersions',
    'setReleaseVersionsError',
    'setReleaseVersionsLoading',
    'setGateEntry',
    'setGateIsUpdate',
    'setGateRequestedVersion',
    'setGateStep',
    'setGateTyped',
    'setRestartRequiredKeys',
    'clearConfigCache',
    'notifyPluginResourcesChanged',
] as const

function context() {
    let generation = 1
    const mountedRef = { current: true }
    const writes = Object.fromEntries(effects.map(name => [name, mock((_value?: unknown) => {})]))
    const scope = {
        ...writes,
        authGeneration: 1,
        apiClient: { getAuthGeneration: () => generation },
        mountedRef,
        isCurrentConnection: () => mountedRef.current && generation === 1,
        t: (key: string) => key,
        getErrorMessage,
        beginPluginOperation: () => () => {},
        startPluginOperation: () => () => {},
        isPluginOperationBusy: () => false,
    }
    return {
        scope,
        writes,
        change: (next = 2) => {
            generation = next
        },
        clearWrites: () => Object.values(writes).forEach(write => write.mockClear()),
        expectNoWrites: () => Object.values(writes).forEach(write => expect(write).not.toHaveBeenCalled()),
    }
}

function management(request = mock(async (..._args: unknown[]) => ({ restart_required: false }))) {
    const current = context()
    const list = { plugins_enabled: true, plugins_dir: 'fixtures', plugins: [] }
    const publishPluginList = mock()
    const write = async (...args: unknown[]) => {
        const result = await request(...args)
        const callback = args[args.length - 1] as (snapshot: typeof list) => void
        if (current.scope.isCurrentConnection()) {
            callback(list)
        }
        return result
    }
    const scope = {
        configReadState: 'ready',
        ...current.scope,
        pluginsApi: {
            setEnabled: write,
            deletePlugin: write,
            patchConfig: write,
            getConfig: async () => ({ enabled: 'false' }),
        },
        publishPluginList,
        confirmPluginRuntime: mock(async () => list),
        notifyConfigSaved: sourceCallback(managementPage, 'notifyConfigSaved', current.scope),
        hasSavedPluginConfig: sourceCallback(managementPage, 'hasSavedPluginConfig', {}),
        deletePluginTarget: plugin,
        editingPlugin: { ...plugin, config: { enabled: 'true' } },
        savingConfig: false,
        deletingPluginID: null,
        configDraft: { enabled: 'false' },
        encodePluginConfigPatch,
        pluginConfigFieldMatches,
        closeConfig: () => current.writes.setEditingPlugin(null),
    }
    return { ...current, scope, request, publishPluginList }
}

const mutationActions = ['handleTogglePlugin', 'handleDeletePlugin', 'handleSaveConfig'] as const

function mutate(flow: ReturnType<typeof management>, action: (typeof mutationActions)[number]) {
    const callback = sourceCallback<(plugin?: PluginEntry, enabled?: boolean) => Promise<void>>(
        managementPage,
        action,
        flow.scope
    )
    return action === 'handleTogglePlugin' ? callback(plugin, false) : callback()
}

const releaseVersions = [{ tagName: 'v1.0.0', name: 'Fixture', prerelease: false }]
const pluginVersionMatches = sourceInitializer(storePage, 'pluginVersionMatches', {
    normalizePluginVersion: sourceInitializer(storePage, 'normalizePluginVersion', {}),
})

function store() {
    const current = context()
    const list = mock(async () => listing)
    const install = mock(async () => installResult)
    const releases = mock(async () => releaseVersions)
    const poll = mock(async (_id: string, _sourceId: string, matches: (plugin: PluginStoreEntry) => boolean) => ({
        response: listing,
        plugin: entry,
        timedOut: !matches(entry),
    }))
    const scope = {
        ...current.scope,
        pluginStoreApi: { list, install },
        fetchPluginReleaseVersions: releases,
        waitForPluginStoreState: poll,
        loadAbortRef: { current: null as AbortController | null },
        releaseAbortRef: { current: null as AbortController | null },
        installAbortRef: { current: null as AbortController | null },
        isAbortError: (error: unknown) => error instanceof DOMException && error.name === 'AbortError',
        // noinspection JSUnusedGlobalSymbols
        pluginStoreErrorRestartRequired: (error: unknown) =>
            Boolean(
                (
                    error as {
                        details?: { restart_required?: boolean }
                    }
                )?.details?.restart_required
            ),
        supportsPluginVersionSelection,
        getGitHubRepositorySlug,
        isValidManualReleaseTag,
        storeEntryKey: (item: PluginStoreEntry) => item.store_id || `${item.source_id}/${item.id}`,
        pluginVersionMatches,
        installEntry: entry,
        installVersion: 'v1.0.0',
        installingKey: '',
        loading: false,
        error: '',
        data: listing,
        gateEntry: entry,
        gateIsUpdate: true,
        gateRequestedVersion: 'v1.0.0',
        gateStep: 3,
        gateTyped: getPluginConfirmToken(entry),
        getPluginConfirmToken,
        // noinspection JSUnusedGlobalSymbols
        isOfficialPlugin: () => true,
    }
    const runInstall = sourceCallback<(item: PluginStoreEntry, update: boolean, version?: string) => Promise<void>>(
        storePage,
        'runInstall',
        { ...scope, loadStore: sourceCallback(storePage, 'loadStore', scope) }
    )
    const closeGate = sourceInitializer<() => void>(storePage, 'closeGate', scope)
    const loadReleaseVersions = sourceCallback<(item: PluginStoreEntry) => Promise<void>>(
        storePage,
        'loadReleaseVersions',
        scope
    )
    return {
        ...current,
        scope: { ...scope, runInstall, closeGate, loadReleaseVersions },
        list,
        install,
        releases,
        poll,
        runInstall,
    }
}

function readStore(flow: ReturnType<typeof store>, release = false) {
    return release
        ? sourceCallback<(item: PluginStoreEntry) => Promise<void>>(storePage, 'loadReleaseVersions', flow.scope)(entry)
        : sourceCallback<() => Promise<void>>(storePage, 'loadStore', flow.scope)()
}

function polling() {
    let generation = 1
    const scheduled: Array<() => void> = []
    const timerReady = Promise.withResolvers<void>()
    const list = mock(async (_config?: { signal?: AbortSignal }) => listing)
    const abortError = sourceInitializer<() => DOMException>(pollingFile, 'abortError', {})
    const throwIfAborted = sourceInitializer<(signal?: AbortSignal) => void>(pollingFile, 'throwIfAborted', {
        abortError,
    })
    const wait = sourceInitializer<(ms: number, signal?: AbortSignal) => Promise<void>>(pollingFile, 'wait', {
        throwIfAborted,
        abortError,
        window: {
            setTimeout: (work: () => void) => {
                scheduled.push(work)
                timerReady.resolve()
                return scheduled.length
            },
            clearTimeout: mock(),
        },
    })
    const callback = sourceCallback<
        (
            id: string,
            source: string,
            predicate: (item: PluginStoreEntry) => boolean,
            timeout?: number,
            interval?: number,
            signal?: AbortSignal,
            generation?: number
        ) => Promise<{ timedOut: boolean; plugin: PluginStoreEntry | null }>
    >(pollingFile, 'waitForPluginStoreState', {
        apiClient: { getAuthGeneration: () => generation },
        pluginStoreApi: { list },
        throwIfAborted,
        wait,
        abortError,
        PLUGIN_STATE_TIMEOUT_MS: 15000,
        PLUGIN_STATE_INTERVAL_MS: 500,
    })
    return {
        list,
        scheduled,
        timerReady,
        callback,
        change: () => {
            generation = 3
        },
    }
}

function renderPage(file: string, values: Record<string, unknown>, nextGeneration = 3, t = (key: string) => key) {
    const text = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
    const isManagement = file === managementPage
    const componentName = isManagement ? 'PluginManagementPage' : 'PluginStorePage'

    const component = text.slice(text.indexOf(`export function ${componentName}`))

    const names = [...component.matchAll(/const \[(?<state>\w+),\s*\w+]\s*=\s*useState/g)].map(match => match[1])

    const states: Record<string, unknown> = {}

    let index = 0

    let generation = 1

    const noop = () => null
    const styles = { actionCell: 'fixture-action-cell', oauthLogo: 'fixture-oauth-logo' }
    let refresh!: () => Promise<void>
    const list = mock<() => Promise<unknown>>()
    const details = mock(async (): Promise<PluginStoreResponse> => ({ ...listing, plugins: [] }))
    const getConfig = mock(async (_id: string) => ({ priority: '3' }))
    const beginPluginOperation = mock<() => (() => void) | undefined>(() => noop)
    const showNotification = mock()

    const scope = {
        React,
        apiClient: { getAuthGeneration: () => generation },
        pluginsApi: { list, getConfig },
        pluginStoreApi: { list: isManagement ? details : list },
        findPluginStoreUpdate,
        beginPluginOperation,
        getErrorMessage,
        isAbortError: sourceInitializer(storePage, 'isAbortError', {}),
        useTranslation: () => ({ i18n: { language: 'en' }, t }),
        useNavigate: () => mock(),
        useAuthStore: (selector: (state: unknown) => unknown) =>
            selector({
                apiBase: 'https://fixture.example',
                managementKey: 'fixture-key',
                connectionStatus: 'connected',
            }),
        useNotificationStore: () => ({ showNotification }),
        useConfigStore: () => mock(),
        useState: (initial: unknown) => {
            const name = names[index]
            ++index
            if (!(name in states)) {
                states[name] = typeof initial === 'function' ? (initial as () => unknown)() : initial
            }
            return [
                states[name],
                (next: unknown) => {
                    states[name] =
                        typeof next === 'function' ? (next as (current: unknown) => unknown)(states[name]) : next
                },
            ]
        },
        useRef: (initial: unknown) => ({ current: initial }),
        useEffect: noop,
        useEffectEvent: (work: unknown) => work,
        useLocation: () => ({ key: 'fixture', state: null }),
        useSyncExternalStore: () => false,
        subscribePluginOperations: noop,
        useHeaderRefresh: (handler: () => Promise<void>) => {
            refresh = handler
        },
        useCallback: (work: unknown) => work,
        useMemo: (work: () => unknown) => work(),
        Sheet,
        Card,
        Button: isManagement
            ? Button
            : ({ children, disabled }: { children: React.ReactNode; disabled?: boolean }) =>
                  React.createElement('button', { disabled }, children),
        Input: isManagement ? 'input' : noop,
        Modal: isManagement ? Modal : noop,
        Select: noop,
        ToggleSwitch,
        OAuthLoginAction,
        Badge: sourceCallback(managementPage, 'Badge', { React, styles }),
        PluginLogo: sourceCallback(managementPage, 'PluginLogo', {
            React,
            useState: React.useState,
            IconSlidersHorizontal,
        }),
        statusTone: sourceCallback(managementPage, 'statusTone', {}),
        pluginStatusKey: sourceCallback(managementPage, 'pluginStatusKey', {}),
        oauthEntryLabel: sourceCallback(managementPage, 'oauthEntryLabel', {}),
        getPluginLogo,
        IconDownload: noop,
        IconExternalLink: noop,
        IconGithub: noop,
        IconRefreshCw: noop,
        IconSearch: noop,
        IconSettings: noop,
        IconShield: noop,
        IconSlidersHorizontal: noop,
        EmptyState: ({
            title,
            description,
            action,
        }: {
            title: string
            description?: string
            action?: React.ReactNode
        }) => React.createElement('div', null, title, description, action),
        Link: noop,
        styles,
        configInput: sourceCallback(managementPage, 'configInput', {}),
        EMPTY_PLUGIN_STORE_ENTRIES: [],
        pluginTitle: sourceCallback(managementPage, 'pluginTitle', {}),
        supportsPluginVersionSelection,
        getPluginConfirmToken,
        // noinspection JSUnusedGlobalSymbols
        buildGitHubReleasesPageURL: () => '',
        isValidManualReleaseTag,
        normalizePluginVersion: (value: string) => value,
        getGitHubRepositorySlug,
        storeEntryKey: sourceInitializer(storePage, 'storeEntryKey', { pluginStoreEntryKey }),
        safePluginStoreLink,
        getPluginStoreDisplay,
        formatPluginVersion: sourceInitializer(storePage, 'formatPluginVersion', {
            normalizePluginVersion: (value: string) => value,
        }),
        isOfficialPlugin,
        isDefaultPluginStoreSource,
        buildRepositoryURL,
        resolvePluginAssetURL,
        safeExternalUrl,
        StoreLogo: noop,
    }

    const page = sourceCallback<() => ReactElement<React.PropsWithChildren>>(file, componentName, scope)
    page()
    Object.assign(states, values)
    generation = nextGeneration
    const render = () => {
        index = 0
        return page()
    }
    return {
        states,
        render,
        view: render(),
        list,
        details,
        getConfig,
        beginPluginOperation,
        showNotification,
        refresh: () => refresh(),
        changeGeneration: (next: number) => {
            generation = next
        },
    }
}

const oauthPlugin = {
    ...plugin,
    supports_oauth: true,
    oauth_provider_entries: [
        { identifier: 'claude', name: 'Portal <A>', logo: '/plugin-assets/claude.svg' },
        { identifier: 'gemini-cli', name: 'Portal <A>', logo: 'https://name:secret@assets.invalid/gemini.svg' },
    ],
}
const oauthList = {
    plugins_enabled: true,
    plugins_dir: 'fixtures',
    oauth_plugin_selection: true,
    plugins: [oauthPlugin],
    authGeneration: 1,
}
const selectedPortal = { id: oauthPlugin.id, provider: 'gemini-cli', authGeneration: 1, exact: true }

function portalButton(view: ReactElement<React.PropsWithChildren>, row: PluginEntry, portal: string) {
    const sheet = React.Children.toArray(view.props.children)
        .flatMap(child =>
            React.isValidElement<React.PropsWithChildren>(child) ? React.Children.toArray(child.props.children) : []
        )
        .find(
            (child): child is ReactElement<{ columns: SheetColumn<PluginEntry>[] }> =>
                React.isValidElement(child) && child.type === Sheet
        )
    const actions = sheet?.props.columns.find(column => column.key === 'actions')?.cell(row)
    let button: ReactElement<{ onClick: () => void }> | undefined
    if (React.isValidElement<React.PropsWithChildren>(actions)) {
        React.Children.forEach(actions.props.children, child => {
            if (React.isValidElement<{ onClick: () => void }>(child) && child.type === Button && child.key === portal) {
                button = child
            }
        })
    }
    return button!
}

for (const [language, login] of [
    ['en', 'Login'],
    ['ru', 'Войти'],
    ['zh-CN', '登录'],
    ['zh-TW', '登入'],
]) {
    test(`plugin OAuth renders distinct buttons and the selected accessible dialog (${language})`, async () => {
        const previous = i18n.language
        await i18n.changeLanguage(language)
        try {
            const page = renderPage(managementPage, { data: oauthList, status: 'ready' }, 1, i18n.getFixedT(language))
            const markup = renderToStaticMarkup(page.view)
            expect(markup).toContain('class="fixture-action-cell"')
            expect(markup).toContain(`${login} · Portal &lt;A&gt; (claude)`)
            expect(markup).toContain(`${login} · Portal &lt;A&gt; (gemini-cli)`)
            const images = markup.match(/<img\b[^>]*>/g) ?? []
            expect(images).toHaveLength(1)
            expect(images[0]).toContain('src="https://fixture.example/plugin-assets/claude.svg"')
            expect(images[0]).toContain('alt=""')
            expect(images[0]).toContain('referrerPolicy="no-referrer"')
            portalButton(page.view, oauthPlugin, 'gemini-cli').props.onClick()
            expect(page.states.oauthSelection).toEqual(selectedPortal)
            const dialog = renderToStaticMarkup(page.render())
            expect(dialog).toContain('role="dialog" aria-modal="true" aria-labelledby=')
            expect(dialog).toContain('fixture OAuth · Portal &lt;A&gt; (gemini-cli)')
            expect(dialog).toContain(`>${login}</span>`)
            expect(dialog).not.toContain('my-gcp-project')
        } finally {
            await i18n.changeLanguage(previous)
        }
    })
}

test('only declared HTTP(S) portal icons without URL credentials appear on the text buttons', () => {
    const logos = [
        { identifier: 'absolute', logo: 'https://assets.invalid/portal.svg' },
        { identifier: 'no-logo' },
        { identifier: 'protocol-relative', logo: '//assets.invalid/portal.svg' },
        { identifier: 'data', logo: 'data:image/svg+xml,synthetic' },
        { identifier: 'blob', logo: 'blob:https://assets.invalid/portal' },
        { identifier: 'invalid', logo: 'not-an-asset-url' },
        { identifier: 'scheme', logo: 'file:///fixture-portal.svg' },
    ]
    const row = { ...oauthPlugin, oauth_provider_entries: logos }
    const markup = renderToStaticMarkup(
        renderPage(
            managementPage,
            {
                data: { ...oauthList, plugins: [row] },
                status: 'ready',
            },
            1
        ).view
    )
    expect(markup.match(/<img\b[^>]*>/g)).toHaveLength(1)
    expect(markup).toContain('src="https://assets.invalid/portal.svg"')
    for (const { identifier } of logos) {
        expect(markup).toContain(`auth_login.login_button · ${identifier}`)
    }
})

test('plugin row and portal identify the dialog even when another plugin exposes the same portal', () => {
    const other = { ...oauthPlugin, id: 'other-plugin' }
    const page = renderPage(
        managementPage,
        {
            data: { ...oauthList, plugins: [oauthPlugin, other] },
            status: 'ready',
        },
        1
    )
    const first = portalButton(page.view, oauthPlugin, 'claude')
    first.props.onClick()
    expect(page.states.oauthSelection).toEqual({ ...selectedPortal, provider: 'claude' })
    portalButton(page.view, other, 'claude').props.onClick()
    expect(page.states.oauthSelection).toEqual({ ...selectedPortal, id: other.id, provider: 'claude' })
    expect(renderToStaticMarkup(page.render())).toContain(
        'other-plugin plugin_management.supports_oauth · Portal &lt;A&gt; (claude)'
    )
    page.changeGeneration(3)
    page.render()
    first.props.onClick()
    expect(page.states.oauthSelection).toBeNull()
    expect(renderToStaticMarkup(page.render())).not.toContain('role="dialog"')
})

for (const [cause, update] of [
    ['global disabled', { plugins_enabled: false }],
    ['plugin disabled', { plugins: [{ ...oauthPlugin, enabled: false, effective_enabled: false }] }],
    ['OAuth disabled', { plugins: [{ ...oauthPlugin, supports_oauth: false }] }],
    ['plugin deleted', { plugins: [{ ...oauthPlugin, id: 'other-plugin' }] }],
    [
        'portal removed',
        { plugins: [{ ...oauthPlugin, oauth_provider_entries: [oauthPlugin.oauth_provider_entries[0]] }] },
    ],
    ['exact selection removed', { oauth_plugin_selection: false }],
] as const) {
    test(`plugin OAuth drops the previous selection after ${cause}`, () => {
        const page = renderPage(managementPage, { data: oauthList, status: 'ready', oauthSelection: selectedPortal }, 1)
        expect(renderToStaticMarkup(page.view)).toContain('role="dialog"')
        page.states.data = { ...oauthList, ...update }
        expect(renderToStaticMarkup(page.render())).not.toContain('role="dialog"')
        expect(page.states.oauthSelection).toBeNull()
        page.states.data = oauthList
        expect(renderToStaticMarkup(page.render())).not.toContain('role="dialog"')
    })
}

for (const [status, code, message] of [
    [409, 'plugin_delete_requires_restart', 'plugin_management.delete_restart_required'],
    [503, 'plugin_runtime_sync_failed', 'plugin_management.delete_partial'],
] as const) {
    test(`publishes the live list after committed deletion returns ${status}`, async () => {
        const flow = management()
        const instance = (apiClient as unknown as { instance: AxiosInstance }).instance
        const adapter = instance.defaults.adapter
        const calls: string[] = []
        const live = {
            plugins_enabled: true,
            plugins_dir: 'fixtures',
            plugins:
                status === 409
                    ? [{ ...plugin, path: '', configured: false, enabled: false, effective_enabled: false }]
                    : [],
        }
        apiClient.setConfig({ apiBase: 'https://fixture.invalid', sessionToken: '' })
        instance.defaults.adapter = async config => {
            calls.push(`${config.method} ${config.url}`)
            if (config.method === 'delete' && config.url === '/plugins/fixture') {
                const receipt = {
                    mutation_id: config.headers['X-CPA-Mutation-ID'],
                    request_id: 'fixture',
                    outcome: 'partial',
                    confirmed_effect: true,
                    audit_available: true,
                    effects: [{ kind: 'plugin.deleted', target: 'plugin' }],
                }
                throw new AxiosError('synthetic post-commit failure', 'ERR_BAD_RESPONSE', config, undefined, {
                    config,
                    status,
                    statusText: code,
                    headers: { 'X-CPA-Mutation-Result': JSON.stringify(receipt) },
                    data: {
                        error: code,
                        file_deleted: true,
                        configured_removed: true,
                        restart_required: status === 409,
                    },
                })
            }
            if (config.method === 'get' && config.url === '/plugins') {
                return { config, status: 200, statusText: 'OK', headers: {}, data: live }
            }
            throw new Error(`Unexpected request ${config.method} ${config.url}`)
        }
        try {
            await sourceCallback<() => Promise<void>>(managementPage, 'handleDeletePlugin', {
                ...flow.scope,
                pluginsApi,
            })()
            expect(calls).toEqual(['delete /plugins/fixture', 'get /plugins'])
            expect(flow.publishPluginList).toHaveBeenCalledWith({
                ...live,
                plugins: live.plugins.map(entry => ({
                    ...entry,
                    oauth_provider_entries: [],
                })),
            })
            expect(flow.writes.setDeletePluginTarget).toHaveBeenCalledWith(null)
            expect(flow.writes.showNotification).toHaveBeenCalledWith(message, 'warning')
        } finally {
            instance.defaults.adapter = adapter
            apiClient.setConfig({ apiBase: '', sessionToken: '' })
        }
    })
}

for (const [outcome, errorCode] of [
    ['partial', 'runtime_sync_failed'],
    ['partial', 'plugin_install_finalize_failed'],
    ['uncertain', null],
] as const) {
    test(`refreshes the store after ${errorCode ?? outcome} installation without replaying the write`, async () => {
        const flow = store()
        const instance = (apiClient as unknown as { instance: AxiosInstance }).instance
        const adapter = instance.defaults.adapter
        const calls: string[] = []
        let id: string | undefined
        const receipt = () => ({
            mutation_id: id,
            request_id: 'fixture',
            outcome,
            audit_available: true,
            confirmed_effect: true,
            effects: [
                {
                    kind: errorCode === 'runtime_sync_failed' ? 'plugin.published' : 'configuration.persisted',
                    target: errorCode === 'runtime_sync_failed' ? 'plugin' : 'configuration',
                },
            ],
        })
        apiClient.setConfig({ apiBase: 'https://fixture.invalid', sessionToken: '' })
        instance.defaults.adapter = async config => {
            calls.push(`${config.method} ${config.url}`)
            if (config.method === 'post' && config.url?.startsWith('/plugin-store/fixture/install?')) {
                id = String(config.headers['X-CPA-Mutation-ID'])
                const headers = { 'X-CPA-Mutation-Result': JSON.stringify(receipt()) }
                if (errorCode) {
                    throw new AxiosError('synthetic post-commit failure', 'ERR_BAD_RESPONSE', config, undefined, {
                        config,
                        status: 503,
                        statusText: 'Unavailable',
                        headers,
                        data: { error: errorCode, restart_required: errorCode === 'plugin_install_finalize_failed' },
                    })
                }
                return { config, status: 200, statusText: 'OK', headers, data: { status: 'installed' } }
            }
            if (config.method === 'get') {
                const responses: Record<string, () => unknown> = {
                    '/plugin-store': () => listing,
                    [`/mutations/${id}`]: receipt,
                    '/plugins': () => ({ plugins: [plugin] }),
                }
                const data = responses[config.url ?? '']?.()
                if (data) {
                    return { config, status: 200, statusText: 'OK', headers: {}, data }
                }
            }
            throw new Error(`Unexpected request ${config.method} ${config.url}`)
        }
        try {
            const scope = { ...flow.scope, pluginStoreApi }
            const install = sourceCallback<(value: PluginStoreEntry, update: boolean) => Promise<void>>(
                storePage,
                'runInstall',
                {
                    ...scope,
                    loadStore: sourceCallback(storePage, 'loadStore', scope),
                }
            )
            await install(entry, true)
            expect(calls.filter(call => call.startsWith('post'))).toHaveLength(1)
            expect(calls.filter(call => call === 'get /plugin-store')).toHaveLength(1)
            expect(flow.writes.setData).toHaveBeenCalledWith(listing)
            expect(flow.writes.showNotification).toHaveBeenCalledWith(
                outcome === 'partial' ? 'plugin_store.install_partial' : expect.stringContaining(id!),
                'warning'
            )
            if (errorCode === 'plugin_install_finalize_failed') {
                expect(flow.writes.showNotification).toHaveBeenCalledWith(
                    'plugin_store.restart_required_notice',
                    'warning'
                )
            }
        } finally {
            instance.defaults.adapter = adapter
            apiClient.setConfig({ apiBase: '', sessionToken: '' })
        }
    })
}

test('store renders unknown values on a failed first read, real zero on success, and a marked stale list', () => {
    const failed = renderToStaticMarkup(
        renderPage(storePage, { data: null, loading: false, error: 'HTTP 502' }, 1).view
    )
    expect(failed).toContain('<strong>—</strong>')
    expect(failed).not.toContain('<strong>0</strong>')
    expect(failed).toContain('plugin_store.load_failed')
    expect(failed).toContain('common.retry')
    expect(failed).not.toContain('plugin_store.no_plugins')
    const empty = renderToStaticMarkup(
        renderPage(storePage, { data: { ...listing, plugins: [] }, loading: false }, 1).view
    )
    expect(empty).toContain('<strong>0</strong>')
    expect(empty).toContain('<strong>fixtures</strong>')
    expect(empty).toContain('plugin_store.no_plugins')
    const stale = renderToStaticMarkup(
        renderPage(storePage, { data: listing, loading: false, error: 'HTTP 429' }, 1).view
    )
    expect(stale).toContain('plugin_store.stale')
    expect(stale).toContain('Fixture')
    expect(stale).toContain('<button disabled="">plugin_store.update</button>')
})

test('store clears both filters locally and separates no matches from loading and a failed source', () => {
    const page = renderPage(
        storePage,
        { data: listing, filter: 'missing', statusFilter: 'notInstalled', loading: false },
        1
    )
    const markup = renderToStaticMarkup(page.view)
    expect(markup).toContain('plugin_store.no_matches')
    expect(markup).not.toContain('plugin_store.no_plugins')
    const action = React.Children.toArray(page.view.props.children).find(
        (child): child is ReactElement<{ action: ReactElement<{ onClick: () => void }> }> =>
            React.isValidElement<{ title: string }>(child) && child.props.title === 'plugin_store.no_matches'
    )!.props.action
    expect(renderToStaticMarkup(action)).toContain('usage_stats.clear_filters')
    page.states.error = 'offline'
    const stale = renderToStaticMarkup(page.render())
    expect(stale).toContain('plugin_store.stale')
    expect(stale).toContain('usage_stats.clear_filters')
    page.states.error = ''
    action.props.onClick()
    expect(page.states.filter).toBe('')
    expect(page.states.statusFilter).toBe('all')
    expect(renderToStaticMarkup(page.render())).toContain('Fixture')
    expect(page.list).not.toHaveBeenCalled()
    page.states.loading = true
    expect(renderToStaticMarkup(page.render())).toContain('common.loading')
    page.states.loading = false
    page.states.data = { ...listing, plugins: [], source_errors: [{ source_id: 'source', message: 'offline' }] }
    const failed = renderToStaticMarkup(page.render())
    expect(failed).toContain('offline')
    expect(failed).toContain('common.retry')
    expect(failed).not.toContain('plugin_store.no_plugins')
})

test('plugin configuration shows no editable controls until retry reads the stored values', async () => {
    const page = renderPage(managementPage, { editingPlugin: plugin, configReadState: 'loading' }, 1)
    const loading = renderToStaticMarkup(page.view)
    expect(loading).toContain('common.loading')
    expect(loading).not.toContain('type="number"')
    page.states.configReadState = 'error'
    page.states.configError = 'Fixture unavailable'
    const failed = page.render()
    const html = renderToStaticMarkup(failed)
    expect(html).toContain('Fixture unavailable')
    expect(html).not.toContain('type="number"')
    const dialog = React.Children.toArray(failed.props.children).find(
        (child): child is ReactElement<React.PropsWithChildren> =>
            React.isValidElement<{ open: boolean }>(child) && child.type === Modal && child.props.open
    )!
    const alert = React.Children.only(
        React.Children.toArray(dialog.props.children)[0]
    ) as ReactElement<React.PropsWithChildren>
    const retry = React.Children.toArray(alert.props.children).find(
        (child): child is ReactElement<{ onClick: () => Promise<void> }> =>
            React.isValidElement(child) && child.type === Button
    )!
    await retry.props.onClick()
    expect(page.getConfig).toHaveBeenCalledWith(plugin.id)
    expect(renderToStaticMarkup(page.render())).toContain('value="3"')
})

for (const file of [managementPage, storePage]) {
    test(`${file} leaves the busy notification to the header without starting another read`, async () => {
        const page = renderPage(file, {}, 1)
        page.beginPluginOperation.mockReturnValueOnce(undefined)
        await expect(page.refresh()).rejects.toThrow('plugin_store.operation_busy')
        expect(page.showNotification).not.toHaveBeenCalled()
        expect(page.list).not.toHaveBeenCalled()
    })

    test(`${file} header refresh rejects failed reads, preserves the page error and recovers`, async () => {
        const page = renderPage(file, {}, 1)
        page.list.mockRejectedValueOnce(new Error('Fixture read failure'))
        await expect(page.refresh()).rejects.toThrow('Fixture read failure')
        expect(renderToStaticMarkup(page.render())).toContain('Fixture read failure')
        page.list.mockResolvedValueOnce(file === storePage ? listing : oauthList)
        await page.refresh()
        expect(renderToStaticMarkup(page.render())).not.toContain('Fixture read failure')
        expect(page.list).toHaveBeenCalledTimes(2)
    })
}

test('a failed store lookup rejects the management refresh without discarding installed plugins', async () => {
    const page = renderPage(managementPage, {}, 1)
    page.list.mockResolvedValue(oauthList)
    page.details.mockRejectedValueOnce(new Error('updates unavailable'))
    await expect(page.refresh()).rejects.toThrow('updates unavailable')
    const html = renderToStaticMarkup(page.render())
    expect(html).toContain('updates unavailable')
    expect(html).toContain('fixture-action-cell')
    await page.refresh()
    expect(renderToStaticMarkup(page.render())).not.toContain('updates unavailable')
    expect(page.details).toHaveBeenCalledTimes(2)
})

test('the store header distinguishes cancellation, invalid listings and a partial source response', async () => {
    const page = renderPage(storePage, { data: listing, loading: false }, 1)
    page.list.mockRejectedValueOnce(new DOMException('Cancelled', 'AbortError'))
    await expect(page.refresh()).rejects.toMatchObject({ name: 'AbortError' })
    expect(page.states.error).toBe('')
    page.list.mockResolvedValueOnce({})
    await expect(page.refresh()).rejects.toThrow('plugin_store.load_failed')
    page.list.mockResolvedValueOnce({ ...listing, source_errors: [{ source_id: 'other', message: 'offline' }] })
    await expect(page.refresh()).rejects.toThrow('plugin_store.source_errors_title')
    const html = renderToStaticMarkup(page.render())
    expect(html).toContain('Fixture')
    expect(html).toContain('offline')
})

describe('plugin management connection ownership', () => {
    for (const action of mutationActions) {
        test(`${action} publishes its current successful result`, async () => {
            const flow = management()
            await mutate(flow, action)
            expect(flow.request).toHaveBeenCalledTimes(1)
            if (action === 'handleDeletePlugin') {
                expect(flow.publishPluginList).toHaveBeenCalledWith(expect.objectContaining({ plugins: [] }))
            } else {
                expect(flow.scope.confirmPluginRuntime).toHaveBeenCalledTimes(1)
            }
            expect(flow.writes.showNotification).toHaveBeenCalledWith(
                action === 'handleDeletePlugin' ? 'plugin_management.delete_success' : 'plugin_management.save_success',
                'success'
            )
            if (action === 'handleSaveConfig') {
                expect(flow.request).toHaveBeenCalledWith(plugin.id, '{"enabled":false}', expect.any(Function))
            }
        })
        test(`${action} still exposes a current failure`, async () => {
            const flow = management(
                mock(async () => {
                    throw new Error('Fixture mutation failed')
                })
            )
            await mutate(flow, action)
            expect(flow.publishPluginList).not.toHaveBeenCalled()
            if (action === 'handleSaveConfig') {
                expect(flow.writes.setConfigError).toHaveBeenLastCalledWith('Fixture mutation failed')
            } else {
                expect(flow.writes.showNotification).toHaveBeenCalledWith(
                    expect.stringContaining('Fixture mutation failed'),
                    'error'
                )
            }
        })
        for (const generation of [2, 3]) {
            test(`${action} refuses an old confirmation at generation ${generation}`, async () => {
                const flow = management()
                flow.change(generation)
                await mutate(flow, action)
                expect(flow.request).not.toHaveBeenCalled()
                flow.expectNoWrites()
            })
            for (const success of [true, false]) {
                test(`${action} skips stale ${success ? 'success' : 'failure'} from gen ${generation}`, async () => {
                    const response = Promise.withResolvers<{ restart_required: boolean }>()
                    const flow = management(mock(() => response.promise))
                    const pending = mutate(flow, action)
                    flow.change(generation)
                    flow.clearWrites()
                    if (success) {
                        response.resolve({ restart_required: true })
                    } else {
                        response.reject(new Error('Old fixture mutation failed'))
                    }
                    await pending
                    flow.expectNoWrites()
                    expect(flow.publishPluginList).not.toHaveBeenCalled()
                })
            }
        }
        test(`${action} does not announce results after unmount`, async () => {
            const response = Promise.withResolvers<{ restart_required: boolean }>()
            const flow = management(mock(() => response.promise))
            const pending = mutate(flow, action)
            flow.scope.mountedRef.current = false
            flow.clearWrites()
            response.resolve({ restart_required: true })
            await pending
            flow.expectNoWrites()
            expect(flow.publishPluginList).not.toHaveBeenCalled()
        })
    }

    for (const name of ['openConfig', 'closeConfig', 'closeDelete']) {
        test(`${name} cannot change a new connection's selection`, () => {
            const flow = management()
            const callback = sourceCallback<(item: PluginEntry) => void>(managementPage, name, flow.scope)
            flow.change(3)
            callback(plugin)
            flow.expectNoWrites()
        })
    }

    test('a plugin list error stays distinct from a confirmed empty and disabled list', () => {
        const failure = renderToStaticMarkup(
            renderPage(
                managementPage,
                {
                    data: null,
                    status: 'error',
                    error: 'plugin_config_encode_failed',
                },
                1
            ).view
        )
        expect(failure).toContain('role="alert"')
        expect(failure).toContain('plugin_config_encode_failed')
        expect(failure).not.toContain('plugin_management.global_disabled_title')
        expect(failure).not.toContain('plugin_management.empty_title')
        expect(failure).not.toContain('<strong>common.no</strong>')
        expect(failure).not.toContain('<strong>0</strong>')
        expect(failure).not.toContain('plugin_management.search_placeholder')

        const failedRefresh = renderToStaticMarkup(
            renderPage(
                managementPage,
                {
                    data: { plugins_enabled: false, plugins_dir: 'fixtures', plugins: [], authGeneration: 1 },
                    status: 'error',
                    error: 'synthetic refresh error',
                },
                1
            ).view
        )
        expect(failedRefresh).toContain('role="alert"')
        expect(failedRefresh).toContain('synthetic refresh error')
        expect(failedRefresh).not.toContain('plugin_management.global_disabled_title')
        expect(failedRefresh).not.toContain('<strong>common.no</strong>')
        expect(failedRefresh).not.toContain('<strong>0</strong>')

        const empty = renderToStaticMarkup(
            renderPage(
                managementPage,
                {
                    data: { plugins_enabled: false, plugins_dir: 'fixtures', plugins: [], authGeneration: 1 },
                    status: 'empty',
                },
                1
            ).view
        )
        expect(empty).toContain('plugin_management.global_disabled_title')
        expect(empty).toContain('plugin_management.empty_title')
        expect(empty).toContain('<strong>common.no</strong>')
        expect(empty).toContain('<strong>fixtures</strong>')
        expect(empty).toContain('<strong>0</strong>')
        expect(empty).not.toContain('role="alert"')
    })

    test('a new connection discards config and delete selections and mutation busy state before commit', () => {
        const { states } = renderPage(managementPage, {
            configReadState: 'ready',
            editingPlugin: plugin,
            deletePluginTarget: plugin,
            configDraft: { old: '{}' },
            configError: 'Old error',
            savingConfig: true,
            savingPluginID: plugin.id,
            deletingPluginID: plugin.id,
            oauthSelection: { id: plugin.id, authGeneration: 1 },
            data: { ...listing, authGeneration: 1 },
            storeLogos: { entries: [entry] },
        })
        for (const name of [
            'editingPlugin',
            'deletePluginTarget',
            'savingPluginID',
            'deletingPluginID',
            'oauthSelection',
            'data',
            'storeLogos',
        ]) {
            expect(states[name]).toBeNull()
        }
        expect(states.configDraft).toEqual({})
        expect(states.configError).toBeNull()
        expect(states.savingConfig).toBe(false)
    })
})

describe('plugin store connection ownership', () => {
    for (const release of [false, true]) {
        const name = release ? 'release versions' : 'store list'
        test(`${name} publishes the current result`, async () => {
            const flow = store()
            await readStore(flow, release)
            expect(release ? flow.releases : flow.list).toHaveBeenCalledTimes(1)
            expect(release ? flow.writes.setReleaseVersions : flow.writes.setData).toHaveBeenLastCalledWith(
                release ? releaseVersions : listing
            )
            expect(release ? flow.writes.setReleaseVersionsLoading : flow.writes.setLoading).toHaveBeenLastCalledWith(
                false
            )
        })
        test(`${name} refuses a retained callback before sending`, async () => {
            const flow = store()
            flow.change(3)
            await readStore(flow, release)
            expect(release ? flow.releases : flow.list).not.toHaveBeenCalled()
            flow.expectNoWrites()
        })
        for (const staleCause of ['connection', 'ABA', 'abort', 'unmount']) {
            for (const success of [true, false]) {
                test(`${name} ignores its old ${success ? 'success' : 'failure'} after ${staleCause}`, async () => {
                    const flow = store()
                    const response = Promise.withResolvers<never>()
                    const request = release ? flow.releases : flow.list
                    request.mockImplementation(() => response.promise)
                    const pending = readStore(flow, release)
                    const controller = (release ? flow.scope.releaseAbortRef : flow.scope.loadAbortRef).current
                    expect(controller).toBeInstanceOf(AbortController)
                    expect(request).toHaveBeenCalledTimes(1)
                    if (staleCause === 'abort') {
                        controller!.abort()
                    } else if (staleCause === 'unmount') {
                        flow.scope.mountedRef.current = false
                    } else {
                        flow.change(staleCause === 'ABA' ? 3 : 2)
                    }
                    flow.clearWrites()
                    if (success) {
                        response.resolve((release ? [] : listing) as never)
                    } else {
                        response.reject(new Error('Old fixture read failed'))
                    }
                    await pending
                    flow.expectNoWrites()
                })
            }
        }
    }
})

describe('plugin installation connection ownership', () => {
    test('install keeps source/version, verifies configured and runtime data, and announces success', async () => {
        const flow = store()
        await flow.runInstall(entry, true, 'v1.0.0')
        expect(flow.install).toHaveBeenCalledWith(
            entry.id,
            { sourceId: entry.source_id, version: 'v1.0.0' },
            expect.objectContaining({ signal: expect.any(AbortSignal) })
        )
        expect(flow.poll).toHaveBeenCalledTimes(2)
        const matchesInstall = flow.poll.mock.calls[0][2]
        expect(matchesInstall({ ...entry, installed_version: '0.9.0' })).toBe(false)
        expect(flow.writes.clearConfigCache).toHaveBeenCalledTimes(1)
        expect(flow.writes.notifyPluginResourcesChanged).toHaveBeenCalledTimes(1)
        expect(flow.writes.showNotification).toHaveBeenCalledWith('plugin_store.update_success', 'success')
        expect(flow.writes.setInstallingKey).toHaveBeenLastCalledWith('')
    })

    for (const [field, changed] of [
        ['installed version', { installed_version: 'v0.9.0' }],
        ['source URL', { source_url: 'https://alternate.invalid/' }],
    ] as const) {
        test(`rejects an update reviewed before the ${field} changed`, async () => {
            const flow = store()
            await expect(flow.runInstall({ ...entry, ...changed }, true)).rejects.toThrow(
                'plugin_store.update_unavailable'
            )
            expect(flow.install).not.toHaveBeenCalled()
            expect(flow.poll).not.toHaveBeenCalled()
            expect(flow.writes.showNotification).toHaveBeenLastCalledWith('plugin_store.update_unavailable', 'warning')
        })
    }

    test('an old install callback cannot send or abort a new installation', async () => {
        const flow = store()
        const newer = new AbortController()
        flow.scope.installAbortRef.current = newer
        flow.change(3)
        await flow.runInstall(entry, false)
        expect(flow.install).not.toHaveBeenCalled()
        expect(newer.signal.aborted).toBe(false)
        flow.expectNoWrites()
    })

    for (const [phase, polls] of [
        ['install', 0],
        ['configuration poll', 1],
        ['runtime poll', 2],
    ] as const) {
        for (const success of [true, false]) {
            test(`ignores an old ${success ? 'success' : 'failure'} in ${phase}`, async () => {
                const flow = store()
                const response = Promise.withResolvers<never>()
                const ready = Promise.withResolvers<void>()
                const wait = () => {
                    ready.resolve()
                    return response.promise
                }
                if (phase === 'install') {
                    flow.install.mockImplementation(wait)
                } else if (phase === 'configuration poll') {
                    flow.poll.mockImplementationOnce(wait)
                } else {
                    flow.poll
                        .mockImplementationOnce(async () => ({
                            response: listing,
                            plugin: entry,
                            timedOut: false,
                        }))
                        .mockImplementationOnce(wait)
                }
                const pending = flow.runInstall(entry, false)
                await ready.promise
                flow.change(3)
                flow.clearWrites()
                if (success) {
                    response.resolve(
                        (phase === 'install'
                            ? installResult
                            : { response: listing, plugin: entry, timedOut: false }) as never
                    )
                } else {
                    response.reject(new Error('Old fixture install failed'))
                }
                await pending
                flow.expectNoWrites()
                expect(flow.poll).toHaveBeenCalledTimes(polls)
            })
        }
    }

    for (const [result, notice] of [
        ['pending', 'plugin_store.status_pending'],
        ['restart', 'plugin_store.restart_required_notice'],
        ['disabled', 'plugin_store.global_disabled_hint'],
        ['restart error', 'plugin_store.restart_required_notice'],
    ] as const) {
        test(`current installation preserves its ${result} notice`, async () => {
            const flow = store()
            if (result === 'pending' || result === 'disabled') {
                flow.poll.mockResolvedValue({
                    response: result === 'pending' ? listing : { ...listing, plugins_enabled: false },
                    plugin: entry,
                    timedOut: result === 'pending',
                })
            } else if (result === 'restart') {
                flow.install.mockResolvedValue({ ...installResult, restart_required: true })
            } else {
                flow.install.mockRejectedValue({ details: { restart_required: true } })
            }
            await flow.runInstall(entry, false)
            expect(flow.writes.showNotification).toHaveBeenCalledWith(notice, 'warning')
            expect(flow.writes.setInstallingKey).toHaveBeenLastCalledWith('')
            expect(flow.writes.notifyPluginResourcesChanged).not.toHaveBeenCalled()
        })
    }

    test('current installation failures still reject and display their error', async () => {
        const flow = store()
        flow.install.mockRejectedValue(new Error('Fixture install failed'))
        await expect(flow.runInstall(entry, false)).rejects.toThrow('Fixture install failed')
        expect(flow.writes.showNotification).toHaveBeenCalledWith('Fixture install failed', 'error')
        expect(flow.writes.setInstallingKey).toHaveBeenLastCalledWith('')
    })

    for (const name of [
        'openInstallOptions',
        'closeInstallOptions',
        'closeGate',
        'confirmInstallOptions',
        'confirmGate',
    ]) {
        test(`${name} cannot reuse an old connection's installation selection`, async () => {
            const flow = store()
            const callback = sourceInitializer<(item?: PluginStoreEntry) => void | Promise<void>>(
                storePage,
                name,
                flow.scope
            )
            flow.change(3)
            await callback(entry)
            expect(flow.install).not.toHaveBeenCalled()
            expect(flow.releases).not.toHaveBeenCalled()
            flow.expectNoWrites()
        })
    }

    for (const name of ['confirmInstallOptions', 'confirmGate']) {
        test(`${name} does not clear the new connection's selection after its old installation resolves`, async () => {
            const flow = store()
            const response = Promise.withResolvers<typeof installResult>()
            flow.install.mockImplementation(() => response.promise)
            const pending = sourceInitializer<() => Promise<void>>(storePage, name, flow.scope)()
            flow.change(3)
            flow.clearWrites()
            response.resolve(installResult)
            await pending
            flow.expectNoWrites()
        })
    }

    test('the install owner passes its generation to both polling calls', async () => {
        const flow = store()
        await flow.runInstall(entry, false)
        expect((flow.poll.mock.calls as unknown[][]).map(args => args[6])).toEqual([1, 1])
    })

    test('a new connection discards store results, selected versions, confirmation progress and busy state', () => {
        const { states } = renderPage(storePage, {
            data: listing,
            error: 'Old error',
            installingKey: entry.store_id,
            installEntry: entry,
            installVersion: 'v9.9.9',
            releaseVersions: [{ tagName: 'v9.9.9' }],
            releaseVersionsError: 'Old release error',
            releaseVersionsLoading: true,
            gateEntry: entry,
            gateStep: 3,
            gateTyped: 'old fixture',
            gateRequestedVersion: 'v9.9.9',
            restartRequiredKeys: [entry.store_id],
        })
        expect(states.data).toBeNull()
        expect(states.installEntry).toBeNull()
        expect(states.gateEntry).toBeNull()
        for (const name of [
            'error',
            'installingKey',
            'installVersion',
            'releaseVersionsError',
            'gateTyped',
            'gateRequestedVersion',
        ]) {
            expect(states[name]).toBe('')
        }
        expect(states.releaseVersions).toEqual([])
        expect(states.restartRequiredKeys).toEqual([])
        expect(states.releaseVersionsLoading).toBe(false)
        expect(states.gateStep).toBe(1)
    })
})

describe('plugin install polling connection ownership', () => {
    test('each store read uses the remaining polling budget', async () => {
        let now = 1000
        const budgets: Array<number | undefined> = []
        const controller = new AbortController()
        const callback = sourceCallback<
            (
                id: string,
                source: string,
                predicate: (item: PluginStoreEntry) => boolean,
                timeout?: number,
                interval?: number,
                signal?: AbortSignal
            ) => Promise<{ timedOut: boolean; plugin: PluginStoreEntry | null }>
        >(pollingFile, 'waitForPluginStoreState', {
            apiClient: { getAuthGeneration: () => 1 },
            pluginStoreApi: {
                list: async (config: { signal?: AbortSignal; timeout?: number }) => {
                    expect(config.signal).toBe(controller.signal)
                    budgets.push(config.timeout)
                    now += 1000
                    return { ...listing, plugins: [{ ...entry, registered: budgets.length > 1 }] }
                },
            },
            Date: { now: () => now },
            wait: async (duration: number) => {
                now += duration
            },
            throwIfAborted: () => {},
            abortError: () => new DOMException('aborted', 'AbortError'),
            PLUGIN_STATE_TIMEOUT_MS: 15000,
            PLUGIN_STATE_INTERVAL_MS: 500,
        })
        const result = await callback(
            entry.id,
            entry.source_id,
            item => item.registered,
            undefined,
            undefined,
            controller.signal
        )
        expect(budgets).toEqual([15000, 13500])
        expect(result.timedOut).toBe(false)
        expect(result.plugin?.registered).toBe(true)

        budgets.length = 0
        const expired = await callback(entry.id, entry.source_id, item => item.registered, 1500, 500, controller.signal)
        expect(budgets).toEqual([1500])
        expect(expired.timedOut).toBe(true)
        expect(expired.plugin?.registered).toBe(false)
    })
    test('current matched state is returned without another request', async () => {
        const flow = polling()
        const predicate = mock(() => true)
        const result = await flow.callback(entry.id, entry.source_id, predicate)
        expect(result.plugin).toEqual(entry)
        expect(result.timedOut).toBe(false)
        expect(flow.list).toHaveBeenCalledTimes(1)
    })
    test('current unmatched state keeps the actual timeout result', async () => {
        const flow = polling()
        const result = await flow.callback(entry.id, entry.source_id, () => false, 0)
        expect(result.timedOut).toBe(true)
        expect(flow.list).toHaveBeenCalledTimes(1)
    })
    test('a supplied old install generation is rejected before requesting another server', async () => {
        const flow = polling()
        flow.change()
        await expect(
            flow.callback(entry.id, entry.source_id, () => true, undefined, undefined, undefined, 1)
        ).rejects.toMatchObject({ name: 'AbortError' })
        expect(flow.list).not.toHaveBeenCalled()
    })
    test('the first old response never reaches the completion predicate', async () => {
        const flow = polling()
        const response = Promise.withResolvers<PluginStoreResponse>()
        flow.list.mockImplementation(() => response.promise)
        const predicate = mock(() => true)
        const pending = flow.callback(entry.id, entry.source_id, predicate)
        flow.change()
        response.resolve(listing)
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
        expect(predicate).not.toHaveBeenCalled()
        expect(flow.list).toHaveBeenCalledTimes(1)
    })
    test('a generation change during the wait never requests a list from the new connection', async () => {
        const flow = polling()
        flow.list
            .mockImplementationOnce(async () => listing)
            .mockImplementation(async () => {
                throw new Error('New connection list was requested')
            })
        const pending = flow.callback(entry.id, entry.source_id, () => false)
        await flow.timerReady.promise
        flow.change()
        flow.scheduled[0]()
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
        expect(flow.list).toHaveBeenCalledTimes(1)
    })
    test('explicit cancellation before the first request remains effective', async () => {
        const flow = polling()
        const controller = new AbortController()
        controller.abort()
        await expect(
            flow.callback(entry.id, entry.source_id, () => true, undefined, undefined, controller.signal)
        ).rejects.toMatchObject({ name: 'AbortError' })
        expect(flow.list).not.toHaveBeenCalled()
    })
})

for (const page of [managementPage, storePage]) {
    test(`${page} subscribes to the actual authentication generation`, () => {
        const apiClient = { getAuthGeneration: () => 3 }
        const useAuthStore = mock((select: () => unknown) => select())
        expect(sourceInitializer<number>(page, 'authGeneration', { apiClient, useAuthStore })).toBe(3)
        expect(useAuthStore).toHaveBeenCalledTimes(1)
    })
    test(`${page} cleanup invalidates the mounted owner and connection-owned requests`, () => {
        const current = context()
        const loadAbortRef = { current: new AbortController() }
        const installAbortRef = { current: new AbortController() }
        const releaseAbortRef = { current: new AbortController() }
        const effect = sourceCallback<() => () => void>(
            page,
            'useEffect',
            {
                ...current.scope,
                loadAbortRef,
                installAbortRef,
                releaseAbortRef,
            },
            'mountedRef.current = true'
        )
        const cleanup = effect()
        expect(current.scope.mountedRef.current).toBe(true)
        cleanup()
        expect(current.scope.mountedRef.current).toBe(false)
        if (page === storePage) {
            expect(installAbortRef.current.signal.aborted).toBe(false)
            for (const ref of [loadAbortRef, releaseAbortRef]) {
                expect(ref.current.signal.aborted).toBe(true)
            }
        }
    })
    test(`${page} owns callbacks with the authentication generation and mounted lifetime`, () => {
        const current = context()
        const isCurrent = sourceCallback<() => boolean>(page, 'isCurrentConnection', current.scope)
        expect(isCurrent()).toBe(true)
        current.change(3)
        expect(isCurrent()).toBe(false)
        current.change(1)
        current.scope.mountedRef.current = false
        expect(isCurrent()).toBe(false)
    })
}

test('store aborts an outstanding install only when its connection is replaced', () => {
    const current = context()
    const installAbortRef = { current: new AbortController() }
    const setup = sourceCallback<() => () => void>(
        storePage,
        'useEffect',
        {
            ...current.scope,
            installAbortRef,
            loadAbortRef: { current: null },
            releaseAbortRef: { current: null },
        },
        'mountedRef.current = true'
    )
    const cleanup = setup()
    current.change(2)
    cleanup()
    expect(installAbortRef.current.signal.aborted).toBe(true)
})

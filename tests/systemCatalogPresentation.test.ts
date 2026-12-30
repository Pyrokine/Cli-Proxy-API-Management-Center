import { Button } from '@/components/ui/Button'
import { IconCopy } from '@/components/ui/icons'
import { translations } from '@/i18n/locales'
import {
    type ModelCatalogRefreshMeta,
    type ModelCatalogRefreshResult,
    type ModelCatalogSource,
    readCatalogRefreshResults,
} from '@/services/api/modelCatalog'
import { getErrorMessage } from '@/utils/helpers'
import { compareLooseSemver, parseLooseSemver } from '@/utils/looseSemver'
import { filterProviderDiscoveryModels } from '@/utils/providerModels'
import { redactSensitiveText } from '@/utils/redaction'
import { safeExternalUrl } from '@/utils/validation'
import { describe, expect, mock, test } from 'bun:test'
import { createInstance } from 'i18next'
import React, { type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { compile } from 'sass'
import ts from 'typescript'
import { sourceCallback, sourceExpression, sourceInitializer } from './sourceCallbacks'

const file = 'pages/SystemPage.tsx'
const noop = () => {}
const styles = new Proxy<Record<string, string>>({}, { get: (_target, key) => String(key) })
const diagnostic = 'catalog request failed: GET https://catalog.invalid/models.json?api_key=fixture-secret <timeout>'
const meta: ModelCatalogRefreshMeta = {
    source: 'embed',
    sources: ['https://catalog.invalid/models.json'],
    interval_hours: 3,
    last_refresh_at: '',
    next_refresh_at: '',
    last_error: diagnostic,
}
const languages = [
    [
        'en',
        'Panel Version',
        'Server Version',
        'Unable to load catalog refresh status',
        'Upstream refresh failed',
        'Latest compatible version',
        'Published at',
    ],
    [
        'ru',
        'Версия панели',
        'Версия сервера',
        'Не удалось загрузить состояние обновления каталога',
        'Не удалось обновить каталог с источника',
        'Последняя совместимая версия',
        'Дата публикации',
    ],
    ['zh-CN', '面板版本', '服务端版本', '无法读取目录刷新状态', '上游刷新失败', '最新兼容版本', '线上发布时间'],
    [
        'zh-TW',
        '面板版本',
        '伺服器端版本',
        '無法讀取目錄重新整理狀態',
        '上游重新整理失敗',
        '最新相容版本',
        '線上發布時間',
    ],
] as const
const compareVersions = sourceInitializer(file, 'compareVersions', { parseLooseSemver, compareLooseSemver })

function errorMarkup(left: string, scope: Record<string, unknown>) {
    return renderToStaticMarkup(
        sourceExpression<ReactElement | null>(
            file,
            (node, tree) => ts.isBinaryExpression(node) && node.left.getText(tree) === left,
            {
                React,
                styles,
                redactSensitiveText,
                ...scope,
            }
        )
    )
}

function expectLocalizedError(html: string, message: string) {
    expect(html).toContain(`<summary>${message}</summary>`)
    expect(html).toContain('<details class="catalogErrorDetails">')
    expect(html).not.toContain(' open')
    expect(html).toContain('[REDACTED]')
    expect(html).toContain('&lt;timeout&gt;')
    expect(html).not.toContain('fixture-secret')
    expect(html.replace(/<pre>[\s\S]*?<\/pre>/g, '')).not.toContain('catalog request failed')
}

for (const [
    language,
    panelLabel,
    serverLabel,
    metaFailed,
    refreshFailed,
    compatibleLabel,
    publishedLabel,
] of languages) {
    describe(`system catalog presentation (${language})`, () => {
        const instance = createInstance()
        const ready = instance.init({
            lng: language,
            fallbackLng: false,
            resources: {
                [language]: {
                    translation: translations[language],
                },
            },
        })
        const t = instance.t.bind(instance)

        test('R-162 and R-419 identify the versions and keep the online release beside compatibility', async () => {
            await ready
            const auth = { serverVersion: 'v8.0.23-aug.5' }
            const appVersion = sourceInitializer<string>(file, 'appVersion', { __APP_VERSION__: 'v1.26.0-aug.5', t })
            const apiVersion = sourceInitializer<string>(file, 'apiVersion', { auth, t })
            const remotePanel = {
                version: 'v1.26.0-aug.8',
                publishedAt: '2026-11-23T12:00:00Z',
                checkedAt: 1795521600000,
            }
            const remoteServer = {
                ...remotePanel,
                version: 'v8.0.23-aug.6',
                publishedAt: '2026-11-22T09:00:00Z',
            }
            const recommendation = { tag_name: 'v1.26.0-aug.7' }
            const releaseStatus = sourceInitializer(file, 'releaseStatus', { t, compareVersions })
            const renderTile = (
                key: string,
                panelCheck?: typeof remotePanel & {
                    compatibleRelease?: typeof recommendation | null
                }
            ) =>
                renderToStaticMarkup(
                    sourceExpression<ReactElement>(
                        file,
                        (node, tree) =>
                            ts.isJsxElement(node) &&
                            node.openingElement.getText(tree) ===
                                // language=TEXT format=false
                                '<div className={styles.infoTile}>' &&
                            node.getText(tree).includes(`t('${key}')`),
                        {
                            React,
                            styles,
                            t,
                            Button,
                            appVersion,
                            apiVersion,
                            releaseStatus,
                            panelCheck,
                            compatiblePanel: sourceInitializer(file, 'compatiblePanel', { panelCheck }),
                            handleVersionCheck: noop,
                            setVersionHistoryTarget: noop,
                            checkingVersion: {},
                            authGeneration: 1,
                            auth: { connectionStatus: 'connected' },
                            displayedServerIdentity: null,
                            serverIdentityError: null,
                            panelBuildTime: '-',
                            serverBuildTime: '-',
                            cpaCheck: remoteServer,
                            requiredPanelVersion: '-',
                            formatDateTime: String,
                            i18n: { language },
                        }
                    )
                )
            for (const [key, label, value, otherValue] of [
                ['footer.version', panelLabel, appVersion, apiVersion],
                ['footer.api_version', serverLabel, apiVersion, appVersion],
            ]) {
                const html = renderTile(key)
                expect(html).toContain(`<div class="tileLabel">${label}</div>`)
                expect(html).toContain(`<div class="tileValue">${value}</div>`)
                expect(html).not.toContain(otherValue)
            }
            expect(renderTile('footer.api_version')).toContain(
                `${publishedLabel}</span><span class="metaValue">${remoteServer.publishedAt}</span>`
            )
            for (const compatibleRelease of [recommendation, { tag_name: remotePanel.version }, null, undefined]) {
                const html = renderTile('footer.version', { ...remotePanel, compatibleRelease })
                expect(html).toContain(
                    `${t('system_info.latest_remote')}</span><span class="metaValue">${remotePanel.version}</span>`
                )
                expect(html).toContain(
                    `${publishedLabel}</span><span class="metaValue">${remotePanel.publishedAt}</span>`
                )
                if (compatibleRelease === recommendation) {
                    expect(html).toContain(
                        `${compatibleLabel}</span><span class="metaValue">${recommendation.tag_name}</span>`
                    )
                } else {
                    expect(html).not.toContain(compatibleLabel)
                }
                expect(html.includes(t('system_info.no_compatible_panel_release'))).toBe(compatibleRelease === null)
            }
            expect(sourceInitializer<string>(file, 'appVersion', { __APP_VERSION__: '', t })).toBe(
                t('system_info.version_unknown')
            )
            expect(sourceInitializer<string>(file, 'apiVersion', { auth: {}, t })).toBe(
                t('system_info.version_unknown')
            )
        })

        test('shows scheduled checks and the two install settings independently', async () => {
            await ready
            const renderSettings = (
                autoCheckUpdateEnabled: boolean | null,
                panel: boolean | null,
                server: boolean | null
            ) => {
                const updateSetting = sourceInitializer(file, 'updateSetting', { t, autoCheckUpdateEnabled })
                const section = sourceExpression<ReactElement>(
                    file,
                    (node, tree) =>
                        ts.isJsxElement(node) && node.openingElement.getText(tree).includes('styles.autoUpdateSection'),
                    {
                        React,
                        styles,
                        t,
                        updateSetting,
                        Link: 'a',
                        autoCheckUpdateEnabled,
                        autoUpdatePanelEnabled: panel,
                        autoUpdateCPAEnabled: server,
                        autoCheckIntervalLabel: '180',
                    }
                )
                return renderToStaticMarkup(section)
            }
            const enabled = renderSettings(true, true, false)
            expect(enabled).toContain('/config?field=rmAutoCheckUpdate')
            expect(enabled).toContain(t('system_info.auto_update_config_link'))
            const values = (html: string) =>
                Array.from(html.matchAll(/class="autoUpdateSummaryValue">([^<]*)</g), item => item[1])
            expect(values(enabled)).toEqual([t('common.enabled'), t('common.enabled'), t('common.disabled'), '180'])
            expect(values(renderSettings(false, false, true))).toEqual([
                t('common.disabled'),
                t('common.disabled'),
                t('system_info.auto_install_paused'),
                '180',
            ])
            expect(values(renderSettings(null, null, null)).slice(0, 3)).toEqual(
                Array(3).fill(t('system_info.auto_update_unknown'))
            )
            expect(enabled).not.toContain('system_info.')
        })

        test('R-523 localizes metadata failures, upstream errors and recovery', async () => {
            await ready
            let failure: string | null = null
            let currentMeta: ModelCatalogRefreshMeta | null = null
            let fail = true
            const fetch = sourceCallback<(isCurrent: () => boolean) => Promise<void>>(file, 'fetchCatalogMeta', {
                modelCatalogApi: {
                    getMeta: async () => {
                        if (fail) {
                            throw new Error(diagnostic)
                        }

                        return meta
                    },
                },
                getErrorMessage,
                setCatalogMeta: (value: ModelCatalogRefreshMeta) => {
                    currentMeta = value
                },
                setCatalogMetaError: (value: string | null) => {
                    failure = value
                },
            })
            await fetch(() => true)
            expect<string | null>(failure).toBe(diagnostic)
            const failed = errorMarkup('catalogMetaError', { catalogMetaError: failure, t })
            expectLocalizedError(failed, metaFailed)
            expect(failed).toContain('role="alert"')
            fail = false
            await fetch(() => true)
            expect<string | null>(failure).toBeNull()
            expect<ModelCatalogRefreshMeta | null>(currentMeta).toBe(meta)
            expectLocalizedError(errorMarkup('catalogMeta.last_error', { catalogMeta: currentMeta, t }), refreshFailed)
            expect(errorMarkup('catalogMetaError', { catalogMetaError: failure, t })).toBe('')
            expect(errorMarkup('catalogMeta.last_error', { catalogMeta: { ...meta, last_error: '' }, t })).toBe('')
        })

        test('R-523 manual refresh notifications use only the selected language', async () => {
            await ready
            for (const fail of [true, false]) {
                let failure: string | null = null
                const notices: unknown[][] = []
                const persistent: unknown[][] = []
                const loading: boolean[] = []
                const diagnostics: unknown[][] = []
                let readbacks = 0
                const fetchRuntimeModels = mock(async () => {})
                const setCatalogRefreshResults = mock()
                const setCatalogMetaError = (value: string | null) => {
                    failure = value
                }
                const fetchCatalogMeta = sourceCallback<(isCurrent: () => boolean) => Promise<void>>(
                    file,
                    'fetchCatalogMeta',
                    {
                        modelCatalogApi: {
                            getMeta: async () => {
                                readbacks++
                                return {
                                    ...meta,
                                    last_error: '',
                                }
                            },
                        },
                        setCatalogMeta: noop,
                        setCatalogMetaError,
                    }
                )
                const refresh = sourceCallback<() => Promise<void>>(file, 'handleCatalogRefresh', {
                    modelCatalogApi: {
                        refresh: async () => {
                            if (fail) {
                                throw new Error(diagnostic)
                            }

                            return { ...meta, last_error: '' }
                        },
                    },
                    catalogInFlight: { current: null },
                    catalogRequest: { current: 0 },
                    pageLayerStatus: 'current',
                    authGeneration: 1,
                    apiClient: { getAuthGeneration: () => 1 },
                    auth: { connectionStatus: 'connected' },
                    fetchRuntimeModels,
                    getErrorMessage,
                    setCatalogRefreshing: (value: boolean) => loading.push(value),
                    setCatalogMeta: noop,
                    setCatalogMetaError,
                    setCatalogRefreshResults,
                    readCatalogRefreshResults,
                    console: { warn: (...args: unknown[]) => diagnostics.push(args) },
                    redactSensitiveText,
                    showNotification: (...args: unknown[]) => notices.push(args),
                    addPersistentNotification: (...args: unknown[]) => persistent.push(args),
                    fetchCatalogMeta,
                    t,
                })
                await refresh()
                const expected = fail ? refreshFailed : t('system_info.catalog_refresh_success')
                expect(notices).toEqual([[expected, fail ? 'error' : 'success']])
                expect(persistent).toEqual([[expected, fail ? 'error' : 'success', 'model-update']])
                expect(loading).toEqual([true, false])
                expect(readbacks).toBe(fail ? 1 : 0)
                expect(setCatalogRefreshResults).toHaveBeenCalledWith(null)
                expect(fetchRuntimeModels).toHaveBeenCalledTimes(fail ? 0 : 1)
                if (!fail) {
                    expect(fetchRuntimeModels).toHaveBeenCalledWith({ forceRefresh: true })
                }
                expect<string | null>(failure).toBeNull()
                expect(diagnostics).toEqual(
                    fail ? [['Model catalog refresh failed:', redactSensitiveText(diagnostic)]] : []
                )
                expect(JSON.stringify(diagnostics)).not.toContain('fixture-secret')
            }
        })
    })
}

const mixedCatalogs = {
    'devin-catalog': { refreshed: false, skipped: true },
    'codex-catalog': { refreshed: false, error: diagnostic },
    catalog: {
        refreshed: true,
        source: 'https://fixture-user:fixture-password@catalog.invalid/models.json?token=fixture-query',
    },
    unknown: { refreshed: true },
}

for (const [name, catalogs, errorStatus, statuses, severity, message] of [
    [
        'partial',
        mixedCatalogs,
        undefined,
        ['refreshed', 'failed', 'skipped'],
        'warning',
        'Some catalogs refreshed. Failed: Codex client catalog',
    ],
    [
        'failed metadata confirmation',
        mixedCatalogs,
        200,
        ['refreshed', 'failed', 'skipped'],
        'error',
        'Some catalogs refreshed. Failed: Codex client catalog',
    ],
    [
        'total failure',
        {
            catalog: { source: 'embed', refreshed: false, error: 'refresh_failed' },
            'devin-catalog': { refreshed: false, error: 'context deadline exceeded' },
        },
        502,
        ['failed', 'failed'],
        'error',
        'Catalog refresh failed: Main model catalog, Devin model catalog',
    ],
    [
        'all skipped',
        { catalog: { refreshed: false, skipped: true } },
        undefined,
        ['skipped'],
        'info',
        'Catalog refresh skipped',
    ],
] as const) {
    test(`manual catalog refresh renders ${name} results and reads back only published models`, async () => {
        const instance = createInstance()
        const translation = translations.en
        await instance.init({ lng: 'en', fallbackLng: false, resources: { en: { translation } } })
        const t = instance.t.bind(instance)
        const catalogSourceLabel = sourceCallback<(id: ModelCatalogSource) => string>(file, 'catalogSourceLabel', {
            t,
            CATALOG_SOURCE_LABELS: sourceInitializer(file, 'CATALOG_SOURCE_LABELS', {}),
        })
        const showNotification = mock()
        const addPersistentNotification = mock()
        const fetchCatalogMeta = mock(async (isCurrent: () => boolean) => {
            expect(isCurrent()).toBe(true)
        })
        const fetchRuntimeModels = mock(async () => {})
        const setCatalogRefreshResults =
            mock<(value: { generation: number; results: ModelCatalogRefreshResult[] }) => void>()
        const refresh = sourceCallback<() => Promise<void>>(file, 'handleCatalogRefresh', {
            authGeneration: 2,
            apiClient: { getAuthGeneration: () => 2 },
            auth: { connectionStatus: 'connected' },
            catalogInFlight: { current: null },
            catalogRequest: { current: 0 },
            pageLayerStatus: 'current',
            modelCatalogApi: {
                refresh: async () => {
                    const response = { ...meta, catalogs }
                    if (errorStatus) {
                        const data = errorStatus === 502 ? { error: 'upstream unavailable', meta, catalogs } : response
                        throw Object.assign(new Error('Synthetic catalog error'), { data, status: errorStatus })
                    }
                    return response
                },
            },
            catalogSourceLabel,
            readCatalogRefreshResults,
            fetchRuntimeModels,
            fetchCatalogMeta,
            getErrorMessage,
            redactSensitiveText,
            showNotification,
            addPersistentNotification,
            t,
            setCatalogRefreshResults,
            setCatalogMeta: noop,
            setCatalogMetaError: noop,
            setCatalogRefreshing: noop,
            console: { warn: noop },
        })
        await refresh()
        const catalogRefreshResults = setCatalogRefreshResults.mock.calls[0]?.[0]
        const displayed = (authGeneration: number) =>
            sourceInitializer<ModelCatalogRefreshResult[]>(file, 'displayedCatalogRefreshResults', {
                authGeneration,
                catalogRefreshResults,
            })
        const results = displayed(2)
        expect(results.map(result => result.status)).toEqual([...statuses])
        expect(displayed(3)).toEqual([])
        expect(showNotification).toHaveBeenCalledWith(message, severity)
        expect(addPersistentNotification).toHaveBeenCalledWith(message, severity, 'model-update')
        expect(fetchCatalogMeta).toHaveBeenCalledTimes(errorStatus ? 1 : 0)
        if (results.some(result => result.status === 'refreshed')) {
            expect(fetchRuntimeModels).toHaveBeenCalledTimes(1)
            expect(fetchRuntimeModels).toHaveBeenCalledWith({ forceRefresh: true })
        } else {
            expect(fetchRuntimeModels).not.toHaveBeenCalled()
        }

        const html = renderToStaticMarkup(
            sourceExpression<ReactElement>(
                file,
                (node, tree) =>
                    ts.isBinaryExpression(node) &&
                    node.left.getText(tree) === 'displayedCatalogRefreshResults.length > 0',
                {
                    React,
                    styles,
                    t,
                    catalogSourceLabel,
                    safeExternalUrl,
                    redactSensitiveText,
                    displayedCatalogRefreshResults: results,
                }
            )
        )
        expect(html).toContain('role="status"')
        for (const result of results) {
            expect(html).toContain(catalogSourceLabel(result.id))
        }
        if (errorStatus === 502) {
            expect(html).not.toContain(t('system_info.catalog_source_embed'))
        }
        if (catalogs === mixedCatalogs) {
            expect(html.indexOf('Main model catalog')).toBeLessThan(html.indexOf('Codex client catalog'))
            expect(html).toContain('Refreshed · https://catalog.invalid/models.json')
            expect(html).toContain('<summary>Refresh failed</summary>')
            expect(html).toContain('Skipped')
            expect(html).toContain('[REDACTED]')
            expect(html).toContain('&lt;timeout&gt;')
            for (const secret of ['fixture-user', 'fixture-password', 'fixture-query', 'fixture-secret']) {
                expect(html).not.toContain(secret)
            }
        }
    })
}

test('unknown or malformed catalog status fields do not report a publication', () => {
    expect(
        readCatalogRefreshResults({ catalogs: { unknown: { refreshed: true }, catalog: { refreshed: 'true' } } })
    ).toEqual([])
})

for (const failingTarget of ['cpa', 'panel'] as const) {
    test(`manual version check reads only its target; silent ${failingTarget} failure stays on its card`, async () => {
        type Target = 'cpa' | 'panel'
        type Checks = Partial<Record<Target, { version?: string; publishedAt?: string; error?: string }>>
        let checks: Checks = {}
        const published = '2026-11-23T12:00:00Z'
        const failure = new Error('synthetic release read failed')
        const cpa = mock(async () => {
            if (failingTarget === 'cpa') {
                throw failure
            }
            return { 'latest-version': 'v8.0.0', 'published-at': published }
        })
        const panel = mock(async (..._args: unknown[]) => {
            if (failingTarget === 'panel') {
                throw failure
            }
            return { target: 'panel', releases: [{ tag_name: 'v2.0.0', published_at: published, draft: false }] }
        })
        const notify = mock()
        const check = sourceCallback<(options: { target: Target; silent?: boolean }) => Promise<void>>(
            file,
            'handleVersionCheck',
            {
                authGeneration: 1,
                apiClient: { getAuthGeneration: () => 1 },
                versionCheckInFlight: { current: {} },
                setCheckingVersion: noop,
                versionApi: { checkLatest: cpa },
                releasesApi: { list: panel },
                appVersion: 'v1.0.0',
                useAuthStore: { getState: () => ({ serverVersion: 'v7.0.0' }) },
                setVersionChecks: (update: (previous: Checks) => Checks) => {
                    checks = update(checks)
                },
                compareVersions,
                showNotification: notify,
                addPersistentNotification: noop,
                getErrorMessage,
                t: (key: string) => key,
            }
        )
        const success = failingTarget === 'cpa' ? 'panel' : 'cpa'
        await check({ target: success })
        expect(failingTarget === 'cpa' ? cpa : panel).not.toHaveBeenCalled()
        if (success === 'panel') {
            expect(panel).toHaveBeenCalledWith(1, 1, 'panel', true)
        }
        expect(notify).toHaveBeenCalledWith('system_info.version_update_available', 'warning')
        await Promise.all([check({ target: 'cpa', silent: true }), check({ target: 'panel', silent: true })])
        expect(panel).toHaveBeenCalledWith(1, 1, 'panel', false)
        expect(checks[success]).toMatchObject({
            version: success === 'cpa' ? 'v8.0.0' : 'v2.0.0',
            publishedAt: published,
        })
        expect(checks[failingTarget]).toHaveProperty(
            'error',
            'system_info.version_check_error: synthetic release read failed'
        )
        expect(notify).toHaveBeenCalledTimes(1)
    })
}

const onlinePanel = { tag_name: 'v1.26.0-aug.9', published_at: '2026-11-26T12:00:00Z', draft: false }
const recommendedPanel = { tag_name: 'v1.26.0-aug.7', published_at: '2026-11-25T12:00:00Z' }

test.each([
    ['compatible_panel_update_available', 'v1.26.0-aug.6', recommendedPanel, 'warning', recommendedPanel.tag_name],
    ['panel_is_latest_compatible', 'v1.26.0-aug.7', recommendedPanel, 'success', null],
    ['panel_is_newer_than_compatible', 'v1.26.0-aug.8', recommendedPanel, 'info', recommendedPanel.tag_name],
    ['panel_version_current_missing', 'dev', recommendedPanel, 'warning', null],
    ['no_compatible_panel_release', 'v1.26.0-aug.6', null, 'warning', null],
    ['version_update_available', 'v1.26.0-aug.8', undefined, 'warning', onlinePanel.tag_name],
    ['version_is_latest', onlinePanel.tag_name, undefined, 'success', null],
] as const)(
    'reports %s for installed panel %s and keeps the online version and time',
    async (messageKey, appVersion, compatibleRelease, severity, messageVersion) => {
        let checks: unknown = {}
        const list = mock(async (..._args: unknown[]) => ({
            target: 'panel',
            releases: [onlinePanel],
            ...(compatibleRelease === undefined ? {} : { compatible_release: compatibleRelease }),
        }))
        const showNotification = mock()
        const addPersistentNotification = mock()
        const check = sourceCallback<(options: { target: 'panel'; silent?: boolean }) => Promise<void>>(
            file,
            'handleVersionCheck',
            {
                authGeneration: 1,
                apiClient: { getAuthGeneration: () => 1 },
                versionCheckInFlight: { current: {} },
                setCheckingVersion: noop,
                releasesApi: { list },
                appVersion,
                compareVersions,
                setVersionChecks: (update: (previous: unknown) => unknown) => {
                    checks = update(checks)
                },
                showNotification,
                addPersistentNotification,
                getErrorMessage,
                t: (key: string, options?: { version: string }) => (options ? `${key} ${options.version}` : key),
            }
        )
        await check({ target: 'panel' })
        const message = `system_info.${messageKey}${messageVersion ? ` ${messageVersion}` : ''}`
        expect(showNotification.mock.calls).toEqual([[message, severity]])
        expect(addPersistentNotification.mock.calls).toEqual(
            messageKey.endsWith('update_available') ? [[message, severity, 'version']] : []
        )
        expect(checks).toMatchObject({
            panel: {
                version: onlinePanel.tag_name,
                publishedAt: onlinePanel.published_at,
                compatibleRelease,
            },
        })
        await check({ target: 'panel', silent: true })
        expect(list.mock.calls).toEqual([
            [1, 1, 'panel', true],
            [1, 1, 'panel', false],
        ])
        expect(showNotification.mock.calls).toEqual([[message, severity]])
    }
)

test('R-523 an existing error follows a language change without refetching', async () => {
    const instance = createInstance()
    const resources = Object.fromEntries(
        languages.map(([language]) => [
            language,
            {
                translation: translations[language],
            },
        ])
    )
    await instance.init({ lng: 'en', fallbackLng: false, resources })
    for (const [language, , , metaFailed, refreshFailed] of languages) {
        await instance.changeLanguage(language)
        const t = instance.t.bind(instance)
        expectLocalizedError(errorMarkup('catalogMetaError', { catalogMetaError: diagnostic, t }), metaFailed)
        expectLocalizedError(errorMarkup('catalogMeta.last_error', { catalogMeta: meta, t }), refreshFailed)
    }
})

test('R-621 subgroup names retain priority over counts in the actual row and compiled styles', () => {
    const render = sourceCallback<(item: object) => ReactElement>(
        'pages/ModelManagementPage.tsx',
        'renderModelTreeRow',
        {
            React,
            styles,
            isTreeSearchActive: false,
            effectiveCollapsedRows: new Set(),
            modelColumns: Array(6),
            toggleTreeRow: noop,
            t: (
                _key: string,
                options: {
                    count?: number
                    defaultValue: string
                }
            ) => (options.count === undefined ? options.defaultValue : `${options.count} models`),
        }
    )
    const html = renderToStaticMarkup(
        render({
            key: 'fixture-group',
            depth: 1,
            kind: 'group',
            label: 'Subgroup name',
            leafCount: 12,
            children: [{}],
        })
    )
    expect(html).toContain('groupLevelRow')
    expect(html).toContain('<span class="groupName">Subgroup name</span>')
    expect(html).toContain('<span class="countBadge">12 models</span>')
    const css = compile(new URL('../src/pages/ModelManagementPage.module.scss', import.meta.url).pathname).css
    const declarations = (selector: string) => {
        const result: Record<string, string> = {}
        for (const [, selectors, body] of css.matchAll(/(?<selectors>[^{}]+)\{(?<body>[^{}]*)}/g)) {
            if (selectors.split(',').some(value => value.trim() === selector)) {
                for (const [, property, value] of body.matchAll(/(?<property>[\w-]+):\s*(?<value>[^;]+);/g)) {
                    result[property] = value.trim()
                }
            }
        }
        return result
    }
    const name = declarations('.groupName')
    const count = declarations('.countBadge')
    expect(name['font-size']).toBe('14px')
    expect(name['font-weight']).toBe('500')
    expect(count['font-size']).toBe('12px')
    expect(count['font-weight']).toBe('500')
    expect(Number.parseFloat(name['font-size'])).toBeGreaterThanOrEqual(Number.parseFloat(count['font-size']))
    expect(Number(name['font-weight'])).toBeGreaterThanOrEqual(Number(count['font-weight']))
    for (const selector of [
        '.providerRow .groupName',
        '.modelName',
        '.requestableBadge',
        '.aliasMore',
        '.priceStatus',
    ]) {
        expect(declarations(selector)['font-weight']).toBe('600')
    }
})

test('system model search stays local and copying an alias writes the actual model ID', async () => {
    const displayedModels = [
        { name: 'gpt-example', alias: 'Writer' },
        { name: 'claude-example', displayName: 'Reader' },
    ]
    const search = (modelSearch: string) =>
        sourceCallback<() => typeof displayedModels>(file, 'filteredModels', {
            displayedModels,
            modelSearch,
            filterProviderDiscoveryModels,
        })()
    expect(search('  WRITER ')).toEqual([displayedModels[0]])
    expect(search('read')).toEqual([displayedModels[1]])
    expect(search('GPT-')).toEqual([displayedModels[0]])
    expect(search('absent')).toEqual([])
    expect(search('')).toBe(displayedModels)
    const copyToClipboard = mock(async (_value: string) => true)
    const showNotification = mock()
    const copyValue = sourceInitializer<(value: string) => Promise<void>>(file, 'copyValue', {
        apiClient: { getAuthGeneration: () => 1 },
        authGeneration: 1,
        copyToClipboard,
        showNotification,
        t: (key: string) => key,
    })
    const item = sourceExpression<ReactElement<{ onClick: () => void }>>(
        file,
        (node, tree) =>
            ts.isJsxElement(node) &&
            node.openingElement.tagName.getText(tree) === 'button' &&
            node.openingElement.getText(tree).includes('copyValue(model.name)'),
        { React, IconCopy, styles: {}, copyValue, model: displayedModels[0], t: (key: string) => key }
    )
    expect(renderToStaticMarkup(item)).toContain('Writer')
    item.props.onClick()
    await Promise.resolve()
    expect(copyToClipboard).toHaveBeenCalledWith('gpt-example')
    expect(showNotification).toHaveBeenLastCalledWith('common.copied', 'success')
    copyToClipboard.mockResolvedValue(false)
    await copyValue('claude-example')
    expect(showNotification).toHaveBeenLastCalledWith('notification.copy_failed', 'error')
    const address = sourceCallback<() => string>(file, 'connectionAddress', {
        safeExternalUrl,
        redactSensitiveText,
        auth: { apiBase: 'https://example.invalid/root/?key=fixture#private' },
    })()
    expect(address).toBe('https://example.invalid/root')
})

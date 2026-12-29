import { translations } from '@/i18n/locales'
import { apiClient } from '@/services/api/client'
import { configApi } from '@/services/api/config'
import { configFileApi, normalizeConfigYamlSaveResult } from '@/services/api/configFile'
import { useConfigStore } from '@/stores/useConfigStore'
import { describe, expect, spyOn, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'

import { expectSourceToContain } from './sourceContractAssertions'

const configStoreSource = readFileSync(
    fileURLToPath(new URL('../src/stores/useConfigStore.ts', import.meta.url)),
    'utf8'
)
const authStoreSource = readFileSync(fileURLToPath(new URL('../src/stores/useAuthStore.ts', import.meta.url)), 'utf8')
const configPageSource = readFileSync(fileURLToPath(new URL('../src/pages/ConfigPage.tsx', import.meta.url)), 'utf8')

describe('config section descriptors', () => {
    test('normalizes cleanup warnings from successful config saves', async () => {
        expect(normalizeConfigYamlSaveResult({ cleanup_error: ' cleanup failed ' })).toEqual({
            cleanupError: 'cleanup failed',
        })
        expect(normalizeConfigYamlSaveResult({ cleanup_error: '' })).toEqual({})

        const put = spyOn(apiClient, 'put').mockResolvedValue({ cleanup_error: 'remove failed' })
        try {
            await expect(configFileApi.saveConfigYaml('debug: true\n', '"etag-value"')).resolves.toEqual({
                cleanupError: 'remove failed',
            })
            for (const invalid of ['', '*', 'W/"weak"', '"one", "two"']) {
                await expect(configFileApi.saveConfigYaml('debug: true\n', invalid)).rejects.toHaveProperty(
                    'status',
                    428
                )
            }
            expect(put).toHaveBeenCalledTimes(1)
            expect(put.mock.calls[0]?.[2]?.headers?.['If-Match']).toBe('"etag-value"')
        } finally {
            put.mockRestore()
        }
    })

    test('shows cleanup warnings after save success without submitting twice', () => {
        const saveStart = configPageSource.indexOf('const handleConfirmSave = async')
        const saveEnd = configPageSource.indexOf('const handleSave = async', saveStart)
        const saveBody = configPageSource.slice(saveStart, saveEnd)

        expectSourceToContain(
            saveBody,
            `configFileApi.scopedToAliases
                ? await configFileApi.saveConfigYaml(prepared.content, prepared.serverEtag, prepared.serverYaml)
                : await configFileApi.saveConfigYaml(
                    prepared.content,
                    prepared.serverEtag,
                    ...(prepared.encoding ? ([prepared.encoding] as const) : [])
                )`
        )
        expect(saveBody.indexOf("showNotification(t('config_management.save_success'), 'success')")).toBeLessThan(
            saveBody.indexOf("t('config_management.cleanup_warning'")
        )
        expectSourceToContain(saveBody, "t('config_management.cleanup_warning', { message: saveResult.cleanupError })")
    })

    test('provides the cleanup warning in all four locales', () => {
        for (const locale of ['en', 'ru', 'zh-CN', 'zh-TW'] as const) {
            expect(translations[locale].config_management?.cleanup_warning).toContain('{{message}}')
        }
    })

    test('updates normalized and raw config values through one descriptor', () => {
        useConfigStore.setState({
            config: { debug: false, raw: { debug: false } },
            cache: new Map([
                ['__full__', { data: { debug: false }, timestamp: Date.now() }],
                ['debug', { data: false, timestamp: Date.now() }],
            ]),
            loading: false,
            error: null,
        })

        useConfigStore.getState().updateConfigValue('debug', true)

        const state = useConfigStore.getState()
        expect(state.config?.debug).toBe(true)
        expect(state.config?.raw?.debug).toBe(true)
        expect(state.cache.has('debug')).toBe(false)
        expect(state.cache.has('__full__')).toBe(false)
    })

    test('full refresh drops removed sections but retains explicit false and zero values', async () => {
        const read = spyOn(configApi, 'getConfig')
            .mockResolvedValueOnce({ debug: true, proxyUrl: 'https://fixture.invalid' })
            .mockResolvedValueOnce({ debug: false, requestRetry: 0 })
        const { clearCache, fetchConfig } = useConfigStore.getState()
        clearCache()
        try {
            await fetchConfig(undefined, true)
            expect(await fetchConfig('proxy-url')).toBe('https://fixture.invalid')
            await fetchConfig(undefined, true)
            expect(await fetchConfig('proxy-url')).toBeUndefined()
            expect(await fetchConfig('debug')).toBe(false)
            expect(await fetchConfig('request-retry')).toBe(0)
            expect(read).toHaveBeenCalledTimes(2)
        } finally {
            clearCache()
            read.mockRestore()
        }
    })

    test('keeps list sections synchronized with the raw config', () => {
        const entries = [{ apiKey: 'masked-key', baseUrl: 'https://api.example.com' }]
        useConfigStore.setState({ config: { raw: {} }, cache: new Map(), loading: false, error: null })

        useConfigStore.getState().updateConfigValue('claude-api-key', entries)

        const config = useConfigStore.getState().config
        expect(config?.claudeApiKeys).toEqual(entries)
        expect(config?.raw?.['claude-api-key']).toEqual(entries)
    })

    test('clears loading when a section invalidates the active full request', () => {
        useConfigStore.setState({
            config: { debug: false, raw: { debug: false } },
            cache: new Map(),
            loading: true,
            error: null,
        })

        useConfigStore.getState().clearCache('debug')

        expect(useConfigStore.getState().loading).toBe(false)
    })

    test('a new login does not reuse or publish an in-flight config from the old connection', async () => {
        const connectStart = authStoreSource.indexOf('async function connect(')
        const connectBody = authStoreSource.slice(connectStart, authStoreSource.indexOf('export const useAuthStore'))
        expect(connectStart).toBeGreaterThan(-1)
        const clearViewStart = authStoreSource.indexOf('function clearAuthViewState()')
        expect(clearViewStart).toBeGreaterThan(-1)
        expect(authStoreSource.slice(clearViewStart, connectStart)).toContain('useConfigStore.getState().clearCache()')
        const clearView = connectBody.indexOf('clearAuthViewState()')
        const setSession = connectBody.indexOf('apiClient.setConfig({ apiBase, sessionToken')
        const readConfig = connectBody.indexOf('useConfigStore.getState().fetchConfig(undefined, true)')
        expect(clearView).toBeGreaterThan(-1)
        expect(setSession).toBeGreaterThan(clearView)
        expect(readConfig).toBeGreaterThan(setSession)

        const pending: Array<(value: { debug: boolean }) => void> = []
        const getConfig = spyOn(configApi, 'getConfig').mockImplementation(
            () => new Promise(resolve => pending.push(resolve))
        )
        try {
            useConfigStore.getState().clearCache()
            const stale = useConfigStore.getState().fetchConfig()
            expect(pending).toHaveLength(1)

            useConfigStore.getState().clearCache()
            const current = useConfigStore.getState().fetchConfig(undefined, true)
            expect(pending).toHaveLength(2)
            pending[1]!({ debug: true })
            await current
            pending[0]!({ debug: false })
            await stale

            expect(useConfigStore.getState().config?.debug).toBe(true)
            expect(await useConfigStore.getState().fetchConfig()).toMatchObject({ debug: true })
            expect(getConfig).toHaveBeenCalledTimes(2)
        } finally {
            getConfig.mockRestore()
            useConfigStore.getState().clearCache()
        }
    })

    test('keeps the raw server YAML as the API key storage source across tab changes', () => {
        expect(configPageSource).toContain('revisionStateRef.current.sourceNeedsReload || visualParseError')
        expect(configPageSource).toContain('loadVisualValuesFromYaml(content, content)')
    })

    test('confirmed reload fetches the current server YAML before discarding a dirty draft', () => {
        const reloadStart = configPageSource.indexOf('const handleReload = useCallback')
        const reloadEnd = configPageSource.indexOf('const shouldShowFloatingActions', reloadStart)
        const reloadBody = configPageSource.slice(reloadStart, reloadEnd)

        expect(reloadBody).toContain('void Promise.all([loadConfig(true), loadRuntimeInfo()])')
        expect(reloadBody).not.toContain('resetDraftToServer()')
        expect(reloadBody.match(/loadConfig\(\)/g)).toHaveLength(1)
    })

    test('guards config loads and saves with request and draft revisions', () => {
        const loadStart = configPageSource.indexOf('const loadConfig = useCallback')
        const confirmStart = configPageSource.indexOf('const handleConfirmSave = async')
        const saveStart = configPageSource.indexOf('const handleSave = async', confirmStart)
        const loadBody = configPageSource.slice(loadStart, confirmStart)
        const confirmBody = configPageSource.slice(confirmStart, saveStart)
        const saveEnd = configPageSource.indexOf('const handleChange', saveStart)
        const saveBody = configPageSource.slice(saveStart, saveEnd)

        expect(loadBody).toContain('revisionStateRef.current.beginLoad()')
        expect(loadBody).toContain('revisionStateRef.current.isCurrentRequest(request)')
        expect(confirmBody).toContain('revisionStateRef.current.matches(prepared.revision)')
        expect(confirmBody).toContain('revisionStateRef.current.beginSave()')
        expect(saveBody).toContain('revisionStateRef.current.beginSave()')
        expectSourceToContain(saveBody, 'preparedSaveRef.current = prepared')
    })

    test('keeps source drafts and raw conflict snapshots separate from the visual diff', () => {
        const confirmStart = configPageSource.indexOf('const handleConfirmSave = async')
        const saveStart = configPageSource.indexOf('const handleSave = async', confirmStart)
        const confirmBody = configPageSource.slice(confirmStart, saveStart)
        const saveEnd = configPageSource.indexOf('const handleChange', saveStart)
        const saveBody = configPageSource.slice(saveStart, saveEnd)

        expectSourceToContain(
            confirmBody,
            'let nextMergedYaml = mergeConfigYamlSuffix(prepared.content, prepared.serverYaml, latestSnapshot.content)'
        )
        expect(confirmBody).toContain('setDiffOriginalYaml(latestSnapshot.content)')
        expect(confirmBody).toContain('let diffOriginal = latestSnapshot.content')
        expect(confirmBody).toContain("if (prepared.origin !== 'source')")
        expectSourceToContain(
            saveBody,
            'revisionStateRef.current.buildSaveDraft(latestServerYaml, mode, applyVisualChangesToYaml)'
        )
        expect(saveBody).toContain('serverYaml: latestServerYaml')
        expect(configPageSource).toContain('original={diffOriginalYaml}')
    })

    test('invalidates prepared saves on source and visual edits', () => {
        const changeStart = configPageSource.indexOf('const handleChange = useCallback')
        const tabStart = configPageSource.indexOf('const handleTabChange = useCallback', changeStart)
        const changeBody = configPageSource.slice(changeStart, tabStart)

        expect(configPageSource).toContain('onChange={handleVisualChange}')
        expect(configPageSource).toContain('revisionStateRef.current.markDraftChanged()')
        expect(changeBody).toContain('markDraftChanged()')
    })

    test('uses one exhaustive descriptor instead of separate read and write switches', () => {
        expect(configStoreSource).toContain(
            'const CONFIG_SECTION_DESCRIPTORS: Record<RawConfigSection, ConfigSectionDescriptor>'
        )
        expect(configStoreSource).not.toContain('switch (section)')
    })
})

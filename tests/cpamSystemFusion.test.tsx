import { findConfigFieldById, searchConfigFields } from '@/components/config/configSearchIndex'
import { PayloadReplaceRulesEditor } from '@/components/config/VisualConfigEditorBlocks'
import { ToggleSwitch } from '@/components/ui/ToggleSwitch'
import { decodeVisualConfigYaml, encodeVisualConfigYaml, SharedConfigYamlValueError } from '@/hooks/visualConfigCodec'
import { ConfigEditorRevisionState } from '@/pages/configEditorRevision'
import { beginPluginOperation, isPluginOperationBusy } from '@/pages/pluginOperations'
import {
    findPluginStoreUpdate,
    getPluginStoreDisplay,
    pluginStoreUpdateTarget,
    resolvePluginStoreUpdate,
} from '@/pages/pluginResources'
import { apiClient } from '@/services/api/client'
import { type PluginEntry, pluginStoreApi, type PluginStoreEntry } from '@/services/api/plugins'
import { isProtectedStorageValue } from '@/utils/encryption'
import { describe, expect, mock, spyOn, test } from 'bun:test'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { parse } from 'yaml'
import { sourceCallback, sourceExpression, sourceInitializer } from './sourceCallbacks'

const noop = () => {}

for (const [id, label, marker] of [
    ['xiaomi', 'Xiaomi', 'fill="#ff6900"'],
    ['stepfun', 'StepFun', 'fill="currentColor"'],
] as const) {
    test(`the system model group renders the ${label} icon beside its name`, () => {
        const title = sourceExpression<ReactElement>(
            'pages/SystemPage.tsx',
            (node, tree) =>
                ts.isJsxElement(node) &&
                node.openingElement.attributes.properties.some(
                    attribute =>
                        ts.isJsxAttribute(attribute) && attribute.initializer?.getText(tree) === '{styles.groupTitle}'
                ),
            {
                React: { createElement },
                group: { id, label },
                iconSrc: undefined,
                styles: { groupIcon: 'group-icon', groupTitle: 'group-title' },
            }
        )
        const markup = renderToStaticMarkup(title)
        expect(markup).toContain('<svg viewBox="0 0 24 24" class="group-icon" aria-hidden="true">')
        expect(markup).toContain(marker)
        expect(markup).toContain(`<span class="item-title">${label}</span>`)
    })
}

const payloadYaml = `payload:
  replace:
    - models:
        - name: synthetic-model
          headers:
            X-Fixture-Language: '^en$'
      target:
        role: user
        positions: [1, 3]
      replacements:
        # keep this with the first replacement
        - 'old text': ''
        - pattern: 'sample(\\d+)'
          replacement: '$1'
    - models: [synthetic-model]
      target:
        paths: [messages.0.content]
      replacements:
        - old: new
  filter:
    - models: [synthetic-model]
      params: [temporary]
`

describe('ordered request text replacement', () => {
    test('preserves empty replacement, selector, model conditions and row comments when reordered', () => {
        const decoded = decodeVisualConfigYaml(payloadYaml)
        const [first, second] = decoded.values.payloadReplaceRules
        expect(first!.target).toEqual({ kind: 'role', role: 'user', all: false, positions: '1, 3' })
        expect(second!.target).toEqual({ kind: 'paths', paths: ['messages.0.content'] })
        expect(first!.models[0]?.headers?.[0]?.value).toBe('^en$')
        expect(first!.replacements.map(({ replacement }) => replacement)).toEqual(['', '$1'])

        const draft = {
            ...decoded.values,
            payloadReplaceRules: [second!, { ...first!, replacements: [...first!.replacements].reverse() }],
        }
        const merged = encodeVisualConfigYaml(payloadYaml, draft, decoded.values, decoded.apiKeysStorage, payloadYaml)
        const fields = parse(merged).payload
        expect(fields.replace[0].target).toEqual({ paths: ['messages.0.content'] })
        expect(fields.replace[1].target.positions).toEqual([1, 3])
        expect(fields.replace[1].replacements).toEqual([
            { pattern: 'sample(\\d+)', replacement: '$1' },
            { 'old text': '' },
        ])
        expect(merged.indexOf('keep this with the first replacement')).toBeGreaterThan(merged.indexOf('pattern:'))
        expect(fields.filter[0].params).toEqual(['temporary'])
    })

    test('preserves unknown rules unless the operator explicitly replaces them', () => {
        const original = payloadYaml.replace(
            '    - models: [synthetic-model]\n      target:',
            '    - custom-option: kept\n      models: [synthetic-model]\n      target:'
        )
        const decoded = decodeVisualConfigYaml(original)
        const [supported, unknown] = decoded.values.payloadReplaceRules
        expect(unknown?.unsupported).toBe('rule')
        const unharmed = encodeVisualConfigYaml(
            original,
            { ...decoded.values, debug: !decoded.values.debug },
            decoded.values,
            decoded.apiKeysStorage,
            original
        )
        expect(unharmed).toContain('custom-option: kept')
        const reset = encodeVisualConfigYaml(
            original,
            {
                ...decoded.values,
                payloadReplaceRules: [supported!, { ...supported!, id: unknown!.id, sourceYaml: undefined }],
            },
            decoded.values,
            decoded.apiKeysStorage,
            original
        )
        expect(reset).not.toContain('custom-option')
        expect(parse(reset).payload.replace).toHaveLength(2)
    })

    test('guards concurrent rule changes and invalid targets before writing', () => {
        const decoded = decodeVisualConfigYaml(payloadYaml)
        const [first, second] = decoded.values.payloadReplaceRules
        const draft = {
            ...decoded.values,
            payloadReplaceRules: [
                { ...first!, target: { kind: 'paths' as const, paths: ['messages.1.content'] } },
                second!,
            ],
        }
        const updated = payloadYaml.replace("'old text': ''", "'old text': newer")
        expect(() =>
            encodeVisualConfigYaml(updated, draft, decoded.values, decoded.apiKeysStorage, payloadYaml)
        ).toThrow('Payload conflict')
        draft.payloadReplaceRules[0] = { ...first!, target: { kind: 'paths', paths: [''] } }
        expect(() => encodeVisualConfigYaml(payloadYaml, draft, decoded.values, decoded.apiKeysStorage)).toThrow(
            'Invalid payload.replace rule'
        )
    })

    test('only searches the form field when the server supports it and names its disabled controls', () => {
        const fields = (available: boolean) => searchConfigFields('payload.replace', key => key, {}, false, available)
        expect(fields(false).some(({ fieldId }) => fieldId === 'payloadReplaceRules')).toBe(false)
        expect(fields(true).some(({ fieldId }) => fieldId === 'payloadReplaceRules')).toBe(true)
        const html = renderToStaticMarkup(
            createElement(PayloadReplaceRulesEditor, {
                value: decodeVisualConfigYaml(payloadYaml).values.payloadReplaceRules,
                disabled: true,
                onChange: noop,
            })
        )
        expect(html).toContain('disabled')
        expect(html).toContain('value="1, 3"')
        expect(html).toContain('messages.0.content')
        expect(html).toContain('RE2')
    })

    test('a rejected replacement pattern opens its editor group without discarding the draft', () => {
        const field = 'payload.replace[0].replacements[1].pattern'
        const preparedSaveRef = { current: { content: payloadYaml } as { content: string } | null }
        const setDiffModalOpen = mock((_open: boolean) => {})
        const setFieldJumpRequest = mock((_request: unknown) => {})
        let currentConnection = true
        const isCurrentConnection = () => currentConnection
        const clearPreparedSave = mock(
            sourceCallback<() => void>('pages/ConfigPage.tsx', 'clearPreparedSave', {
                preparedSaveRef,
                setDiffModalOpen,
                isCurrentConnection,
            })
        )
        const scope = {
            scope: undefined,
            activeTab: 'visual',
            disableControls: false,
            payloadReplaceAvailable: true,
            findConfigFieldById,
            clearPreparedSave,
            setFieldJumpRequest,
            preparedSaveRef,
            isCurrentConnection,
            saving: false,
            validationJumpSequenceRef: { current: 0 },
        }
        const actionFor = (overrides: Record<string, unknown> = {}) =>
            sourceInitializer<(field: string) => (() => void) | undefined>(
                'pages/ConfigPage.tsx',
                'getValidationErrorAction',
                { ...scope, ...overrides }
            )
        for (const overrides of [
            { payloadReplaceAvailable: false },
            { activeTab: 'source' },
            { scope: 'oauth' },
            { disableControls: true },
        ]) {
            expect(actionFor(overrides)(field)).toBeUndefined()
        }
        expect(actionFor()('payload.replace-extra[0]')).toBeUndefined()
        expect(actionFor()('oauth-request-scoped-errors')).toBeUndefined()
        const action = actionFor()(field)
        expect(action).toBeDefined()
        const button = sourceExpression<ReactElement<{ onClick: () => void; 'aria-label': string }>>(
            'components/config/DiffModal.tsx',
            (node, tree) =>
                ts.isJsxElement(node) &&
                node.openingElement.tagName.getText(tree) === 'Button' &&
                node.openingElement.attributes.properties.some(
                    attribute =>
                        ts.isJsxAttribute(attribute) &&
                        attribute.name.getText(tree) === 'onClick' &&
                        attribute.initializer?.getText(tree) === '{action}'
                ),
            {
                React: { createElement },
                Button: () => null,
                action,
                loading: false,
                err: { field },
                t: (key: string) => key,
            }
        )
        expect(button.props['aria-label']).toBe(`common.edit: ${field}`)
        currentConnection = false
        button.props.onClick()
        expect(clearPreparedSave).not.toHaveBeenCalled()
        expect(setFieldJumpRequest).not.toHaveBeenCalled()
        currentConnection = true
        button.props.onClick()
        expect(clearPreparedSave).toHaveBeenCalledTimes(1)
        expect(setFieldJumpRequest).toHaveBeenCalledWith({
            key: 'validation:1',
            entry: findConfigFieldById('payloadReplaceRules'),
        })
        expect(preparedSaveRef.current).toBeNull()
    })
})

test('source drafts preserve pure CRLF with the final newline and keep mixed line endings', () => {
    for (const [baseline, draft, expected] of [
        ['debug: false\r\nport: 1000\r\n', 'debug: true\nport: 1000\n', 'debug: true\r\nport: 1000\r\n'],
        ['debug: false\r\nport: 1000', 'debug: true\nport: 1000', 'debug: true\r\nport: 1000'],
        ['debug: false\r\nport: 1000\n', 'debug: true\r\nport: 2000\n', 'debug: true\r\nport: 2000\n'],
        ['debug: false\nport: 1000\n', 'debug: true\nport: 1000\n', 'debug: true\nport: 1000\n'],
    ] as const) {
        const revision = new ConfigEditorRevisionState()
        revision.resetSource(baseline)
        revision.editSource(draft)
        expect(revision.buildSaveDraft(baseline, 'source', yaml => yaml)).toBe(expected)
        expect(revision.discardSource()).toBe(baseline)
    }
})

test('client key edits keep duplicate entries, comments, explicit string tags, and unaffected anchors', () => {
    const yaml = `api-keys:
  - "fixture-key-a" # first
  - &last !!str fixture-key-a # retained
  - 'fixture-key-b' # other
reference: *last
`
    const decoded = decodeVisualConfigYaml(yaml)
    const next = { ...decoded.values, apiKeysText: 'fixture-key-new\nfixture-key-a\nfixture-key-b' }
    const encoded = encodeVisualConfigYaml(yaml, next, decoded.values, decoded.apiKeysStorage, yaml)
    expect(parse(encoded)).toEqual({
        'api-keys': ['fixture-key-new', 'fixture-key-a', 'fixture-key-b'],
        reference: 'fixture-key-a',
    })
    expect(encoded).toContain('"fixture-key-new" # first')
    expect(encoded).toContain('fixture-key-a # retained')
    expect(encoded).toContain("'fixture-key-b' # other")
    expect(() =>
        encodeVisualConfigYaml(
            yaml,
            { ...next, apiKeysText: 'fixture-key-a\nfixture-key-b' },
            decoded.values,
            decoded.apiKeysStorage,
            yaml
        )
    ).toThrow(SharedConfigYamlValueError)
})

test('object-form client keys retain unknown fields and unchanged root entries', () => {
    const yaml = `api-keys:
  - 'fixture-root' # root comment
auth:
  providers:
    config-api-key:
      api-key-entries:
        - key: 'fixture-provider' # key comment
          annotation: keep
          serial: 9223372036854775807
`
    const decoded = decodeVisualConfigYaml(yaml)
    const next = { ...decoded.values, apiKeysText: 'fixture-provider-next\nfixture-root' }
    const encoded = encodeVisualConfigYaml(yaml, next, decoded.values, decoded.apiKeysStorage, yaml)
    expect(parse(encoded).auth.providers['config-api-key']['api-key-entries'][0]).toEqual({
        key: 'fixture-provider-next',
        annotation: 'keep',
        serial: 9223372036854776000,
    })
    expect(encoded).toContain("'fixture-root' # root comment")
    expect(encoded).toContain("'fixture-provider-next' # key comment")
    expect(encoded).toContain('serial: 9223372036854775807')
})

test('management login restoration keeps the query and hash of a safe in-panel route', () => {
    const isRecord = sourceInitializer('pages/LoginPage.tsx', 'isRecord', {})
    const target = sourceInitializer<(state: unknown) => unknown>('pages/LoginPage.tsx', 'loginDestination', {
        isRecord,
    })
    expect(target({ from: { pathname: '/credentials', search: '?page=2', hash: '#fixture' } })).toEqual({
        pathname: '/credentials',
        search: '?page=2',
        hash: '#fixture',
    })
    for (const pathname of [
        '//fixture.invalid',
        '/%2fhost',
        '/\\host',
        'https://fixture.invalid',
        '/login',
        '/log%69n/',
        '/a/../login',
    ]) {
        expect(target({ from: { pathname } })).toBe('/')
    }
    expect(target(null)).toBe('/')
})

const pluginEntry = {
    id: 'synthetic-plugin',
    source_id: 'fixture-source',
    store_id: 'fixture-source/synthetic-plugin',
    source_url: 'https://catalog.invalid/',
    repository: 'fixture/plugin',
    install_type: 'github-release',
    version: 'v2.0.0',
    installed_version: 'v1.0.0',
    installed: true,
    update_available: true,
    name: 'Original title',
    description: 'Original description',
    author: 'Original author',
    homepage: 'https://fixture.invalid/',
    tags: ['base'],
} as PluginStoreEntry
const installedPlugin = {
    id: pluginEntry.id,
    metadata: { github_repository: 'https://github.com/fixture/plugin.git' },
} as PluginEntry

test('plugin store optional locales fall back by script and keep link safety and installation identity', async () => {
    const get = spyOn(apiClient, 'get').mockResolvedValue({
        plugins: [
            {
                ...pluginEntry,
                locales: {
                    zh: {
                        name: '简体名称',
                        tags: [' 示例 ', false, ''],
                    },
                    zh_Hant: {
                        description: '繁體說明',
                        homepage: 'javascript:fixture',
                        tags: [],
                    },
                    en: { name: 'English title' },
                    ru: { name: 'Русское название' },
                },
            },
        ],
    })
    try {
        const response = await pluginStoreApi.list()
        const entry = response.plugins[0]!
        expect(getPluginStoreDisplay(entry, 'zh-CN')).toMatchObject({ name: '简体名称', tags: ['示例'] })
        expect(getPluginStoreDisplay(entry, 'zh-TW')).toMatchObject({
            name: 'Original title',
            description: '繁體說明',
            homepage: 'https://fixture.invalid/',
            tags: ['base'],
        })
        expect(getPluginStoreDisplay(entry, 'en-US').name).toBe('English title')
        expect(getPluginStoreDisplay(entry, 'ru').name).toBe('Русское название')
        expect(getPluginStoreDisplay(pluginEntry, 'ru').name).toBe('Original title')
        expect(pluginStoreUpdateTarget(entry, 4)).toEqual(pluginStoreUpdateTarget(pluginEntry, 4))
    } finally {
        get.mockRestore()
    }
})

test('the management update target matches one healthy source and keeps its connection generation', () => {
    expect(findPluginStoreUpdate(installedPlugin, [pluginEntry], new Set())).toBe(pluginEntry)
    expect(findPluginStoreUpdate(installedPlugin, [pluginEntry], new Set([pluginEntry.source_id]))).toBeUndefined()
    expect(
        findPluginStoreUpdate(installedPlugin, [{ ...pluginEntry, repository: 'other/plugin' }], new Set())
    ).toBeUndefined()
    expect(
        findPluginStoreUpdate(installedPlugin, [pluginEntry, { ...pluginEntry, source_id: 'second' }], new Set())
    ).toBeUndefined()
    const target = pluginStoreUpdateTarget(pluginEntry, 1)
    expect(resolvePluginStoreUpdate(target, [pluginEntry], new Set(), 1)).toBe(pluginEntry)
    expect(resolvePluginStoreUpdate(target, [pluginEntry], new Set(), 2)).toBeUndefined()
    for (const changed of [
        { update_available: false },
        { source_url: 'https://alternate.invalid/' },
        { version: 'v3.0.0' },
        { installed_version: 'v1.1.0' },
        { install_type: 'download' },
    ]) {
        expect(resolvePluginStoreUpdate(target, [{ ...pluginEntry, ...changed }], new Set(), 1)).toBeUndefined()
    }
})

test('allows an unambiguous direct update without a repository link', () => {
    const plugin = { ...installedPlugin, metadata: null }
    const direct = { ...pluginEntry, install_type: 'direct', repository: '' }
    const healthy = new Set<string>()
    expect(findPluginStoreUpdate(plugin, [direct], healthy)).toBe(direct)
    const target = pluginStoreUpdateTarget(direct, 1)
    expect(resolvePluginStoreUpdate(target, [direct], healthy, 1)).toBe(direct)
    expect(findPluginStoreUpdate(installedPlugin, [direct], healthy)).toBeUndefined()
    expect(findPluginStoreUpdate(plugin, [direct, { ...direct, source_id: 'second' }], healthy)).toBeUndefined()
    expect(resolvePluginStoreUpdate(target, [direct, { ...direct }], healthy, 1)).toBeUndefined()

    const failedSources = new Set([direct.source_id])
    expect(findPluginStoreUpdate(plugin, [direct], failedSources)).toBeUndefined()
    expect(resolvePluginStoreUpdate(target, [direct], failedSources, 1)).toBeUndefined()
    for (const invalid of [
        { ...direct, install_type: 'github-release' },
        { ...direct, repository: 'https://fixture@github.com/fixture/plugin' },
    ]) {
        expect(findPluginStoreUpdate(plugin, [invalid], healthy)).toBeUndefined()
        expect(resolvePluginStoreUpdate(pluginStoreUpdateTarget(invalid, 1), [invalid], healthy, 1)).toBeUndefined()
    }
})

test('opens update confirmation only for the selected catalog snapshot', () => {
    const open = mock()
    const notify = mock()
    const handledUpdateRoute = { current: '' }
    const target = pluginStoreUpdateTarget(pluginEntry, 1)
    const scope = {
        location: { key: 'fixture', state: { pluginUpdate: target } },
        isRecord: (value: unknown) => typeof value === 'object' && value !== null,
        data: { plugins: [pluginEntry] },
        error: '',
        loading: false,
        authGeneration: 1,
        isCurrentConnection: () => true,
        isPluginOperationBusy: () => false,
        handledUpdateRoute,
        resolvePluginStoreUpdate,
        openInstallOptions: open,
        showNotification: notify,
        t: (key: string) => key,
    }
    const confirm = sourceCallback<() => void>('pages/PluginStorePage.tsx', 'openRequestedUpdate', scope)
    confirm()
    confirm()
    expect(open.mock.calls).toEqual([[pluginEntry]])
    expect(notify).not.toHaveBeenCalled()
    scope.location.key = 'changed'
    scope.data.plugins = [{ ...pluginEntry, version: 'v3.0.0' }]
    confirm()
    expect(open.mock.calls).toEqual([[pluginEntry]])
    expect(notify).toHaveBeenCalledWith('plugin_store.update_unavailable', 'warning')
})

test('the two plugin pages share one write or refresh owner per connection', async () => {
    let generation = 1
    const auth = spyOn(apiClient, 'getAuthGeneration').mockImplementation(() => generation)
    const release = beginPluginOperation(generation)
    try {
        expect(release).toBeFunction()
        expect(isPluginOperationBusy(generation)).toBe(true)
        expect(beginPluginOperation(generation)).toBeUndefined()
        const loadStore = mock(async () => {})
        const refresh = sourceCallback<() => Promise<void>>('pages/PluginStorePage.tsx', 'refreshStore', {
            authGeneration: generation,
            beginPluginOperation,
            loadStore,
            isCurrentConnection: () => true,
            showNotification: noop,
            t: (key: string) => key,
        })
        await refresh()
        expect(loadStore).not.toHaveBeenCalled()
        generation = 2
        const releaseNew = beginPluginOperation(generation)
        try {
            expect(releaseNew).toBeFunction()
            release?.()
            expect(isPluginOperationBusy(2)).toBe(true)
            expect(beginPluginOperation(1)).toBeUndefined()
        } finally {
            releaseNew?.()
        }
        expect(isPluginOperationBusy(2)).toBe(false)
    } finally {
        release?.()
        auth.mockRestore()
    }
})

test('the login splash requires a committed encrypted session candidate, never a remembered-key marker alone', () => {
    const eligible = (credential: string | null, { intentMatches = true, invalidated = false } = {}) =>
        sourceCallback<() => boolean>('stores/useAuthStore.ts', 'hasSavedManagementSession', {
            useAuthStore: {
                getState: () => ({
                    isAuthenticated: false,
                    sessionRestoreStatus: 'idle',
                }),
            },
            isSecureStorageProtected: () => true,
            hasBrowserInvalidationBarrier: () => invalidated,
            hasRememberedLoginMarker: () => true,
            readAuthStorageTransaction: () => ({
                status: 'value',
                value: 'synthetic-transaction',
            }),
            matchAuthStorageIntent: () => (intentMatches ? 'match' : 'mismatch'),
            authTransactionStorage: () => ({
                getItem: (key: string) => (key === 'credentials' ? credential : null),
            }),
            STORAGE_KEY_AUTH_CREDENTIALS: 'credentials',
            isProtectedStorageValue,
        })()
    const encrypted = 'enc::v3::synthetic-fixture'
    expect(eligible(null)).toBe(false)
    expect(eligible('plain::synthetic-fixture')).toBe(false)
    expect(eligible(encrypted)).toBe(true)
    expect(eligible(encrypted, { intentMatches: false })).toBe(false)
    expect(eligible(encrypted, { invalidated: true })).toBe(false)
})

for (const failed of [false, true]) {
    const outcome = failed ? 'failed' : 'successful'
    test(`a ${outcome} catalog refresh returning after A→B→A stays on the old connection`, async () => {
        let generation = 1
        const response = Promise.withResolvers<unknown>()
        const refreshCatalog = mock(() => response.promise)
        const fetchRuntimeModels = mock(async () => {})
        const fetchCatalogMeta = mock(async () => {})
        const showNotification = mock()
        const addPersistentNotification = mock()
        const setCatalogMeta = mock()
        const setCatalogMetaError = mock()
        const setCatalogRefreshResults = mock()
        const refresh = sourceCallback<() => Promise<void>>('pages/SystemPage.tsx', 'handleCatalogRefresh', {
            catalogInFlight: { current: null },
            catalogRequest: { current: 0 },
            pageLayerStatus: 'current',
            auth: { connectionStatus: 'connected' },
            authGeneration: 1,
            apiClient: { getAuthGeneration: () => generation },
            modelCatalogApi: { refresh: refreshCatalog },
            fetchRuntimeModels,
            fetchCatalogMeta,
            setCatalogMeta,
            setCatalogMetaError,
            setCatalogRefreshResults,
            showNotification,
            addPersistentNotification,
            setCatalogRefreshing: noop,
            getErrorMessage: () => 'Synthetic failure',
        })
        const pending = refresh()
        await refresh()
        expect(refreshCatalog).toHaveBeenCalledTimes(1)
        generation = 3
        const data = { catalogs: { catalog: { refreshed: !failed } } }
        if (failed) {
            response.reject(Object.assign(new Error('Synthetic failure'), { data, status: 502 }))
        } else {
            response.resolve(data)
        }
        await pending
        for (const publish of [
            fetchRuntimeModels,
            fetchCatalogMeta,
            showNotification,
            addPersistentNotification,
            setCatalogMeta,
            setCatalogMetaError,
            setCatalogRefreshResults,
        ]) {
            expect(publish).not.toHaveBeenCalled()
        }
    })
}

test('client key changes refuse to remove an aliased provider map', () => {
    const yaml = `shared: &provider
  api-key-entries:
    - key: fixture-provider
auth:
  providers:
    config-api-key: *provider
`
    const { values, apiKeysStorage } = decodeVisualConfigYaml(yaml)
    expect(values.apiKeysText).toBe('fixture-provider')
    expect(() =>
        encodeVisualConfigYaml(yaml, { ...values, apiKeysText: 'fixture-provider-new' }, values, apiKeysStorage)
    ).toThrow(SharedConfigYamlValueError)
})

test('the raw-log checkbox is associated with its localized explanation', () => {
    const file = 'pages/LogsPage.tsx'
    const scope = {
        React: { createElement },
        ToggleSwitch,
        rawLogsDescription: 'Original log text',
        rawLogsDescriptionId: 'synthetic-raw-description',
        showRawLogs: false,
        styles: {},
        IconCode: () => null,
        TOOLBAR_ICON_SIZE: sourceInitializer(file, 'TOOLBAR_ICON_SIZE', {}),
        t: () => 'Show raw logs',
    }
    const toggle = sourceExpression<ReactElement>(
        file,
        (node, tree) =>
            ts.isJsxSelfClosingElement(node) &&
            node.tagName.getText(tree) === 'ToggleSwitch' &&
            node.getText(tree).includes('checked={showRawLogs}'),
        scope
    )
    const help = sourceExpression<ReactElement>(
        file,
        (node, tree) =>
            ts.isJsxElement(node) &&
            node.openingElement.getText(tree) ===
                // language=TEXT format=false
                '<span id={rawLogsDescriptionId} hidden>',
        scope
    )
    expect(renderToStaticMarkup(toggle)).toContain('aria-describedby="synthetic-raw-description"')
    expect(renderToStaticMarkup(help)).toContain('id="synthetic-raw-description" hidden="">Original log text')
})

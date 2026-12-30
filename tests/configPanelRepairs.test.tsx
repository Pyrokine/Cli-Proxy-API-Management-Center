import { type ConfigFieldSearchEntry, searchConfigFields } from '@/components/config/configSearchIndex'
import { VisualConfigEditor } from '@/components/config/VisualConfigEditor'
import { PluginStoreAuthEditor } from '@/components/config/VisualConfigEditorBlocks'
import { YamlConfigFieldRows } from '@/components/config/YamlConfigFields'
import { getVisualConfigValidationErrors } from '@/hooks/useVisualConfig'
import {
    decodeVisualConfigYaml,
    encodeVisualConfigYaml,
    getConfigRestartFields,
    patchKnownYamlFields,
    readVisualYamlFieldCatalog,
    SharedConfigYamlValueError,
} from '@/hooks/visualConfigCodec'
import { listYamlConfigFields, VISUAL_YAML_FIELDS, yamlConfigField } from '@/hooks/visualConfigFields'
import i18n from '@/i18n'
import { findYamlFieldRange, findYamlSearchMatch } from '@/pages/configYamlSearch'
import { normalizeConfigResponse } from '@/services/api/transformers'
import type { ServerFeatureFlags } from '@/services/api/version'
import type { RequestScopedErrorRule } from '@/types'
import type { VisualConfigRuntimeInfo, VisualConfigValues } from '@/types/visualConfig'
import { configYamlParseText } from '@/utils/configYaml'
import { EditorState } from '@codemirror/state'
import { expect, mock, test } from 'bun:test'
import React, { type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { isMap, isNode, isScalar, isSeq, parse, parseAllDocuments, parseDocument, visit } from 'yaml'
import { sourceCallback, sourceInitializer } from './sourceCallbacks'

function editYaml(source: string, change: (values: VisualConfigValues) => void) {
    const baseline = decodeVisualConfigYaml(source)
    const values = structuredClone(baseline.values)
    change(values)
    return encodeVisualConfigYaml(source, values, baseline.values, baseline.apiKeysStorage, source)
}

function renderEditor(
    values: VisualConfigValues,
    runtimeInfo?: VisualConfigRuntimeInfo,
    serverFeatures?: ServerFeatureFlags
) {
    const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => 'full' } })
    try {
        return renderToStaticMarkup(
            <VisualConfigEditor
                values={values}
                runtimeInfo={runtimeInfo}
                serverFeatures={serverFeatures}
                onChange={() => {}}
            />
        )
    } finally {
        if (storage) {
            Object.defineProperty(globalThis, 'localStorage', storage)
        } else {
            Reflect.deleteProperty(globalThis, 'localStorage')
        }
    }
}

test('GPT native compaction defaults off and only edits its own Claude Code setting', () => {
    const source = 'claude-code:\n  disable-cloaking-model-list: true\n  other: keep # untouched\n'
    const defaults = decodeVisualConfigYaml(source).values
    expect(defaults.claudeCodeGptNativeCompaction).toBe(false)
    expect(defaults.yamlFields['claude-code.gpt-native-compaction']).toEqual({ source: 'default', value: false })
    const unrelated = editYaml(source, values => {
        values.debug = true
    })
    expect(unrelated).not.toContain('gpt-native-compaction')

    let yaml = source
    for (const enabled of [true, false]) {
        yaml = editYaml(yaml, values => {
            values.claudeCodeGptNativeCompaction = enabled
        })
        expect(parse(yaml)).toEqual({
            'claude-code': { 'disable-cloaking-model-list': true, other: 'keep', 'gpt-native-compaction': enabled },
        })
        expect(yaml).toContain('# untouched')
        const { values } = decodeVisualConfigYaml(yaml)
        expect(values.claudeCodeGptNativeCompaction).toBe(enabled)
        const field = renderEditor(values).split('id="cfg-field-claudeCodeGptNativeCompaction"')[1]
        const input = field?.match(/<input\b[^>]*>/)?.[0] ?? ''
        expect(input).toContain('type="checkbox"')
        expect(input.includes('checked=""')).toBe(enabled)
    }
})

test('GPT native compaction is searchable and explains the handoff before activation in every locale', async () => {
    const values = decodeVisualConfigYaml('debug: false\n').values
    const path = 'claude-code.gpt-native-compaction'
    const previous = i18n.language
    try {
        for (const locale of ['en', 'zh-CN', 'zh-TW', 'ru']) {
            await i18n.changeLanguage(locale)
            const [entry] = searchConfigFields(path, i18n.t, values.yamlFields)
            expect(entry).toMatchObject({ fieldId: 'claudeCodeGptNativeCompaction', sectionId: 'advanced' })
            const label = i18n.getResource(locale, 'translation', entry!.labelKey)
            const flag = 'CLAUDE_CODE_GATEWAY_HINT_HEADERS=1'
            for (const query of [label, flag, '/compact']) {
                expect(searchConfigFields(query, i18n.t, values.yamlFields)[0]).toEqual(entry)
            }
            const field =
                renderEditor(values).split(`id="cfg-field-${entry!.fieldId}"`)[1]?.split('id="cfg-field-')[0] ?? ''
            expect(field).toContain('aria-describedby=')
            expect(field).not.toContain('checked=""')
            for (const term of [label, 'GPT-6.3 Astra', 'Codex OAuth', 'Home', flag, '30', 'CPA', '/compact']) {
                expect(field).toContain(term)
            }
            for (const suffix of ['benefits', 'hint', 'setup', 'risks', 'expiry', 'handoff']) {
                const text = i18n.getResource(locale, 'translation', `${entry!.labelKey}_${suffix}`)
                expect(text).toBeTruthy()
                expect(field).toContain(text)
            }
        }
    } finally {
        await i18n.changeLanguage(previous)
    }
})

test('native compaction starts collapsed and opens the complete guide before changing the draft', () => {
    const file = 'components/config/VisualConfigEditor.tsx'
    const sectionT = (key: string) => i18n.t(`config_management.visual.sections.${key}`)
    const markup = renderEditor(decodeVisualConfigYaml('').values)
    const field = markup.split('id="cfg-field-claudeCodeGptNativeCompaction"')[1].split('id="cfg-field-')[0]
    const [brief, details] = field.split('<details')
    expect(brief).toContain(sectionT('advanced.gpt_native_compaction_benefits'))
    expect(details.split('>')[0]).not.toContain('open=')
    expect(details).toContain('/compact')
    expect(markup.split(sectionT('system.plugins_enabled_desc'))).toHaveLength(2)

    const changes: unknown[] = []
    const confirmations: { message: ReactNode; onConfirm: () => void }[] = []
    const scope = { React, sectionT, styles: {}, FieldMeta: 'div' }
    const toggle = sourceInitializer<(enabled: boolean) => void>(file, 'handleCompactionChange', {
        ...scope,
        compactionDetails: sourceInitializer(file, 'compactionDetails', scope),
        useNotificationStore: {
            getState: () => ({
                showConfirmation: (dialog: (typeof confirmations)[number]) => confirmations.push(dialog),
            }),
        },
        onChange: (value: unknown) => changes.push(value),
    })
    toggle(true)
    expect(changes).toEqual([])
    expect(confirmations).toHaveLength(1)
    const message = renderToStaticMarkup(confirmations[0].message)
    for (const suffix of ['benefits', 'hint', 'setup', 'risks', 'expiry', 'handoff']) {
        expect(message).toContain(sectionT(`advanced.gpt_native_compaction_${suffix}`))
    }
    confirmations[0].onConfirm()
    toggle(false)
    expect(confirmations).toHaveLength(1)
    expect(changes).toEqual([{ claudeCodeGptNativeCompaction: true }, { claudeCodeGptNativeCompaction: false }])
})

test('R-640 renders and locates deployment controls only on a supporting server, with defaults and hints', async () => {
    const baseline = decodeVisualConfigYaml('port: 8317\n').values
    const previous = i18n.language
    await i18n.changeLanguage('en')
    try {
        const features = { deployment_config_settings: true }
        const current = renderEditor(baseline, undefined, features)
        const older = renderEditor(baseline)
        const defaults = {
            'max-request-body-bytes': '0',
            'response-compression.enabled': false,
            'response-compression.min-bytes': '1024',
            'codex.upstream-request-compression': false,
            'codex.upstream-request-compression-min-bytes': '1024',
            'codex.websocket-compression': undefined,
            'claude.tool-search': false,
            'claude.server-side-fallback': false,
            'client.claude.show-codex-commentary': false,
            'client.codex.web-search-result-cache.enabled': false,
            'client.codex.web-search-result-cache.ttl': '24h',
            'client.codex.web-search-result-cache.limit': '1024',
            'codex-siwc-client-id': '',
        }
        for (const [path, value] of Object.entries(defaults)) {
            expect(baseline.yamlFields[path]?.value).toBe(value)
            expect(current).toContain(`id="cfg-field-${path}"`)
            expect(older).not.toContain(`id="cfg-field-${path}"`)
            const entries = searchConfigFields(path, i18n.t, baseline.yamlFields, false, false, features)
            expect(entries[0]).toMatchObject({ fieldId: path, sectionId: 'advanced' })
            expect(entries[0]?.sourceField).toBeUndefined()
            expect(current).toContain(i18n.t(entries[0]!.labelKey))
            expect(i18n.exists(entries[0]!.hintKey!)).toBe(true)
            expect(searchConfigFields(path, i18n.t, baseline.yamlFields).some(entry => entry.fieldId === path)).toBe(
                false
            )
        }
        expect(current).toContain('SSE events do not wait for this threshold.')
        expect(current).toContain('provider-issued oaiapp_ ID')
    } finally {
        await i18n.changeLanguage(previous)
    }
})

test('R-640 shows the new settings only for their own server features, including in search', async () => {
    const affinity = 'routing.session-affinity-rebind-on'
    const tls = 'tls-handshake-timeout-seconds'
    const pause = 'antigravity.tos-pause-window'
    const values = decodeVisualConfigYaml(`routing: {session-affinity-rebind-on: quota}\n${tls}: 7\n`).values
    const previous = i18n.language
    await i18n.changeLanguage('en')
    try {
        const oldFeatures = { deployment_config_settings: true }
        const old = renderEditor(values, undefined, oldFeatures)
        const homeFeatures = {
            ...oldFeatures,
            tls_handshake_timeout: true,
            session_affinity_rebind: false,
            antigravity_tos_pause: false,
        }
        const home = renderEditor(values, undefined, homeFeatures)
        const localFeatures = { ...homeFeatures, session_affinity_rebind: true, antigravity_tos_pause: true }
        const local = renderEditor(values, undefined, localFeatures)
        for (const path of [affinity, tls, pause]) {
            expect(old).not.toContain(`id="cfg-field-${path}"`)
            expect(
                searchConfigFields(path, i18n.t, values.yamlFields, false, false, oldFeatures).some(
                    entry => entry.fieldId === path
                )
            ).toBe(false)
            expect(local).toContain(`id="cfg-field-${path}"`)
            expect(searchConfigFields(path, i18n.t, values.yamlFields, false, false, localFeatures)[0]?.fieldId).toBe(
                path
            )
        }
        expect(home).not.toContain(`id="cfg-field-${affinity}"`)
        expect(home).not.toContain(`id="cfg-field-${pause}"`)
        expect(home).toContain(`id="cfg-field-${tls}"`)
        expect(local).toContain('value="quota" selected')
        expect(local).toContain('Keep any credential that is still eligible')
        expect(local).toContain('max="9223372036"')
        for (const locale of ['en', 'zh-CN', 'zh-TW', 'ru']) {
            for (const key of [
                'session_affinity_rebind_label',
                'session_affinity_rebind_hint',
                'session_affinity_rebind_any',
                'session_affinity_rebind_quota',
                'session_affinity_rebind_never',
                'tls_handshake_timeout_label',
                'tls_handshake_timeout_hint',
                'antigravity_tos_pause_label',
                'antigravity_tos_pause_hint',
            ]) {
                expect(typeof i18n.getResource(locale, 'translation', `config_management.yaml_fields.${key}`)).toBe(
                    'string'
                )
            }
        }
    } finally {
        await i18n.changeLanguage(previous)
    }
})

test('management session lifetime appears in remote management only when the server advertises it', async () => {
    const path = 'remote-management.session-ttl-seconds'
    const values = decodeVisualConfigYaml('port: 8317\n').values
    const features = { management_session_ttl: true, deployment_config_settings: false }
    const previous = i18n.language
    await i18n.changeLanguage('en')
    try {
        const current = renderEditor(values, undefined, features)
        const anchor = `id="cfg-field-${path}"`
        const remote = current.slice(
            current.indexOf('id="cfg-field-rmAllowRemote"'),
            current.indexOf('id="cfg-field-rmSecretKey"')
        )
        expect(remote).toContain(anchor)
        expect(current.split(anchor)).toHaveLength(2)
        expect(remote).toContain('Management session lifetime (seconds)')
        expect(remote).toContain('Enter 0 or leave blank to turn off time-based expiration.')
        expect(remote).toContain('Default: <code>0</code>')
        expect(remote).toContain('placeholder="0"')
        expect(remote).toContain('inputMode="numeric"')
        expect(searchConfigFields(path, i18n.t, values.yamlFields, false, false, features)[0]).toMatchObject({
            fieldId: path,
            sectionId: 'connectivity',
        })
        for (const older of [{}, { deployment_config_settings: true }]) {
            expect(renderEditor(values, undefined, older)).not.toContain(anchor)
            expect(searchConfigFields(path, i18n.t, values.yamlFields, false, false, older)).toEqual([])
        }
        for (const locale of ['en', 'zh-CN', 'zh-TW', 'ru']) {
            for (const key of ['label', 'hint']) {
                expect(
                    i18n.getResource(
                        locale,
                        'translation',
                        `config_management.yaml_fields.management_session_ttl_${key}`
                    )
                ).toEqual(expect.any(String))
            }
        }
    } finally {
        await i18n.changeLanguage(previous)
    }
})

test('management session lifetime serializes integers and keeps unedited YAML and comments', () => {
    const path = 'remote-management.session-ttl-seconds'
    const original = 'remote-management:\n  allow-remote: true # keep neighbor\n'
    expect(decodeVisualConfigYaml(original).values.yamlFields[path]).toEqual({ source: 'default', value: '0' })
    expect(
        editYaml(original, values => {
            values.yamlFieldEdits = { [path]: null }
        })
    ).toBe(original)
    for (const value of ['0', '3600', '9223372036']) {
        const saved = editYaml(original, values => {
            values.yamlFieldEdits = { [path]: value }
        })
        expect(parse(saved, { intAsBigInt: true })['remote-management']['session-ttl-seconds']).toBe(BigInt(value))
        expect(saved).toContain('allow-remote: true # keep neighbor')
        expect(decodeVisualConfigYaml(saved).values.yamlFields[path]).toEqual({ source: 'yaml', value })
    }
    const configured = `${original}  session-ttl-seconds: 120 # lifetime\n`
    expect(
        editYaml(configured, values => {
            values.yamlFieldEdits = { [path]: null }
        })
    ).toContain('session-ttl-seconds: 0 # lifetime')
    for (const value of ['-1', '1.5', '1e2', '-', '9223372037']) {
        expect(() =>
            editYaml(configured, values => {
                values.yamlFieldEdits = { [path]: value }
            })
        ).toThrow(path)
    }
})

test('R-640 saves the two settings without changing older YAML or overwriting another editor', () => {
    const affinity = 'routing.session-affinity-rebind-on'
    const tls = 'tls-handshake-timeout-seconds'
    const source =
        'routing:\n  session-affinity: true\n  session-affinity-rebind-on: quota # binding\n' +
        '  future: keep\ntls-handshake-timeout-seconds: 7 # handshake\n'
    const baseline = decodeVisualConfigYaml(source)
    const next = structuredClone(baseline.values)
    const encode = (latest: string) =>
        encodeVisualConfigYaml(latest, next, baseline.values, baseline.apiKeysStorage, source)
    expect(decodeVisualConfigYaml('{}').values.yamlFields[affinity]).toMatchObject({ source: 'default', value: 'any' })
    expect(decodeVisualConfigYaml('{}').values.yamlFields[tls]).toMatchObject({ source: 'default', value: '0' })
    next.debug = true
    const untouched = encode(source)
    expect(untouched).toContain('session-affinity-rebind-on: quota # binding')
    expect(untouched).toContain('tls-handshake-timeout-seconds: 7 # handshake')
    next.yamlFieldEdits = { [affinity]: 'never', [tls]: '9223372036' }
    const updated = encode(source.replace('future: keep', 'future: elsewhere'))
    expect(parse(updated, { intAsBigInt: true })).toMatchObject({
        routing: {
            'session-affinity': true,
            'session-affinity-rebind-on': 'never',
            future: 'elsewhere',
        },
        [tls]: 9223372036n,
    })
    expect(() => encode(source.replace('on: quota', 'on: any'))).toThrow(`${affinity} changed`)
    expect(() => encode(source.replace('seconds: 7', 'seconds: 8'))).toThrow(`${tls} changed`)
    expect(
        editYaml(updated, values => {
            values.yamlFieldEdits = { [tls]: null }
        })
    ).toContain('tls-handshake-timeout-seconds: 0 # handshake')
    for (const value of ['-1', '9223372037', '1.5']) {
        next.yamlFieldEdits = { [tls]: value }
        expect(() => encode(source)).toThrow(tls)
    }
    next.yamlFieldEdits = { [affinity]: 'QUOTA' }
    expect(() => encode(source)).toThrow(affinity)
})

test('R-640 sets and clears the Antigravity pause duration without changing other Antigravity settings', () => {
    const pause = 'antigravity.tos-pause-window'
    const source = 'antigravity:\n  tos-pause-window: 30m # pause\n  future: keep\n'
    const baseline = decodeVisualConfigYaml(source)
    expect(decodeVisualConfigYaml('{}').values.yamlFields[pause]).toMatchObject({ source: 'default', value: '0' })
    const next = structuredClone(baseline.values)
    next.yamlFieldEdits = { [pause]: '1h30m' }
    const encode = (latest: string) =>
        encodeVisualConfigYaml(latest, next, baseline.values, baseline.apiKeysStorage, source)
    const updated = encode(source.replace('future: keep', 'future: elsewhere'))
    expect(updated).toContain('tos-pause-window: 1h30m # pause')
    expect(updated).toContain('future: elsewhere')
    expect(() => encode(source.replace('30m', '45m'))).toThrow(`${pause} changed`)
    const cleared = editYaml(updated, values => {
        values.yamlFieldEdits = { [pause]: null }
    })
    expect(cleared).toContain('# pause')
    expect(parse(cleared)).toMatchObject({ antigravity: { 'tos-pause-window': null, future: 'elsewhere' } })
})

test('R-640 encodes sparse typed settings, preserves YAML, and refuses stale or shared edits', () => {
    const source = `port: 8317
response-compression:
  enabled: false # keep comment
  min-bytes: 0
  future: keep
codex: {websocket-compression: true}
claude: {server-side-fallback: false, future: keep}
client:
  codex:
    enable-apply-patch: true
    web-search-result-cache: {ttl: 30, limit: 8}
`
    const baseline = decodeVisualConfigYaml(source)
    expect(baseline.values.yamlFields['response-compression.min-bytes']?.effective).toBe('1024')
    const next = structuredClone(baseline.values)
    next.yamlFieldEdits = {
        'max-request-body-bytes': '9007199254740993',
        'response-compression.enabled': true,
        'codex.websocket-compression': false,
        'client.codex.web-search-result-cache.limit': '32',
        'claude.tool-search': true,
        'claude.server-side-fallback': true,
    }
    const edit = (latest: string) =>
        encodeVisualConfigYaml(latest, next, baseline.values, baseline.apiKeysStorage, source)
    const output = edit(source.replace('min-bytes: 0', 'min-bytes: 8192'))
    expect(output).toContain('enabled: true # keep comment')
    expect(output).toContain('future: keep')
    const persisted = parse(output, { intAsBigInt: true })
    expect(persisted['max-request-body-bytes']).toBe(9007199254740993n)
    expect(persisted['response-compression']['min-bytes']).toBe(8192n)
    expect(persisted.codex['websocket-compression']).toBe(false)
    expect(persisted.client.codex['enable-apply-patch']).toBe(true)
    expect(persisted.client.codex['web-search-result-cache']).toEqual({ ttl: 30n, limit: 32n })
    expect(persisted.claude).toMatchObject({ 'tool-search': true, 'server-side-fallback': true, future: 'keep' })
    expect(
        parse(
            editYaml(output, values => {
                values.yamlFieldEdits = { 'claude.server-side-fallback': false }
            })
        ).claude['server-side-fallback']
    ).toBe(false)
    expect(
        parse(
            editYaml(output, values => {
                values.yamlFieldEdits = { 'codex.websocket-compression': null }
            })
        ).codex['websocket-compression']
    ).toBeNull()
    expect(() => edit(source.replace('limit: 8', 'limit: 16'))).toThrow('web-search-result-cache.limit changed')
    next.yamlFieldEdits = { 'max-request-body-bytes': '4.5' }
    expect(() => edit(source)).toThrow('max-request-body-bytes must be an integer')
    next.yamlFieldEdits = { 'max-request-body-bytes': '9223372036854775808' }
    expect(() => edit(source)).toThrow('64-bit range')
    const shared = 'defaults: &defaults {claude: {model-level-cooling: true}}\n<<: *defaults\n'
    expect(readVisualYamlFieldCatalog(shared)['claude.tool-search']).toMatchObject({ shared: true })
    expect(() =>
        editYaml(shared, values => {
            values.yamlFieldEdits = { 'claude.tool-search': true }
        })
    ).toThrow('read-only')
})

test('CI-12 finds the caret match first and visits each adjacent or overlapping match in both directions', () => {
    let state = EditorState.create({ doc: 'aaAA\nxxAA\n' })
    for (const [direction, repeat, from, current] of [
        ['next', false, 0, 1],
        ['next', true, 1, 2],
        ['next', true, 2, 3],
        ['next', true, 7, 4],
        ['next', true, 0, 1],
        ['prev', true, 7, 4],
        ['prev', true, 2, 3],
        ['prev', true, 1, 2],
    ] as const) {
        const result = findYamlSearchMatch(state, 'aa', direction, repeat)
        expect(result).toEqual({ from, to: from + 2, current, total: 4 })
        state = state.update({ selection: { anchor: result!.from, head: result!.to } }).state
    }
    state = state.update({ selection: { anchor: 2 } }).state
    expect(findYamlSearchMatch(state, 'aa', 'next', false)?.from).toBe(2)
    expect(findYamlSearchMatch(state, 'aa', 'prev', false)?.from).toBe(2)
    expect(findYamlSearchMatch(EditorState.create({ doc: 'aaaa' }), 'zz', 'next', false)).toBeNull()
    expect(findYamlSearchMatch(EditorState.create({ doc: 'İ: aa' }), 'aa', 'next', false)).toEqual({
        from: 3,
        to: 5,
        current: 1,
        total: 1,
    })
})

test('CI-03 patches actual OAuth rule text and preserves the untouched rows, comments, and exact numbers', () => {
    const source = `oauth-settings:
  codex:
    - name: first
      max-context-length: 1024 # context
    - name: second # keep setting
      future: 9007199254740993

oauth-request-scoped-errors:
  codex:
    - status: 429 # status comment
      match:
        - wait # condition one
        - retry # condition two
      action: continue
      future: 9007199254740993
    - status: 500 # keep error
      match: [error]
      action: stop

oauth-excluded-models:
  codex:
    - first # keep exclusion
    - second
`
    const output = editYaml(source, values => {
        const settings = parseDocument(values.oauthSettingsText, { intAsBigInt: true })
        settings.setIn(['codex', 0, 'max-context-length'], 3072)
        values.oauthSettingsText = settings.toString()
        const errors = parseDocument(values.oauthRequestScopedErrorsText, { intAsBigInt: true })
        const update = sourceInitializer<
            (provider: string, previous: RequestScopedErrorRule[], next: RequestScopedErrorRule[]) => void
        >('components/config/OAuthConfigFields.tsx', 'updateErrorRules', {
            cloneForEdit: () => errors.clone(),
            isMap,
            isSeq,
            patchKnownYamlFields,
            onChange: (text: string) => {
                values.oauthRequestScopedErrorsText = text
            },
        })
        const original = [
            { status: 429, match: ['wait', 'retry'], action: 'continue' },
            { status: 500, match: ['error'], action: 'stop' },
        ]
        update('codex', original, [{ ...original[0], match: ['wait', 'again'] }, original[1]])
        values.oauthExcludedModelsText =
            '# history\n\n' +
            values.oauthExcludedModelsText.replace('  - second', '  - third # new note') +
            '\n# after rules\n'
    })
    for (const comment of [
        'context',
        'keep setting',
        'status comment',
        'condition one',
        'condition two',
        'keep error',
        'keep exclusion',
        'new note',
        'history',
        'after rules',
    ]) {
        expect(output).toContain(`# ${comment}`)
    }
    const data = parse(output, { intAsBigInt: true })
    expect(data['oauth-settings'].codex[0]['max-context-length']).toBe(3072n)
    expect(data['oauth-settings'].codex[1].future).toBe(9007199254740993n)
    expect(data['oauth-request-scoped-errors'].codex[0]).toMatchObject({
        match: ['wait', 'again'],
        future: 9007199254740993n,
    })
    expect(data['oauth-excluded-models'].codex).toEqual(['first', 'third'])
    const before = decodeVisualConfigYaml(source).values
    expect(
        getVisualConfigValidationErrors(decodeVisualConfigYaml(output).values, before).oauthSettingsText
    ).toBeUndefined()
    const empty = editYaml(source, values => {
        values.oauthExcludedModelsText = '# no exclusions\n'
    })
    expect(parse(empty)['oauth-excluded-models']).toBeNull()
    expect(decodeVisualConfigYaml(empty).values.oauthExcludedModelsText).toContain('# no exclusions')
})

test('CI-03 applies one API-key policy or repository auth change without rebuilding sibling rules', () => {
    const source = `api-key-rules:
  fixture-a:
    providers: [codex] # keep providers
    blocked-models: [old]
    future: false
  fixture-b:
    providers: [claude] # keep key b
    future-label: 0
plugins:
  store-auth:
    - match: https://fixtures.invalid/a/ # keep match a
      type: bearer
      apply_to: [metadata]
      token-env: FIXTURE_A
      future: 0
    - match: https://fixtures.invalid/b/ # keep match b
      type: bearer
      token-env: FIXTURE_B
      future: false
`
    const output = editYaml(source, values => {
        values.apiKeyRules['fixture-a'].blockedModels = ['new']
        values.pluginStoreAuth[0].tokenEnv = 'FIXTURE_CHANGED'
        values.pluginStoreAuth[0].applyTo = ['registry']
    })
    for (const comment of ['keep providers', 'keep key b', 'keep match a', 'keep match b']) {
        expect(output).toContain(`# ${comment}`)
    }
    const data = parse(output)
    expect(data['api-key-rules']).toMatchObject({
        'fixture-a': { 'blocked-models': ['new'], future: false },
        'fixture-b': { providers: ['claude'], 'future-label': 0 },
    })
    expect(data.plugins['store-auth']).toMatchObject([
        {
            'token-env': 'FIXTURE_CHANGED',
            'apply-to': ['registry'],
            future: 0,
        },
        { 'token-env': 'FIXTURE_B', future: false },
    ])
    expect(data.plugins['store-auth'][0]).not.toHaveProperty('apply_to')
})

test('API-key policies show inherited limits and reject clearing them in the form', () => {
    const source = `policy: &policy {providers: [codex], limits: [{tokens: 9007199254740993}]}
api-key-rules:
  fixture-a:
    <<: *policy
    blocked-models: [old]
`
    const rules = decodeVisualConfigYaml(source).values.apiKeyRules
    expect(rules['fixture-a']).toMatchObject({ providers: ['codex'], limits: [{ tokens: '9007199254740993' }] })
    const output = editYaml(source, values => {
        values.apiKeyRules['fixture-a'].blockedModels = ['new']
    })
    expect(output).toContain('<<: *policy')
    expect(parse(output, { merge: true, intAsBigInt: true })['api-key-rules']['fixture-a']).toEqual({
        'blocked-models': ['new'],
        providers: ['codex'],
        limits: [{ tokens: 9007199254740993n }],
    })

    const override = editYaml(output, values => {
        values.apiKeyRules['fixture-a'].providers = ['gemini']
    })
    expect(decodeVisualConfigYaml(override).values.apiKeyRules['fixture-a'].providers).toEqual(['gemini'])
    for (const yaml of [output, override]) {
        expect(() =>
            editYaml(yaml, values => {
                values.apiKeyRules['fixture-a'].providers = []
            })
        ).toThrow(SharedConfigYamlValueError)
    }
})

test('a locally edited OAuth settings rule retains its merge key and inherited values', () => {
    const source = `oauth-settings:
  codex:
    - &base {name: first, future: 9007199254740993, max-context-length: 1024}
    - {<<: *base, name: second}
`
    const output = editYaml(source, values => {
        const before = structuredClone(values)
        expect(values.oauthSettingsText).toContain('<<: *base')
        const settings = parseDocument(values.oauthSettingsText, { merge: true, intAsBigInt: true })
        settings.setIn(['codex', 1, 'alias'], 'edited')
        values.oauthSettingsText = settings.toString()
        expect(getVisualConfigValidationErrors(values, before).oauthSettingsText).toBeUndefined()
    })
    expect(output).toContain('<<: *base')
    expect(parse(output, { merge: true, intAsBigInt: true })['oauth-settings'].codex[1]).toEqual({
        name: 'second',
        alias: 'edited',
        future: 9007199254740993n,
        'max-context-length': 1024n,
    })
})

test('editing an OAuth section reference requires source mode and preserves the exact shared mapping', () => {
    const source = `shared: &rules {codex: [{name: example, future: 9007199254740993}]}
oauth-settings: *rules
`
    expect(decodeVisualConfigYaml(source).values.oauthSettingsText).toBe('*rules')
    expect(() =>
        editYaml(source, values => {
            values.oauthSettingsText = 'codex: [{name: example, alias: edited, future: 9007199254740993}]'
        })
    ).toThrow(SharedConfigYamlValueError)
    const output = editYaml(source, values => {
        values.debug = true
    })
    expect(output).toContain('oauth-settings: *rules')
    expect(parse(output, { intAsBigInt: true })['oauth-settings'].codex[0].future).toBe(9007199254740993n)
})

test('CI-05 refuses an ordinary change to a referenced anchor, and keeps unrelated edits available', () => {
    const source = 'debug: &shared false\nlogging-to-file: *shared\nport: 8317\n'
    expect(() =>
        editYaml(source, values => {
            values.debug = true
        })
    ).toThrow(SharedConfigYamlValueError)
    expect(
        parse(
            editYaml(source, values => {
                values.port = '8318'
            })
        )
    ).toMatchObject({
        debug: false,
        'logging-to-file': false,
        port: 8318,
    })
    expect(
        parse(
            editYaml(source, values => {
                values.loggingToFile = true
            })
        )
    ).toMatchObject({
        debug: false,
        'logging-to-file': true,
    })
    expect(
        parse(
            editYaml('debug: &unused false\n', values => {
                values.debug = true
            })
        ).debug
    ).toBe(true)
})

test('CI-06 finds every missing canonical YAML path and renders the owning field anchors and quota links', () => {
    const paths = {
        'routing.session-affinity-ttl': 'routingSessionAffinityTTL',
        'enable-gemini-cli-endpoint': 'enableGeminiCliEndpoint',
        'passthrough-headers': 'passthroughHeaders',
        'pprof.addr': 'pprofAddr',
        'usage-statistics-file': 'usageStatisticsFile',
        'usage-retention.days': 'usageRetentionDays',
        'usage-retention.max-db-size-mb': 'usageRetentionMaxDbSizeMb',
        'usage-retention.warning-threshold-pct': 'usageRetentionWarningThresholdPct',
        'model-refresh-interval': 'modelRefreshInterval',
        'api-key-aliases': 'apiKeys',
    }
    const markup = renderEditor(decodeVisualConfigYaml('debug: false\n').values)
    for (const [path, id] of Object.entries(paths)) {
        expect(searchConfigFields(path, i18n.getFixedT('en')).find(entry => entry.fieldId === id)).toBeDefined()
        expect(markup.split(`id="cfg-field-${id}"`)).toHaveLength(2)
    }
    const fields = VISUAL_YAML_FIELDS.filter(field => field.path[0] === 'quota-refresh')
    const quota = renderToStaticMarkup(
        <MemoryRouter>
            <YamlConfigFieldRows fields={fields} states={{}} />
        </MemoryRouter>
    )
    expect(fields.map(({ id }) => id)).toEqual([
        'quota-refresh',
        'quota-refresh.enabled',
        'quota-refresh.interval',
        'quota-refresh.max-interval',
    ])
    for (const { id } of fields) {
        const destination = '/credentials?tab=inspection#quota-refresh-settings'
        expect(searchConfigFields(id, key => key)[0]?.destination).toBe(destination)
        expect(quota).toContain(`href="${destination}"`)
    }
})

test('CI-07 uses canonical values and compatibility aliases without migrating ignored keys', () => {
    const source = `remote-management:
  panel-repo: fixture/old # preserve old
  disable-auto-update-panel: true
routing:
  sessionAffinity: true
  sessionAffinityTTL: 17m
streaming:
  nonstream-keepalive-interval: 25
`
    const { values } = decodeVisualConfigYaml(source)
    expect(values).toMatchObject({
        rmPanelRepo: '',
        rmAutoUpdatePanel: false,
        routingSessionAffinity: false,
        routingSessionAffinityTTL: '',
        streaming: { nonstreamKeepaliveInterval: '' },
    })
    expect(values.yamlFields['routing.sessionAffinity']?.value).toBe(true)
    const markup = renderEditor(values)
    expect(markup).toContain('routing.sessionAffinityTTL')
    expect(markup).toContain('remote-management.panel-repo')
    const output = editYaml(source, draft => {
        draft.rmPanelRepo = 'https://fixtures.invalid/active'
        draft.routingSessionAffinity = true
        draft.routingSessionAffinityTTL = '4m'
        draft.streaming.nonstreamKeepaliveInterval = '0'
    })
    expect(output).toContain('# preserve old')
    expect(parse(output)).toMatchObject({
        routing: {
            sessionAffinity: true,
            sessionAffinityTTL: '17m',
            'session-affinity': true,
            'session-affinity-ttl': '4m',
        },
        streaming: { 'nonstream-keepalive-interval': 25 },
        'nonstream-keepalive-interval': 0,
    })
    expect(
        decodeVisualConfigYaml('routing: {claude-code-session-affinity: true}\n').values.routingSessionAffinity
    ).toBe(true)
    expect(
        decodeVisualConfigYaml('routing: {claude-code-session-affinity: true, session-affinity: false}\n').values
            .routingSessionAffinity
    ).toBe(false)
})

test('CI-08 identifies only changed startup settings, including semantic aliases and omitted defaults', () => {
    expect(getConfigRestartFields('debug: false\n', 'debug: true\nport: 0\nmodel-refresh-interval: 3\n')).toEqual([])
    expect(
        getConfigRestartFields(
            'fixture: &host 127.0.0.1\nhost: *host\nport: 8317\n',
            'fixture: &host 0.0.0.0\nhost: *host\nport: 8318\ntls: {enable: true, cert: c, key: k, ' +
                'http-redirect-port: 8080}\n' +
                'model-refresh-interval: 0\ncommercial-mode: true\n'
        )
    ).toEqual([
        'host',
        'port',
        'tls.enable',
        'tls.cert',
        'tls.key',
        'tls.http-redirect-port',
        'model-refresh-interval',
        'commercial-mode',
    ])
    const warnings = sourceInitializer<string[]>('pages/ConfigPage.tsx', 'previewWarnings', {
        getConfigRestartFields,
        useMemo: (read: () => unknown) => read(),
        t: i18n.getFixedT('en'),
        diffModalOpen: true,
        diffOriginalYaml: 'port: 8317\n',
        mergedYaml: 'port: 8318\ndebug: true\n',
        validationWarnings: ['Fixture server warning'],
    })
    expect(warnings).toEqual([
        'Fixture server warning',
        'These settings take effect after restarting the service: port',
    ])
})

test('CI-09 validates edited integers while retaining accepted legacy values in unrelated saves', () => {
    const source = 'port: 0\nredis-usage-queue-retention-seconds: 0\nerror-logs-max-files: -1\n'
    const { values } = decodeVisualConfigYaml(source)
    const changed = { ...values, oauthSettingsText: 'codex: [{name: fixture, max-context-length: 0}]' }
    expect(Object.values(getVisualConfigValidationErrors(changed, values)).filter(Boolean)).toEqual([])
    for (const [key, draft] of [
        ['port', '-1'],
        ['redisUsageQueueRetentionSeconds', '-1'],
        ['errorLogsMaxFiles', '-2'],
    ] as const) {
        expect(getVisualConfigValidationErrors({ ...changed, [key]: draft }, values)[key]).toBeDefined()
    }
    expect(
        parse(
            editYaml(source, draft => {
                draft.oauthSettingsText = changed.oauthSettingsText
            })
        )
    ).toMatchObject({
        port: 0,
        'redis-usage-queue-retention-seconds': 0,
        'error-logs-max-files': -1,
    })
})

test('CI-11 locates an OAuth field without changing the general editor preference', () => {
    const handleModeChange = mock()
    const setJumpRequest = mock()
    const jump = sourceCallback<(entry: ConfigFieldSearchEntry) => void>(
        'components/config/VisualConfigEditor.tsx',
        'handleResultJump',
        {
            ownerPath: '/credentials/oauth-config',
            handleModeChange,
            setJumpRequest,
            setSearchOpen: mock(),
            setActiveSectionId: mock(),
        }
    )
    jump(searchConfigFields('oauth-excluded-models', key => key)[0])
    expect(handleModeChange).not.toHaveBeenCalled()
    expect(setJumpRequest).toHaveBeenCalledWith({ fieldId: 'oauthExcludedModels', sectionId: 'advanced' })
})

test('CI-13 flags blank or newly cleared repository matches without deleting the saved rule', () => {
    const source = 'plugins: {store-auth: [{match: "https://fixtures.invalid/", type: bearer, token-env: FIXTURE}]}\n'
    const { values } = decodeVisualConfigYaml(source)
    const invalid = { ...values.pluginStoreAuth[0], match: ' ' }
    const newRule = { ...invalid, id: 'not-saved' }
    for (const pluginStoreAuth of [[invalid], [...values.pluginStoreAuth, newRule]]) {
        expect(getVisualConfigValidationErrors({ ...values, pluginStoreAuth }, values).pluginStoreAuth).toBe(
            'store_auth_match_required'
        )
        const markup = renderToStaticMarkup(
            <PluginStoreAuthEditor value={pluginStoreAuth} baseline={values.pluginStoreAuth} onChange={() => {}} />
        )
        expect(markup).toContain('aria-invalid="true"')
        expect(markup).toContain('required=""')
    }
    expect(() =>
        editYaml(source, draft => {
            draft.pluginStoreAuth = [invalid]
        })
    ).toThrow('Match URL prefix is required')
    expect(
        parse(
            editYaml(source, draft => {
                draft.pluginStoreAuth = []
            })
        )
    ).toEqual({})
})

test('CI-14 displays the active threshold while accepting YAML zero as the default', async () => {
    const values = decodeVisualConfigYaml('usage-retention: {warning-threshold-pct: 0}\n').values
    expect(getVisualConfigValidationErrors(values).usageRetentionWarningThresholdPct).toBeUndefined()
    const runtime: VisualConfigRuntimeInfo = {
        usageDbSize: { status: 'ready', sizeBytes: 4096, warningThresholdPct: 80 },
        logSize: { status: 'error' },
        imageArtifactCacheSize: { status: 'error' },
    }
    const previous = i18n.language
    try {
        await i18n.changeLanguage('en')
        const markup = renderEditor(values, runtime)
        expect(markup).toContain('default of 80%')
        expect(markup).toContain('Active threshold: 80%')
    } finally {
        await i18n.changeLanguage(previous)
    }
})

const hidden = `__CLI_PROXY_CONFIG_SECRET_${'b'.repeat(32)}__`
const CATALOG_YAML = `request-retry: 4
credential-concurrency: {observation-barrier-revision: 0, max-limit: 500}
redis-usage-queue-retention-seconds: 0
compatibility: &headers {timezone: UTC}
claude-header-defaults: *headers
remote-management: {auto-update-panel: false}
api-key-rules: {fixture-unmasked-key: {limits: [{tokens: 10}]}}
openai-compatibility:
  - name: fixture
    base-url: https://provider.invalid/
    api-key-entries: [{api-key: fixture-unmasked-value}]
    models: [{name: upstream, use-max-completion-tokens: false}]
plugins:
  store-auth: [{match: 'https://repo.invalid/', type: bearer, token-env: FIXTURE_TOKEN}]
  configs: {fixture: {enabled: false, priority: 0, private-value: fixture-unmasked-value}}
oauth-settings: {codex: [{name: fixture, max-context-length: 0}]}
model-catalog: {models: [{name: fixture, enabled: false}]}
payload:
  override-raw:
    - params: {"generationConfig.maxOutputTokens": '0', secret: ${hidden}}
`

test('YAML directory distinguishes exact values, defaults, inherited values, and masked settings', () => {
    const states = readVisualYamlFieldCatalog(CATALOG_YAML)
    for (const [path, state] of Object.entries({
        'credential-concurrency.observation-barrier-revision': {
            source: 'yaml',
            value: '0',
        },
        'credential-concurrency.max-limit': { source: 'yaml', value: '500' },
        'credential-concurrency.reclaim-grace': {
            source: 'default',
            value: '5s',
        },
        'credential-in-flight.snapshot-interval': {
            source: 'default',
            value: '2s',
        },
        'redis-usage-queue-retention-seconds': {
            source: 'yaml',
            value: '0',
            effective: '60',
        },
        'remote-management.disable-auto-update-panel': {
            source: 'fallback',
            from: 'remote-management.auto-update-panel',
            value: true,
        },
        'claude-header-defaults.timezone': {
            source: 'inherited',
            value: 'UTC',
            shared: true,
        },
        'openai-compatibility[0].request-retry': {
            source: 'fallback',
            from: 'request-retry',
            value: '4',
        },
        'openai-compatibility[0].models[0].use-max-completion-tokens': {
            source: 'yaml',
            value: false,
        },
        'openai-compatibility[0].api-key-entries[0].weight': {
            source: 'default',
            value: '1',
        },
        'plugins.store-auth[0].token-env': {
            source: 'yaml',
            value: 'FIXTURE_TOKEN',
        },
        'plugins.configs.fixture.enabled': { source: 'yaml', value: false },
        'plugins.configs.fixture.priority': { source: 'yaml', value: '0' },
        'oauth-settings.codex[0].max-context-length': {
            source: 'yaml',
            value: '0',
        },
        'payload.override-raw[0].params["generationConfig.maxOutputTokens"]': {
            source: 'yaml',
            value: '0',
        },
        'payload.override-raw[0].params.secret': { source: 'redacted' },
    })) {
        expect(states[path]).toMatchObject(state)
    }
    const listing = JSON.stringify(states)
    for (const secret of ['fixture-unmasked-key', 'fixture-unmasked-value', hidden]) {
        expect(listing).not.toContain(secret)
    }
    const raw = readVisualYamlFieldCatalog(`credential-concurrency: {${hidden}: ${hidden}}\n`)
    expect(raw['credential-concurrency.max-limit']).toEqual({ source: 'redacted' })
    const idleTimeout = 'antigravity.connection-pool.idle-conn-timeout'
    expect(readVisualYamlFieldCatalog('')[idleTimeout]).toEqual({ source: 'unset' })
    expect(yamlConfigField(idleTimeout)?.defaultNote).toBe('idle_timeout_default')
})

test('YAML directory opens specialized settings, keeps Home read-only and forwards exact paths', async () => {
    const states = readVisualYamlFieldCatalog(CATALOG_YAML)
    const sourcePaths = [
        'openai-compatibility[0].models[0].use-max-completion-tokens',
        'plugins.configs.fixture.private-value',
        'claude-header-defaults.timezone',
    ]
    const previous = i18n.language
    try {
        await i18n.changeLanguage('en')
        for (const path of sourcePaths) {
            expect(searchConfigFields(path, i18n.t, states, true)[0]?.sourceField?.id).toBe(path)
        }
        const fields = listYamlConfigFields(states).filter(
            ({ id }) =>
                sourcePaths.includes(id) ||
                [
                    'credential-concurrency.observation-barrier-revision',
                    'quota-refresh.interval',
                    'oauth-settings.codex[0].max-context-length',
                    'plugins.configs',
                    'model-catalog.models[0].enabled',
                ].includes(id)
        )
        const selects = mock()
        const view = renderToStaticMarkup(
            <MemoryRouter>
                <YamlConfigFieldRows fields={fields} states={states} onSelect={selects} pluginsAvailable />
            </MemoryRouter>
        )
        expect(view).toContain('Open YAML source: openai-compatibility[0].models[0].use-max-completion-tokens')
        expect(view).toContain('View field: credential-concurrency.observation-barrier-revision')
        expect(view).toContain('href="/credentials?tab=inspection#quota-refresh-settings"')
        expect(view).toContain('href="/credentials/oauth-config?field=oauthSettings"')
        expect(view).toContain('href="/plugins"')
        expect(view).toContain('href="/models"')
        expect(view).toContain('Legacy YAML value')
        expect(view).not.toContain('<input')
        expect(view).not.toContain(hidden)
        expect(searchConfigFields('plugins.configs', i18n.t, states, false)[0]?.sourceField?.id).toBe('plugins.configs')
        expect(searchConfigFields('quota-refresh', i18n.t, states)[0]?.destination).toBe(
            '/credentials?tab=inspection#quota-refresh-settings'
        )
    } finally {
        await i18n.changeLanguage(previous)
    }
})

test('finds exact array and quoted map keys, or the nearest local group for inherited values', () => {
    const path = 'payload.override-raw[0].params["generationConfig.maxOutputTokens"]'
    const states = readVisualYamlFieldCatalog(CATALOG_YAML)
    const range = (id: string) =>
        findYamlFieldRange(
            CATALOG_YAML,
            listYamlConfigFields(states).find(field => field.id === id)!
        )
    const key = range(path)
    expect(key.exact).toBe(true)
    expect(CATALOG_YAML.slice(key.from, key.to)).toBe('"generationConfig.maxOutputTokens"')
    const inherited = range('claude-header-defaults.timezone')
    expect(inherited.exact).toBe(false)
    expect(CATALOG_YAML.slice(inherited.from, inherited.to)).toBe('claude-header-defaults')
    const collection = range('openai-compatibility[].models[].use-max-completion-tokens')
    expect(collection.exact).toBe(false)
    expect(CATALOG_YAML.slice(collection.from, collection.to)).toBe('openai-compatibility')
})

test('the relay toggle reads and updates the active compatibility spelling with its comment', () => {
    const yaml = 'codex:\n  live-media-relay:\n    allow-private-remote-ips: false # existing key\n'
    const path = 'codex.live-media-relay.disable-private-remote-ips'
    expect(decodeVisualConfigYaml(yaml).values.codexLiveMediaRelayDisablePrivateRemoteIPs).toBe(true)
    expect(readVisualYamlFieldCatalog(yaml)[path]).toMatchObject({ source: 'legacy', value: true })
    expect(searchConfigFields('codex.live-media-relay.allow-private-remote-ips', i18n.t)[0]?.fieldId).toBe(
        'codexLiveMediaRelayDisablePrivateRemoteIPs'
    )
    const toggled = editYaml(yaml, draft => {
        draft.codexLiveMediaRelayDisablePrivateRemoteIPs = false
    })
    expect(toggled).toContain('allow-private-remote-ips: true # existing key')
    expect(toggled).not.toContain('disable-private-remote-ips')
    expect(decodeVisualConfigYaml(toggled).values.codexLiveMediaRelayDisablePrivateRemoteIPs).toBe(false)
    expect(yamlConfigField(path)?.defaultValue).toBe(false)
})

test('Google Ultra configuration is local to supported servers and hides both client fields in previews', () => {
    const fields = ['client-id', 'client-secret', 'client-version']
    const values = decodeVisualConfigYaml('debug: true\n').values
    const setup = { google_ultra_oauth: false, oauth_session_proxy: true }
    const old = renderEditor(values, undefined, { deployment_config_settings: true })
    const home = renderEditor(values, undefined, { ...setup, oauth_session_proxy: false })
    const html = renderEditor(values, undefined, setup)
    for (const field of fields) {
        const path = `google-ultra.${field}`
        expect(old).not.toContain(`id="cfg-field-${path}"`)
        expect(home).not.toContain(`id="cfg-field-${path}"`)
        expect(html).toContain(`id="cfg-field-${path}"`)
        expect(searchConfigFields(path, i18n.t, values.yamlFields, false, false, setup)[0]?.fieldId).toBe(path)
    }
    expect(
        searchConfigFields('SIWG', i18n.t, values.yamlFields, false, false, setup).map(item => item.fieldId)
    ).toEqual(fields.map(field => `google-ultra.${field}`))
    const source = 'debug: true\ngoogle-ultra:\n  extra: keep\n---\narchive: unchanged\n'
    const result = editYaml(source, value => {
        value.yamlFieldEdits = {
            'google-ultra.client-id': 'fixture-client',
            'google-ultra.client-secret': 'fixture-secret',
            'google-ultra.client-version': 'fixture/1',
        }
    })
    expect(result).toContain('---\narchive: unchanged\n')
    expect(parseAllDocuments(result)[0].toJS()['google-ultra']).toEqual({
        extra: 'keep',
        'client-id': 'fixture-client',
        'client-secret': 'fixture-secret',
        'client-version': 'fixture/1',
    })
    const decoded = decodeVisualConfigYaml(result).values
    const displayed = renderEditor(decoded, undefined, setup)
    expect(displayed).not.toContain('fixture-client')
    expect(displayed).not.toContain('fixture-secret')
    expect(displayed).toContain('fixture/1')
    expect(decoded.yamlFields['google-ultra.client-secret']).toEqual({ source: 'yaml' })
    const hide = sourceCallback<(source: string) => string[]>('components/config/DiffModal.tsx', 'maskedConfigLines', {
        parseAllDocuments,
        visit,
        isScalar,
        isNode,
        configYamlParseText,
    })
    for (const raw of [
        result,
        'google-ultra: {client-secret: fixture-secret, client-id: fixture-client}\n',
        'google-ultra:\n  client-secret: |-\n    fixture-secret\n    fixture-client\n',
    ]) {
        const preview = hide(raw)
        expect(preview).toHaveLength(raw.split('\n').length)
        expect(preview.join('\n')).not.toContain('fixture-secret')
        expect(preview.join('\n')).not.toContain('fixture-client')
    }
    const protectedYaml =
        'google-ultra:\n  client-secret: __CLI_PROXY_CONFIG_SECRET_0123456789abcdef0123456789abcdef__\n'
    expect(
        editYaml(protectedYaml, value => {
            value.yamlFieldEdits = { 'google-ultra.client-version': 'v1' }
        })
    ).toContain('__CLI_PROXY_CONFIG_SECRET_0123456789abcdef0123456789abcdef__')
})

test('Google Ultra requires a boolean and a nonempty version and omits private fields from raw config', () => {
    const data = {
        configured: true,
        'client-id': 'fixture-client',
        'client-secret': 'fixture-secret',
        'client-version': ' fixture/1 ',
    }
    const config = normalizeConfigResponse({ debug: true, 'google-ultra': data })
    expect(config.googleUltra).toEqual({ configured: true, clientVersion: 'fixture/1' })
    expect(config.raw).toEqual({ debug: true, 'google-ultra': { configured: true, 'client-version': 'fixture/1' } })
    expect(data['client-secret']).toBe('fixture-secret')
    for (const value of [
        { ...data, configured: false },
        { ...data, configured: 'true' },
        null,
        { ...data, 'client-version': {} },
    ]) {
        const parsed = normalizeConfigResponse({ 'google-ultra': value })
        expect(parsed.googleUltra?.configured).not.toBe(true)
        expect(JSON.stringify(parsed)).not.toContain('fixture-secret')
    }
    expect(normalizeConfigResponse({}).googleUltra).toBeUndefined()
})

test('an updated private Google client value cannot be overwritten by a stale form', () => {
    const baseline = 'google-ultra: {client-id: first, client-version: v1}\n'
    const decoded = decodeVisualConfigYaml(baseline)
    const draft = { ...decoded.values, yamlFieldEdits: { 'google-ultra.client-id': 'local' } }
    const save = (current: string) =>
        encodeVisualConfigYaml(current, draft, decoded.values, decoded.apiKeysStorage, baseline)
    expect(() => save(baseline.replace('first', 'remote'))).toThrow('google-ultra.client-id changed')
    expect(parse(save(baseline.replace('v1', 'v2')))['google-ultra']).toEqual({
        'client-id': 'local',
        'client-version': 'v2',
    })
})

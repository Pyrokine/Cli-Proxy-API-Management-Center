import { getVisualConfigSectionId, searchConfigFields } from '@/components/config/configSearchIndex'
import { OAuthConfigFields } from '@/components/config/OAuthConfigFields'
import { RequestScopedErrorsField } from '@/components/providers/CredentialOverrideFields'
import { Select } from '@/components/ui/Select'
import { getVisualConfigValidationErrors } from '@/hooks/useVisualConfig'
import { decodeVisualConfigYaml, encodeVisualConfigYaml, patchKnownYamlFields } from '@/hooks/visualConfigCodec'
import { translations } from '@/i18n/locales'
import { ConfigEditorRevisionState } from '@/pages/configEditorRevision'
import { apiClient } from '@/services/api/client'
import { configFileApi } from '@/services/api/configFile'
import { useAuthStore } from '@/stores/useAuthStore'
import type { RequestScopedErrorRule } from '@/types'
import { DEFAULT_VISUAL_VALUES } from '@/types/visualConfig'
import { encodeConfigYamlBytes } from '@/utils/configYaml'
import { updateRequestScopedErrorRule } from '@/utils/credentialOverrides'
import { getOAuthErrorRuleIssues, keepOAuthErrorRuleScalars, readOAuthErrorRuleGroups } from '@/utils/oauthErrorRules'
import { formatOAuthModelAliasIssue, getOAuthModelAliasIssues } from '@/utils/oauthModelAlias'
import { expect, spyOn, test } from 'bun:test'
import React, { type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider, Trans } from 'react-i18next'
import ts from 'typescript'
import { Alias, isAlias, isMap, isNode, isScalar, isSeq, parse, parseDocument, visit } from 'yaml'
import i18n from '../src/i18n'
import { sourceCallback, sourceExpression } from './sourceCallbacks'

const t = (key: string) => key
const noop = () => {}
const Input = () => null
const Button = () => null
const ErrorRules = () => null
const Modal = () => null
const fixture = `client:
  codex:
    enable-apply-patch: false
    future-client: keep
oauth-settings:
  codex:
    - name: Original
      alias: Public
      max-context-length: 0
      future-setting: keep
oauth-request-scoped-errors:
  codex:
    - status: 429
      match: [rate]
      match-regexr: ['(?i)limit']
      action: continue
      future-rule: keep
unrelated: keep
`

interface EditorProps {
    kind: 'settings' | 'errors' | 'aliases'
    value: string
    baselineValue?: string
    disabled: boolean
    isDraftCurrent?: () => boolean
    onChange: (value: string) => void
}

function editor(props: EditorProps, channel = '', scope: Record<string, unknown> = {}) {
    const render = sourceCallback<(props: EditorProps) => ReactElement>(
        'components/config/OAuthConfigFields.tsx',
        'OAuthConfigFields',
        {
            React,
            useTranslation: () => ({ t }),
            useState: (initial: unknown) => [initial === null ? null : channel, noop],
            useMemo: (build: () => unknown) => build(),
            useRef: (value: unknown) => ({ current: value }),
            useEffect: (effect: () => unknown) => effect(),
            useId: () => 'fixture-alias',
            useAuthStore: () => false,
            Alias,
            parseDocument,
            visit,
            isAlias,
            isMap,
            isNode,
            isScalar,
            isSeq,
            patchKnownYamlFields,
            Input,
            Button,
            Modal,
            Trans,
            RequestScopedErrorsField: ErrorRules,
            readOAuthErrorRuleGroups,
            getOAuthErrorRuleIssues,
            keepOAuthErrorRuleScalars,
            getOAuthModelAliasIssues,
            formatOAuthModelAliasIssue,
            ...scope,
            useNotificationStore: (select: (state: unknown) => unknown) =>
                select(
                    typeof scope.useNotificationStore === 'function'
                        ? scope.useNotificationStore()
                        : { showConfirmation: noop, showNotification: noop }
                ),
        }
    )
    return render(props)
}

function find(
    root: ReactNode,
    matches: (node: ReactElement<Record<string, unknown>>) => boolean
): ReactElement<Record<string, unknown>> {
    let result: ReactElement<Record<string, unknown>> | undefined
    const visit = (node: ReactNode) => {
        React.Children.forEach(node, child => {
            if (!React.isValidElement<Record<string, unknown>>(child)) {
                return
            }
            if (!result && matches(child)) {
                result = child
            }
            if (!result) {
                visit(child.props.children as ReactNode)
            }
        })
    }
    visit(root)
    if (!result) {
        throw new Error('Missing rendered field')
    }
    return result
}

test('new configuration groups decode all eight fields and retain empty defaults without writing them', () => {
    const empty = decodeVisualConfigYaml('port: 8317\n')
    expect(empty.values.clientCodexEnableApplyPatch).toBe(false)
    expect(parse(empty.values.oauthSettingsText)).toEqual({})
    expect(parse(empty.values.oauthRequestScopedErrorsText)).toEqual({})
    expect(
        encodeVisualConfigYaml('port: 8317\n', empty.values, empty.values, empty.apiKeysStorage, 'port: 8317\n')
    ).toBe('port: 8317\n')
    const decoded = decodeVisualConfigYaml(fixture)
    expect(decoded.values.clientCodexEnableApplyPatch).toBe(false)
    expect(parse(decoded.values.oauthSettingsText).codex[0]).toMatchObject({
        name: 'Original',
        alias: 'Public',
        'max-context-length': 0,
    })
    expect(parse(decoded.values.oauthRequestScopedErrorsText).codex[0]).toMatchObject({
        status: 429,
        match: ['rate'],
        'match-regexr': ['(?i)limit'],
        action: 'continue',
    })
})

test('actual model metadata controls save name, alias and context without overwriting unknown data', () => {
    const decoded = decodeVisualConfigYaml(fixture)
    let value = decoded.values.oauthSettingsText
    for (const [field, next] of [
        ['oauth_settings_name', 'Updated'],
        ['oauth_settings_alias', 'UpdatedPublic'],
        ['oauth_settings_context', '524288'],
    ]) {
        const tree = editor({
            kind: 'settings',
            value,
            disabled: false,
            onChange: text => {
                value = text
            },
        })
        const input = find(
            tree,
            node => node.type === Input && node.props.label === `config_management.visual.sections.advanced.${field}`
        )
        ;(input.props.onChange as (event: unknown) => void)({ target: { value: next, validity: { badInput: false } } })
    }
    const next = { ...decoded.values, oauthSettingsText: value }
    expect(getVisualConfigValidationErrors(next, decoded.values).oauthSettingsText).toBeUndefined()
    const saved = parse(encodeVisualConfigYaml(fixture, next, decoded.values, decoded.apiKeysStorage, fixture))
    expect(saved['oauth-settings'].codex[0]).toEqual({
        name: 'Updated',
        alias: 'UpdatedPublic',
        'max-context-length': 524288,
        'future-setting': 'keep',
    })
    expect(saved.client).toEqual(parse(fixture).client)
    expect(saved['oauth-request-scoped-errors']).toEqual(parse(fixture)['oauth-request-scoped-errors'])
    expect(saved.unrelated).toBe('keep')
})

test('the shared error-rule control saves all four fields with canonical YAML names and unknown metadata', () => {
    const decoded = decodeVisualConfigYaml(fixture)
    let value = decoded.values.oauthRequestScopedErrorsText
    const tree = editor({
        kind: 'errors',
        value,
        disabled: false,
        onChange: text => {
            value = text
        },
    })
    const rules = find(tree, node => node.type === ErrorRules)
    const current = rules.props.rules as RequestScopedErrorRule[]
    const changed = updateRequestScopedErrorRule(current[0], {
        status: 503,
        match: ['Synthetic unavailable'],
        matchRegex: ['(?P<code>retry)'],
        action: 'stop-and-cooldown',
    })
    ;(rules.props.onChange as (value: RequestScopedErrorRule[]) => void)([changed])
    const next = { ...decoded.values, oauthRequestScopedErrorsText: value }
    expect(getVisualConfigValidationErrors(next, decoded.values).oauthRequestScopedErrorsText).toBeUndefined()
    const saved = parse(encodeVisualConfigYaml(fixture, next, decoded.values, decoded.apiKeysStorage, fixture))
    expect(saved['oauth-request-scoped-errors'].codex[0]).toEqual({
        status: 503,
        match: ['Synthetic unavailable'],
        'match-regexr': ['(?P<code>retry)'],
        action: 'stop-and-cooldown',
        'future-rule': 'keep',
    })
    expect(saved['oauth-settings']).toEqual(parse(fixture)['oauth-settings'])
    expect(saved['oauth-request-scoped-errors'].codex[0]).not.toHaveProperty('matchRegex')
})

test('OAuth edits preserve flat YAML, literal conditions, comments and source positions', () => {
    const source = `oauth-request-scoped-errors:
  codex:
    - status: +429 # status note
      match:
        - 001 # first literal
        - '001' # second literal
        - 1e+3
        - 1.000
        - '  text  '
      match-regexr: ['(?P<code>retry)']
      action: ' Continue '
      future: 9007199254740993
    - status: 503 # later rule
      match: [later]
      action: stop
`
    const baseline = decodeVisualConfigYaml(source)
    let value = baseline.values.oauthRequestScopedErrorsText
    const ruleField = () =>
        find(
            editor({
                kind: 'errors',
                value,
                baselineValue: baseline.values.oauthRequestScopedErrorsText,
                disabled: false,
                onChange: text => {
                    value = text
                },
            }),
            node => node.type === ErrorRules
        ).props
    const first = ruleField()
    const rules = first.rules as RequestScopedErrorRule[]
    expect(rules[0].match).toEqual(['001', '001', '1e+3', '1.000', '  text  '])
    ;(first.onChange as (value: RequestScopedErrorRule[], source: unknown) => void)(
        [
            {
                ...rules[0],
                match: rules[0].match!.slice(1),
            },
            rules[1],
        ],
        {
            row: 0,
            field: 'match',
            indices: [1, 2, 3, 4],
        }
    )
    const reordered = ruleField()
    ;(reordered.onChange as (value: RequestScopedErrorRule[]) => void)(
        (reordered.rules as RequestScopedErrorRule[]).slice().reverse()
    )
    const output = encodeVisualConfigYaml(
        source,
        { ...baseline.values, oauthRequestScopedErrorsText: value },
        baseline.values,
        baseline.apiKeysStorage,
        source
    )
    expect(output).not.toContain('first literal')
    for (const text of ['+429 # status note', "'001' # second literal", '1e+3', '1.000', '9007199254740993']) {
        expect(output).toContain(text)
    }
    expect(output.indexOf('# later rule')).toBeLessThan(output.indexOf('# status note'))
    expect(parse(output)['oauth-request-scoped-errors'].codex[1]).toMatchObject({
        action: ' Continue ',
        match: ['001', 1000, 1, '  text  '],
        'match-regexr': ['(?P<code>retry)'],
    })
    expect(decodeVisualConfigYaml(output).values.oauthRequestScopedErrorsText).toContain('1e+3')
    expect(() =>
        encodeVisualConfigYaml(
            source.replace('1.000', '1.00'),
            { ...baseline.values, oauthRequestScopedErrorsText: value },
            baseline.values,
            baseline.apiKeysStorage,
            source
        )
    ).toThrow('oauth-request-scoped-errors')
})

test('OAuth diagnostics identify the provider and row without borrowing a legacy blank from a different rule', () => {
    const baseline = `codex:
  - {status: 429, action: continue, match: ['', retry]}
  - {status: 503, action: continue, match: [unavailable, busy]}
claude:
  - {status: 400, action: stop, match: [blocked]}
`
    const bad = baseline.replace('[unavailable, busy]', "['', busy]").replace('action: stop', 'action: ignore')
    expect(getOAuthErrorRuleIssues(bad, baseline)).toMatchObject([
        {
            channel: 'codex',
            number: 2,
            key: 'config_management.visual.validation.oauth_error_rules_match',
        },
        {
            channel: 'claude',
            number: 1,
            key: 'ai_providers.error_rules_invalid_action',
        },
    ])
    expect(getOAuthErrorRuleIssues(baseline.replace('429', '430'), baseline)).toEqual([])
    expect(
        getOAuthErrorRuleIssues(baseline.replace('[unavailable, busy]', "[unavailable, '  ']"), baseline)
    ).toMatchObject([{ channel: 'codex', number: 2 }])
    const first = find(
        editor({ kind: 'errors', value: bad, baselineValue: baseline, disabled: false, onChange: noop }),
        node => node.type === ErrorRules
    )
    expect(first.props.validationKeys).toEqual([
        undefined,
        'config_management.visual.validation.oauth_error_rules_match',
    ])
    const readOnly = renderToStaticMarkup(
        editor(
            {
                kind: 'errors',
                value: bad,
                baselineValue: baseline,
                disabled: true,
                onChange: noop,
            },
            '',
            { RequestScopedErrorsField }
        )
    )
    expect(readOnly).toContain('aria-describedby=')
    expect(readOnly).toContain(i18n.t('config_management.visual.validation.oauth_error_rules_match'))
    expect(
        [...readOnly.matchAll(/<(?:input|textarea|button)\b[^>]+>/g)].every(([tag]) => tag.includes('disabled'))
    ).toBe(true)
    const source = `oauth-request-scoped-errors:\n  ${baseline.trimEnd().split('\n').join('\n  ')}\n`
    const decoded = decodeVisualConfigYaml(source)
    expect(() =>
        encodeVisualConfigYaml(
            source,
            { ...decoded.values, oauthRequestScopedErrorsText: bad },
            decoded.values,
            decoded.apiKeysStorage,
            source
        )
    ).toThrow('oauth-request-scoped-errors: codex: 2')
    const inert = 'test: [{status: 0, match: [legacy], action: stop}]'
    expect(getOAuthErrorRuleIssues(inert, inert)).toEqual([])
    expect(
        getOAuthErrorRuleIssues(inert.replace('}]', '}, {status: 0, match: [legacy], action: stop}]'), inert)
    ).toMatchObject([{ channel: 'test', number: 2, key: 'ai_providers.error_rules_invalid_status' }])
})

test('a null OAuth rule block can receive a provider without losing its comment', () => {
    const source = 'oauth-request-scoped-errors: null # keep empty-group note\n'
    const baseline = decodeVisualConfigYaml(source)
    let value = baseline.values.oauthRequestScopedErrorsText
    const fields = () =>
        editor(
            {
                kind: 'errors',
                value,
                baselineValue: baseline.values.oauthRequestScopedErrorsText,
                disabled: false,
                onChange: next => {
                    value = next
                },
            },
            'Fixture'
        )
    const add = find(
        fields(),
        node => node.props.children === 'config_management.visual.sections.advanced.oauth_rules_add_provider'
    )
    ;(add.props.onClick as () => void)()
    const field = find(fields(), node => node.type === ErrorRules)
    ;(field.props.onChange as (value: RequestScopedErrorRule[]) => void)([
        {
            status: 429,
            match: ['retry'],
            action: 'stop',
        },
    ])
    const saved = encodeVisualConfigYaml(
        source,
        { ...baseline.values, oauthRequestScopedErrorsText: value },
        baseline.values,
        baseline.apiKeysStorage,
        source
    )
    expect(saved).toContain('# keep empty-group note')
    expect(parse(saved)['oauth-request-scoped-errors'].fixture).toEqual([
        {
            status: 429,
            match: ['retry'],
            action: 'stop',
        },
    ])
})

test('OAuth aliases and unrepresentable rows require YAML source and keep sibling rule edits safe', () => {
    const source = `fixture-terms: &terms [0xAb, 001, TRUE]
fixture-rules: &rules
  - status: 429
    match: *terms
    action: continue
unrelated: *terms
# rules note
oauth-request-scoped-errors:
  shared: *rules # shared group note
  legacy: [{status: 429, match: [null], action: stop}]
  codex: [{status: 429, match: [retry], action: stop}]
`
    const baseline = decodeVisualConfigYaml(source)
    let value = baseline.values.oauthRequestScopedErrorsText
    const tree = editor({
        kind: 'errors',
        value,
        baselineValue: value,
        disabled: false,
        onChange: text => {
            value = text
        },
    })
    const sourceOnly = find(tree, node => node.props.role === 'status')
    expect(sourceOnly.props.children).toBe('config_management.visual.validation.oauth_error_rules_source_only')
    const field = find(tree, node => node.type === ErrorRules)
    expect(field.props.rules).toEqual([{ status: 429, match: ['retry'], action: 'stop' }])
    ;(field.props.onChange as (value: RequestScopedErrorRule[]) => void)([
        {
            status: 430,
            match: ['retry'],
            action: 'stop',
        },
    ])
    const output = encodeVisualConfigYaml(
        source,
        { ...baseline.values, oauthRequestScopedErrorsText: value },
        baseline.values,
        baseline.apiKeysStorage,
        source
    )
    expect(output).toContain('shared: *rules # shared group note')
    expect(output).toContain('legacy: [ { status: 429, match: [ null ], action: stop } ]')
    expect(output).toContain('&terms [ 0xAb, 001, TRUE ]')
    expect(output).toContain('unrelated: *terms')
    expect(output).toContain('# rules note')
    expect(getOAuthErrorRuleIssues(value.replace(/^shared:.*$/m, ''), value)).toMatchObject([
        { channel: 'shared', code: 'oauth_rules_shape' },
    ])
    expect(getOAuthErrorRuleIssues('codex: []', '*rules')).toMatchObject([{ code: 'oauth_rules_shape' }])
})

test('apply_patch is connected from its actual toggle through codec to the client-only subtree', () => {
    const decoded = decodeVisualConfigYaml(fixture)
    let next = decoded.values
    const toggle = sourceExpression<ReactElement<{ onChange: (value: boolean) => void }>>(
        'components/config/VisualConfigEditor.tsx',
        (node, tree) =>
            ts.isJsxSelfClosingElement(node) &&
            node.tagName.getText(tree) === 'ToggleRow' &&
            node.attributes.properties.some(
                attribute =>
                    ts.isJsxAttribute(attribute) &&
                    attribute.name.getText(tree) === 'checked' &&
                    attribute.initializer?.getText(tree) === '{values.clientCodexEnableApplyPatch}'
            ),
        {
            React,
            ToggleRow: () => null,
            sectionT: t,
            values: next,
            disabled: false,
            onChange: (value: Partial<typeof next>) => {
                next = { ...next, ...value }
            },
        }
    )
    toggle.props.onChange(true)
    expect(next.clientCodexEnableApplyPatch).toBe(true)
    const saved = parse(encodeVisualConfigYaml(fixture, next, decoded.values, decoded.apiKeysStorage, fixture))
    expect(saved.client.codex).toEqual({ 'enable-apply-patch': true, 'future-client': 'keep' })
    expect(saved.codex).toBeUndefined()
})

test('last-rule deletion stays expressible and concurrent edits to either OAuth group are rejected', () => {
    const decoded = decodeVisualConfigYaml(fixture)
    let value = decoded.values.oauthRequestScopedErrorsText
    const tree = editor({
        kind: 'errors',
        value,
        disabled: false,
        onChange: text => {
            value = text
        },
    })
    const rules = find(tree, node => node.type === ErrorRules)
    ;(rules.props.onChange as (value: RequestScopedErrorRule[]) => void)([])
    const saved = parse(
        encodeVisualConfigYaml(
            fixture,
            { ...decoded.values, oauthRequestScopedErrorsText: value },
            decoded.values,
            decoded.apiKeysStorage,
            fixture
        )
    )
    expect(saved['oauth-request-scoped-errors']).toEqual({ codex: [] })
    const server = fixture.replace('max-context-length: 0', 'max-context-length: 1024')
    expect(() =>
        encodeVisualConfigYaml(
            server,
            {
                ...decoded.values,
                oauthSettingsText: 'codex: [{name: local, max-context-length: 8192}]',
            },
            decoded.values,
            decoded.apiKeysStorage,
            fixture
        )
    ).toThrow('oauth-settings')
    const serverErrors = fixture.replace('action: continue', 'action: stop')
    expect(() =>
        encodeVisualConfigYaml(
            serverErrors,
            { ...decoded.values, oauthRequestScopedErrorsText: value },
            decoded.values,
            decoded.apiKeysStorage,
            fixture
        )
    ).toThrow('oauth-request-scoped-errors')
})

test('new rule validation respects defaults, rejects invalid edits and retains unchanged runtime values', () => {
    for (const text of ['codex: [{name: ""}]', 'codex: [{name: model, alias: 42}]']) {
        expect(
            getVisualConfigValidationErrors({ ...DEFAULT_VISUAL_VALUES, oauthSettingsText: text }).oauthSettingsText
        ).toBe('oauth_settings_invalid')
    }
    for (const context of ['1.5', '9007199254740992']) {
        expect(
            getVisualConfigValidationErrors({
                ...DEFAULT_VISUAL_VALUES,
                oauthSettingsText: `codex: [{name: model, max-context-length: ${context}}]`,
            }).oauthSettingsText
        ).toBe('oauth_settings_integer')
    }
    for (const context of ['0', '-1', '1048576']) {
        expect(
            getVisualConfigValidationErrors({
                ...DEFAULT_VISUAL_VALUES,
                oauthSettingsText: `codex: [{name: model, max-context-length: ${context}}]`,
            }).oauthSettingsText
        ).toBeUndefined()
    }
    for (const rule of [
        '{status: 0, match: [x], action: stop}',
        '{status: 429, match: [" "], action: continue}',
        '{status: 429, match: [x], action: invalid}',
        '{status: 429, match: [x, ""], action: stop}',
    ]) {
        expect(
            getVisualConfigValidationErrors({
                ...DEFAULT_VISUAL_VALUES,
                oauthRequestScopedErrorsText: `codex: [${rule}]`,
            }).oauthRequestScopedErrorsText
        ).toBe('oauth_error_rules_invalid')
    }
    const legacy = {
        ...DEFAULT_VISUAL_VALUES,
        oauthRequestScopedErrorsText: 'codex: [{status: 429, match: [x], action: legacy-runtime-value}]',
    }
    expect(
        getVisualConfigValidationErrors({ ...legacy, clientCodexEnableApplyPatch: true }, legacy)
            .oauthRequestScopedErrorsText
    ).toBeUndefined()
})

test('all eight field terms reach registered configuration search targets and the advanced section', () => {
    for (const [query, fieldId] of [
        ['enable-apply-patch', 'clientCodexEnableApplyPatch'],
        ['oauth-settings', 'oauthSettings'],
        ['max-context-length', 'oauthSettings'],
        ['oauth-request-scoped-errors', 'oauthRequestScopedErrors'],
        ['match-regexr', 'oauthRequestScopedErrors'],
    ]) {
        expect(searchConfigFields(query, t).some(entry => entry.fieldId === fieldId)).toBe(true)
    }
    for (const field of ['clientCodexEnableApplyPatch', 'oauthSettingsText', 'oauthRequestScopedErrorsText'] as const) {
        expect(getVisualConfigSectionId(field)).toBe('advanced')
    }
    for (const language of ['en', 'ru', 'zh-CN', 'zh-TW'] as const) {
        const data = translations[language]
        const labels = data.config_management.visual.sections.advanced
        for (const key of [
            'client_apply_patch',
            'client_apply_patch_hint',
            'oauth_settings_title',
            'oauth_settings_hint',
            'oauth_settings_name',
            'oauth_settings_alias',
            'oauth_settings_context',
            'oauth_errors_title',
            'oauth_errors_hint',
        ] as const) {
            expect(labels[key]).toBeTruthy()
        }
    }
})

test('OAuth controls edit alias metadata while preserving unknown fields and sibling providers', () => {
    const source =
        'oauth-model-alias:\n  codex:\n    - name: Original\n      alias:' +
        ' Public\n      display-name: Current name\n      future: keep\n  claude: [{name: Other, alias: ' +
        'OtherPublic}]\nunrelated: keep\n'
    const decoded = decodeVisualConfigYaml(source)
    let value = decoded.values.oauthModelAliasText
    for (const [field, next] of [
        ['oauth_alias_name', 'Changed'],
        ['oauth_alias_alias', 'ChangedPublic'],
    ]) {
        const tree = editor({
            kind: 'aliases',
            value,
            disabled: false,
            onChange: text => {
                value = text
            },
        })
        const input = find(
            tree,
            node => node.type === Input && node.props.label === `config_management.visual.sections.advanced.${field}`
        )
        ;(input.props.onChange as (event: unknown) => void)({ target: { value: next } })
    }
    let tree = editor({
        kind: 'aliases',
        value,
        disabled: false,
        onChange: text => {
            value = text
        },
    })
    const displayName = find(
        tree,
        node => node.type === Input && node.props.label === 'ai_providers.model_display_name_label'
    )
    expect(displayName.props.value).toBe('Current name')
    ;(displayName.props.onChange as (event: unknown) => void)({ target: { value: 'Shown name' } })
    for (const label of ['oauth_model_alias.alias_fork_label', 'ai_providers.model_force_mapping_label']) {
        tree = editor({
            kind: 'aliases',
            value,
            disabled: false,
            onChange: text => {
                value = text
            },
        })
        const field = find(
            tree,
            node => node.type === 'label' && Array.isArray(node.props.children) && node.props.children.includes(label)
        )
        const checkbox = find(field.props.children as ReactNode, node => node.type === 'input')
        expect(checkbox.props.checked).toBe(false)
        ;(checkbox.props.onChange as (event: unknown) => void)({ target: { checked: true } })
    }
    const next = { ...decoded.values, oauthModelAliasText: value }
    expect(getVisualConfigValidationErrors(next, decoded.values).oauthModelAliasText).toBeUndefined()
    const saved = parse(encodeVisualConfigYaml(source, next, decoded.values, decoded.apiKeysStorage, source))
    expect(saved['oauth-model-alias'].codex).toEqual([
        {
            name: 'Changed',
            alias: 'ChangedPublic',
            'display-name': 'Shown name',
            fork: true,
            'force-mapping': true,
            future: 'keep',
        },
    ])
    expect(saved['oauth-model-alias'].claude).toEqual([{ name: 'Other', alias: 'OtherPublic' }])
    expect(saved.unrelated).toBe('keep')
    const removals: Array<{ onConfirm: () => void }> = []
    tree = editor(
        {
            kind: 'aliases',
            value,
            disabled: false,
            onChange: text => {
                value = text
            },
        },
        '',
        {
            useNotificationStore: () => ({
                showConfirmation: (action: { onConfirm: () => void }) => removals.push(action),
                showNotification: noop,
            }),
        }
    )
    const remove = find(tree, node => node.type === Button && node.props.children === 'common.delete')
    ;(remove.props.onClick as () => void)()
    expect(parse(value).codex).toHaveLength(1)
    removals[0].onConfirm()
    expect(parse(value).codex).toEqual([])
    expect(
        getVisualConfigValidationErrors({ ...decoded.values, oauthModelAliasText: value }, decoded.values)
            .oauthModelAliasText
    ).toBeUndefined()
})

test('OAuth control edits retain conflicting aliases in the draft and feed the full-graph save validation', () => {
    let value = 'codex: [{name: upstream-a, alias: same}, {name: upstream-b, alias: other}]'
    const tree = editor({
        kind: 'aliases',
        value,
        disabled: false,
        onChange: text => {
            value = text
        },
    })
    const input = find(
        tree,
        node =>
            node.type === Input && node.props.label === 'config_management.visual.sections.advanced.oauth_alias_alias'
    )
    ;(input.props.onChange as (event: unknown) => void)({ target: { value: 'OTHER' } })
    expect(parse(value).codex).toEqual([
        { name: 'upstream-a', alias: 'OTHER' },
        { name: 'upstream-b', alias: 'other' },
    ])
    expect(
        getVisualConfigValidationErrors({
            ...DEFAULT_VISUAL_VALUES,
            oauthModelAliasText: value,
        }).oauthModelAliasText
    ).toBe('oauth_alias_conflict')
})

test('OAuth alias diagnostics identify invalid records without marking healthy rows or other providers', () => {
    const value = `codex:
  - {name: upstream, alias: shared, force-mapping: true}
  - {name: second, alias: SHARED}
  - {name: '', alias: incomplete}
  - {name: model, alias: models/model}
  - {name: one, alias: prefix}
  - {name: two, alias: one}
  - {name: one, alias: two}
  - {name: third, alias: typed, force-mapping: 'yes'}
claude:
  - {name: other, alias: SHARED}`
    const issues = getOAuthModelAliasIssues(parse(value))
    expect(issues.map(({ channel, row, key }) => [channel, row, key])).toEqual([
        ['codex', 2, 'oauth_alias_conflict'],
        ['codex', 3, 'oauth_alias_empty'],
        ['codex', 4, 'oauth_alias_self'],
        ['codex', 8, 'oauth_alias_invalid'],
        ['codex', 6, 'oauth_alias_cycle'],
        ['codex', 7, 'oauth_alias_cycle'],
    ])
    for (const language of ['en', 'ru', 'zh-CN', 'zh-TW'] as const) {
        const instance = i18n.cloneInstance({ lng: language })
        const markup = renderToStaticMarkup(
            React.createElement(
                I18nextProvider,
                { i18n: instance },
                React.createElement(OAuthConfigFields, {
                    kind: 'aliases',
                    value,
                    disabled: true,
                    onChange: noop,
                })
            )
        )
        const names = markup.match(/<input[^>]*>/g) ?? []
        const invalidAliases = names.filter(input => input.includes('value="SHARED"'))
        const issueId = invalidAliases[0].match(/aria-describedby="(?<id>[^"]+)"/)?.groups?.id
        const sourceId = names.find(input => input.includes('value="upstream"'))?.match(/ id="(?<id>[^"]+)"/)
            ?.groups?.id
        expect(issueId).toBeDefined()
        expect(sourceId).toBeDefined()
        expect(markup).toContain(`for="${sourceId}"`)
        expect(markup).toContain(`id="${issueId}">${formatOAuthModelAliasIssue(instance.t, issues[0])}`)
        expect(markup).toContain(formatOAuthModelAliasIssue(instance.t, issues[1]))
        expect(invalidAliases[0]).toContain('aria-invalid="true"')
        expect(invalidAliases[1]).not.toContain('aria-invalid')
        expect(markup).toContain(`aria-label="${instance.t('oauth_model_alias.delete_link_title')}: codex, 2"`)
        expect(markup).toContain(instance.t('ai_providers.model_force_mapping_label'))
        expect(names.every(input => input.includes('disabled=""'))).toBe(true)
        expect(markup.match(/<button[^>]*>/g)?.every(button => button.includes('disabled=""'))).toBe(true)
    }
})

for (const kind of ['aliases', 'settings'] as const) {
    const field = kind === 'aliases' ? 'oauthModelAliasText' : 'oauthSettingsText'
    const key = kind === 'aliases' ? 'oauth-model-alias' : 'oauth-settings'
    const fixtureYaml = `${key}:
  vertex:
    - name: upstream
      alias: public
      future-route: keep # retain comment
  codex:
    - name: other
      alias: separate
      openapi: false
`

    test(`OAuth ${kind} edits keep YAML references between untouched providers`, () => {
        const source = `${key}:
  gemini: [{name: Independent, alias: Local}]
  codex: [{name: First, alias: &shared Public}]
  vertex:
    - name: Second
      alias: *shared # keep reference comment
unrelated: keep
`
        const { values, apiKeysStorage } = decodeVisualConfigYaml(source)
        let draft = values[field]
        const tree = editor({
            kind,
            value: draft,
            disabled: false,
            onChange: text => {
                draft = text
            },
        })
        const alias = find(tree, node => node.type === Input && node.props.value === 'Local')
        ;(alias.props.onChange as (event: unknown) => void)({ target: { value: 'Updated' } })
        const edited = { ...values, [field]: draft }
        expect(getVisualConfigValidationErrors(edited, values)[field]).toBeUndefined()
        const output = encodeVisualConfigYaml(source, edited, values, apiKeysStorage, source)
        expect(parse(output)).toEqual({
            [key]: {
                gemini: [{ name: 'Independent', alias: 'Updated' }],
                codex: [{ name: 'First', alias: 'Public' }],
                vertex: [{ name: 'Second', alias: 'Public' }],
            },
            unrelated: 'keep',
        })
        expect(output).toContain('alias: *shared # keep reference comment')
        expect(parse(output.replace('&shared Public', '&shared Later'))[key].vertex[0].alias).toBe('Later')
    })

    test(`OAuth ${kind} read merged rows and preserve inheritance when editing a local field`, () => {
        const source = `${key}:
  codex:
    - &defaults {name: Shared, alias: Public, future: keep}
  vertex:
    - <<: *defaults # keep inheritance
      alias: VertexOnly
`
        const { values, apiKeysStorage } = decodeVisualConfigYaml(source)
        let draft = values[field]
        const tree = editor({
            kind,
            value: draft,
            disabled: false,
            onChange: text => {
                draft = text
            },
        })
        const vertex = find(
            tree,
            node =>
                node.type === 'fieldset' &&
                React.Children.toArray(node.props.children as ReactNode).some(
                    child =>
                        React.isValidElement<{ children: ReactNode }>(child) &&
                        child.type === 'legend' &&
                        child.props.children === 'vertex'
                )
        )
        expect(find(vertex, node => node.type === Input && node.props.value === 'Shared')).toBeDefined()
        const alias = find(vertex, node => node.type === Input && node.props.value === 'VertexOnly')
        ;(alias.props.onChange as (event: unknown) => void)({ target: { value: 'Updated' } })
        const edited = { ...values, [field]: draft }
        expect(getVisualConfigValidationErrors(edited, values)[field]).toBeUndefined()
        const output = encodeVisualConfigYaml(source, edited, values, apiKeysStorage, source)
        expect(output).toContain('<<: *defaults # keep inheritance')
        expect(parse(output, { merge: true })[key]).toEqual({
            codex: [{ name: 'Shared', alias: 'Public', future: 'keep' }],
            vertex: [{ name: 'Shared', alias: 'Updated', future: 'keep' }],
        })
    })

    test(`Vertex OAuth OpenAPI ${kind} preserve default, enabled, and false through the YAML draft`, () => {
        let yaml = fixtureYaml
        for (const [value, next] of [
            ['default', 'true'],
            ['true', 'false'],
            ['false', 'default'],
        ] as const) {
            const { values, apiKeysStorage } = decodeVisualConfigYaml(yaml)
            let draft = values[field]
            const view = editor(
                {
                    kind,
                    value: draft,
                    disabled: false,
                    onChange: text => {
                        draft = text
                    },
                },
                '',
                {
                    Select,
                    useAuthStore: () => true,
                }
            )
            const select = find(view, node => node.type === Select)
            expect(select.props.value).toBe(value)
            expect(select.props.options).toEqual([
                {
                    value: 'default',
                    label: 'config_management.yaml_fields.default',
                },
                { value: 'true', label: 'common.enabled' },
                { value: 'false', label: 'common.disabled' },
            ])
            ;(select.props.onChange as (option: string) => void)(next)
            yaml = encodeVisualConfigYaml(yaml, { ...values, [field]: draft }, values, apiKeysStorage)
            const parsed = parse(yaml)[key]
            const expected = { name: 'upstream', alias: 'public', 'future-route': 'keep' }
            expect(parsed.vertex).toEqual([next === 'default' ? expected : { ...expected, openapi: next === 'true' }])
            expect(parsed.codex).toEqual([{ name: 'other', alias: 'separate', openapi: false }])
            expect(yaml).toContain('# retain comment')
        }
    })

    test(`Vertex OAuth OpenAPI ${kind} render only with OAuth route support`, () => {
        const value = decodeVisualConfigYaml(fixtureYaml).values[field]
        const initial = useAuthStore.getInitialState()
        const original = initial.serverFeatures
        try {
            for (const language of ['en', 'ru', 'zh-CN', 'zh-TW'] as const) {
                const instance = i18n.cloneInstance({ lng: language })
                const render = () =>
                    renderToStaticMarkup(
                        React.createElement(
                            I18nextProvider,
                            { i18n: instance },
                            React.createElement(OAuthConfigFields, {
                                kind,
                                value,
                                disabled: false,
                                onChange: noop,
                            })
                        )
                    )
                const label = instance.t('ai_providers.vertex_openapi_label')
                initial.serverFeatures = { vertex_openapi: true }
                expect(render()).not.toContain(label)
                initial.serverFeatures = { vertex_openapi: true, vertex_oauth_openapi: true }
                const markup = render()
                expect(markup.split(`>${label}</label>`)).toHaveLength(2)
                const id = markup.match(/<label for="(?<id>[^"]+-openapi)">/)?.groups?.id
                expect(id).toBeDefined()
                expect(markup).toContain(`id="${id}"`)
                expect(markup).toContain(instance.t('ai_providers.vertex_oauth_openapi_hint'))
                expect(markup).not.toContain('ai_providers.vertex_oauth_openapi_hint')
            }
        } finally {
            initial.serverFeatures = original
        }
    })
}

test('the OAuth alias editor keeps a YAML key reference and saves the changed boolean', () => {
    let value = `codex:
  - name: Original
    alias: Public
    extension: &flag fork
    *flag : true # keep flag comment
`
    const tree = editor({
        kind: 'aliases',
        value,
        disabled: false,
        onChange: text => {
            value = text
        },
    })
    const label = find(
        tree,
        node =>
            node.type === 'label' &&
            Array.isArray(node.props.children) &&
            node.props.children.includes('oauth_model_alias.alias_fork_label')
    )
    const checkbox = find(label.props.children as ReactNode, node => node.type === 'input')
    expect(checkbox.props.checked).toBe(true)
    ;(checkbox.props.onChange as (event: unknown) => void)({ target: { checked: false } })
    expect(parse(value).codex[0].fork).toBe(false)
    expect(value).toContain('*flag')
    expect(value).toContain('# keep flag comment')
})

test('turning off inherited OAuth force mapping leaves other providers unchanged', () => {
    let value = `codex:
  - &defaults {name: Shared, alias: Public, force-mapping: true}
vertex:
  - <<: *defaults
    alias: VertexOnly
`
    const tree = editor({
        kind: 'aliases',
        value,
        disabled: false,
        onChange: text => {
            value = text
        },
    })
    const vertex = find(tree, node => node.props['aria-label'] === 'oauth_model_alias.alias_label: vertex, 1')
    const label = find(
        vertex,
        node =>
            node.type === 'label' &&
            Array.isArray(node.props.children) &&
            node.props.children.includes('ai_providers.model_force_mapping_label')
    )
    const checkbox = find(label.props.children as ReactNode, node => node.type === 'input')
    expect(checkbox.props.checked).toBe(true)
    ;(checkbox.props.onChange as (event: unknown) => void)({ target: { checked: false } })
    const result = parse(value, { merge: true })
    expect(result.vertex[0]['force-mapping']).toBe(false)
    expect(result.codex[0]['force-mapping']).toBe(true)
    expect(value).toContain('<<: *defaults')
})

test('OAuth channel inheritance keeps a source editor for the complete YAML block', () => {
    const value = '<<: &providers {codex: [{name: Original, alias: Public, future: keep}]}'
    const tree = editor({ kind: 'aliases', value, disabled: false, onChange: noop })
    expect(find(tree, node => node.type === 'textarea').props.value).toBe(value)
    expect(find(tree, node => node.props.role === 'alert').props.children).toBe(
        'config_management.visual.validation.oauth_error_rules_source_only'
    )
})

// noinspection SpellCheckingInspection
const sharedAliases = `codex:
  - name: First
    alias: Public # retain alias comment
    fork: true
    force-mapping: true
    future: keep
    future-integer: 9007199254740993 # retain extension comment
    future-decimal: 0.0100000000000000001
claude:
  - name: Second
    alias: ' pUbLiC '
    fork: false
  - name: Third
    alias: OtherPublic
`

for (const change of ['reload', 'replacement connection', 'reverted edits']) {
    test(`OAuth alias actions reject a stale owner after ${change} with identical YAML`, () => {
        let generation = 1
        const revisionStateRef = { current: new ConfigEditorRevisionState(() => generation) }
        const changes: string[] = []
        const notifications: string[] = []
        let confirmation: (() => void) | undefined
        let renameDraft: unknown = null
        const fixtureScope = {
            useNotificationStore: () => ({
                showConfirmation: ({ onConfirm }: { onConfirm: () => void }) => {
                    confirmation = onConfirm
                },
                showNotification: (message: string) => notifications.push(message),
            }),
            useState: (initial: unknown) =>
                initial === null
                    ? [
                          renameDraft,
                          (draft: unknown) => {
                              renameDraft = draft
                          },
                      ]
                    : ['', noop],
        }
        const view = () => {
            const connection = generation
            const isDraftCurrent = sourceCallback<() => boolean>('pages/ConfigPage.tsx', 'isCurrent', {
                editorRevision: revisionStateRef.current.snapshot(),
                revisionStateRef,
                isCurrentConnection: () => connection === generation,
            })
            return editor(
                {
                    kind: 'aliases',
                    value: sharedAliases,
                    disabled: false,
                    isDraftCurrent,
                    onChange: text => changes.push(text),
                },
                '',
                fixtureScope
            )
        }
        const original = view()
        const button = (tree: ReactNode, label: string) =>
            find(
                tree,
                node => node.type === Button && (node.props['aria-label'] === label || node.props.children === label)
            )
        ;(button(original, 'oauth_model_alias.delete_link_title: codex, 1').props.onClick as () => void)()
        ;(button(original, 'oauth_model_alias.diagram_rename_alias_title: Public').props.onClick as () => void)()
        const input = find(
            view(),
            node => node.type === Input && node.props.label === 'oauth_model_alias.diagram_rename_alias_label'
        )
        ;(input.props.onChange as (event: unknown) => void)({ target: { value: 'Renamed' } })
        if (change === 'reload') {
            revisionStateRef.current.acceptServerRevision()
        } else if (change === 'replacement connection') {
            ++generation
            revisionStateRef.current = new ConfigEditorRevisionState(() => generation)
        } else {
            revisionStateRef.current.markDraftChanged()
            revisionStateRef.current.markDraftChanged()
        }
        expect(confirmation).toThrow('config_management.confirmation_changed')
        const stale = find(
            view(),
            node => node.type === Input && node.props.label === 'oauth_model_alias.diagram_rename_alias_label'
        )
        ;(stale.props.onKeyDown as (event: unknown) => void)({ key: 'Enter' })
        expect(renameDraft).toMatchObject({ error: 'config_management.confirmation_changed' })
        expect(changes).toEqual([])
        expect(notifications).toEqual(['config_management.confirmation_changed'])
    })
}

test('OAuth alias rename updates each provider once and preserves metadata and comments', async () => {
    const changes: string[] = []
    const dialog = {
        current: null as {
            alias: string
            value: string
            error: string
            source: string
        } | null,
    }
    const focus = { current: '' }
    const scope = {
        useState: (initial: unknown) =>
            initial === null
                ? [
                      dialog.current,
                      (value: typeof dialog.current) => {
                          dialog.current = value
                      },
                  ]
                : ['', noop],
        useRef: (initial: unknown) => (typeof initial === 'string' ? focus : { current: initial }),
    }
    const props: EditorProps = {
        kind: 'aliases',
        value: sharedAliases,
        disabled: false,
        onChange: value => changes.push(value),
    }
    let tree = editor(props, '', scope)
    const rename = find(
        tree,
        node =>
            node.type === Button && node.props['aria-label'] === 'oauth_model_alias.diagram_rename_alias_title: Public'
    )
    ;(rename.props.onClick as () => void)()
    tree = editor(props, '', scope)
    let modal = find(tree, node => node.type === Modal && node.props.open === true)
    const input = find(modal.props.children as ReactNode, node => node.type === Input)
    ;(input.props.onChange as (event: unknown) => void)({ target: { value: 'Renamed' } })
    tree = editor(props, '', scope)
    modal = find(tree, node => node.type === Modal && node.props.open === true)
    const renamed = find(modal.props.children as ReactNode, node => node.type === Input)
    ;(renamed.props.onKeyDown as (event: unknown) => void)({ key: 'Enter' })
    expect(changes).toHaveLength(1)
    expect(parse(changes[0], { intAsBigInt: true }).codex[0]).toMatchObject({
        name: 'First',
        alias: 'Renamed',
        fork: true,
        'force-mapping': true,
        future: 'keep',
        'future-integer': 9007199254740993n,
    })
    expect(parse(changes[0]).claude).toEqual([
        { name: 'Second', alias: 'Renamed', fork: false },
        { name: 'Third', alias: 'OtherPublic' },
    ])
    expect(changes[0]).toContain('# retain alias comment')
    expect(dialog.current).toBeNull()
    tree = editor({ ...props, value: changes[0] }, '', scope)
    const nextButton = find(
        tree,
        node =>
            node.type === Button && node.props['aria-label'] === 'oauth_model_alias.diagram_rename_alias_title: Renamed'
    )
    modal = find(tree, node => node.type === Modal)
    expect(modal.props.returnFocusId).toBe(nextButton.props.id)
    const baseline =
        'port: 8317\nunrelated: keep\noauth-model-alias:\n' +
        sharedAliases
            .trimEnd()
            .split('\n')
            .map(line => `  ${line}`)
            .join('\n') +
        '\n'
    const decoded = decodeVisualConfigYaml(baseline)
    const values = { ...decoded.values, oauthModelAliasText: changes[0] }
    expect(getVisualConfigValidationErrors(values, decoded.values).oauthModelAliasText).toBeUndefined()
    const content = encodeVisualConfigYaml(baseline, values, decoded.values, decoded.apiKeysStorage, baseline)
    expect(parse(content)).toMatchObject({ port: 8317, unrelated: 'keep', 'oauth-model-alias': parse(changes[0]) })
    for (const text of [decoded.values.oauthModelAliasText, changes[0], content]) {
        expect(text).toContain('# retain alias comment')
        expect(text).toContain('9007199254740993 # retain extension comment')
        expect(text).toContain('0.0100000000000000001')
    }
    const post = spyOn(apiClient, 'post').mockResolvedValue({ valid: true, errors: [], warnings: [] })
    const put = spyOn(apiClient, 'put').mockResolvedValue({ status: 'ok' })
    try {
        expect((await configFileApi.validateConfigYaml(content, baseline)).valid).toBe(true)
        await configFileApi.saveConfigYaml(content, '"alias-etag"')
        expect(put.mock.calls).toHaveLength(1)
        expect(put.mock.calls[0]).toMatchObject([
            '/config.yaml',
            encodeConfigYamlBytes(content),
            { headers: { 'If-Match': '"alias-etag"' } },
        ])
    } finally {
        post.mockRestore()
        put.mockRestore()
    }
})

for (const [value, target, message, row] of [
    [sharedAliases, ' ', 'oauth_model_alias.diagram_please_enter_alias'],
    [sharedAliases, 'OtherPublic', 'oauth_model_alias.diagram_alias_exists'],
    [sharedAliases, 'First', 'config_management.visual.validation.oauth_alias_self', 1],
    [
        'codex: [{name: Source, alias: Public}, {name: Renamed, alias: Source}]',
        'Renamed',
        'config_management.visual.validation.oauth_alias_cycle',
        1,
    ],
] as const) {
    test(`shared OAuth alias rename rejects ${message} without mutating any provider`, () => {
        const translate = i18n.getFixedT('en')
        const changes: string[] = []
        const dialog = {
            current: { alias: 'Public', value: target, error: '', source: value } as {
                alias: string
                value: string
                error: string
                source: string
            } | null,
        }
        const tree = editor(
            {
                kind: 'aliases',
                value,
                disabled: false,
                onChange: text => changes.push(text),
            },
            '',
            {
                useTranslation: () => ({ t: translate }),
                useState: (initial: unknown) =>
                    initial === null
                        ? [
                              dialog.current,
                              (next: typeof dialog.current) => {
                                  dialog.current = next
                              },
                          ]
                        : ['', noop],
            }
        )
        const modal = find(tree, node => node.type === Modal && node.props.open === true)
        const confirm = find(
            modal.props.footer as ReactNode,
            node => node.type === Button && node.props.children === translate('oauth_model_alias.diagram_rename_btn')
        )
        ;(confirm.props.onClick as () => void)()
        expect(changes).toEqual([])
        const reason = translate(message)
        expect(dialog.current?.error).toBe(
            row
                ? translate('config_management.visual.validation.oauth_error_rules_row', {
                      channel: 'codex',
                      number: row,
                      reason,
                  })
                : reason
        )
    })
}

test('shared OAuth alias deletion confirms all matching links and preserves unrelated relationships', () => {
    const changes: string[] = []
    const confirmations: Array<{ onConfirm: () => void; message: ReactElement<Record<string, unknown>> }> = []
    const tree = editor(
        {
            kind: 'aliases',
            value: sharedAliases,
            disabled: false,
            onChange: value => changes.push(value),
        },
        '',
        {
            useNotificationStore: () => ({
                showConfirmation: (options: (typeof confirmations)[number]) => confirmations.push(options),
                showNotification: noop,
            }),
        }
    )
    const remove = find(
        tree,
        node => node.type === Button && node.props['aria-label'] === 'oauth_model_alias.diagram_delete_alias: Public'
    )
    ;(remove.props.onClick as () => void)()
    expect(changes).toEqual([])
    expect(confirmations).toHaveLength(1)
    for (const language of ['en', 'zh-CN', 'zh-TW', 'ru'] as const) {
        const message = confirmations[0].message
        const html = renderToStaticMarkup(React.cloneElement(message, { t: i18n.getFixedT(language) }))
        expect(html).toContain('<code>Public</code>')
        const escaped = renderToStaticMarkup(
            React.cloneElement(message, {
                t: i18n.getFixedT(language),
                values: { alias: /* language=TEXT */ '<img src="fixture" onerror="fixture">' },
            })
        )
        expect(escaped).toContain('&lt;img')
        expect(escaped).not.toContain('<img')
    }
    confirmations[0].onConfirm()
    expect(changes).toHaveLength(1)
    expect(parse(changes[0])).toEqual({ claude: [{ name: 'Third', alias: 'OtherPublic' }] })
})

for (const action of ['edit', 'delete'] as const) {
    test(`OAuth can ${action} an anchor owner without changing surviving references`, () => {
        let value = `source: [{name: Original, alias: &public Shared}]
codex: &rows [{name: First, alias: *public, future: 0.0100000000000000001}]
other: [{name: Other, alias: &public Different}]
vertex: *rows # keep reference comment
gemini: *rows
last: [{name: Last, alias: *public}]
`
        const tree = editor(
            {
                kind: 'aliases',
                value,
                disabled: false,
                onChange: text => {
                    value = text
                },
            },
            '',
            {
                useNotificationStore: () => ({
                    showConfirmation: ({ onConfirm }: { onConfirm: () => void }) => onConfirm(),
                }),
            }
        )
        if (action === 'edit') {
            const name = find(tree, node => node.type === Input && node.props.value === 'First')
            ;(name.props.onChange as (event: unknown) => void)({ target: { value: 'OnlyCodex' } })
        } else {
            const codex = find(
                tree,
                node =>
                    node.type === 'fieldset' &&
                    React.Children.toArray(node.props.children as ReactNode).some(
                        child =>
                            React.isValidElement<{ children: ReactNode }>(child) &&
                            child.type === 'legend' &&
                            child.props.children === 'codex'
                    )
            )
            const remove = find(
                codex,
                node => node.props.children === 'config_management.visual.sections.advanced.oauth_rules_remove_provider'
            )
            ;(remove.props.onClick as () => void)()
        }
        const saved = parse(value.replace('&public Shared', '&public Later'))
        if (action === 'edit') {
            expect(saved.codex[0]).toMatchObject({ name: 'OnlyCodex', alias: 'Later' })
        } else {
            expect(saved.codex).toBeUndefined()
        }
        expect(saved.vertex[0]).toMatchObject({ name: 'First', alias: 'Later' })
        expect(saved.gemini).toBe(saved.vertex)
        expect(saved.last[0].alias).toBe('Different')
        expect(value).toContain('# keep reference comment')
        expect(value.match(/0\.0100000000000000001/g)).toHaveLength(action === 'edit' ? 2 : 1)
    })
}

for (const source of [
    'codex: &rows [{name: First, alias: Public, fork: true, future: keep}]\nclaude: *rows # keep reference comment\n',
    'codex: [&row {name: First, alias: Public, fork: true, future: keep}]\nclaude: [*row] # keep reference comment\n',
]) {
    test(
        'OAuth relationship edits preserve aliases and isolate individual links for ' +
            `${source.includes('&rows') ? 'list' : 'row'} anchors`,
        () => {
            let value = source
            const props: EditorProps = {
                kind: 'aliases',
                value,
                disabled: false,
                onChange: text => {
                    value = text
                },
            }
            const tree = editor(props)
            const input = find(
                tree,
                node =>
                    node.type === Input &&
                    node.props.label === 'config_management.visual.sections.advanced.oauth_' + 'alias_alias'
            )
            ;(input.props.onChange as (event: unknown) => void)({ target: { value: 'OnlyCodex' } })
            expect(parse(value).codex[0]).toEqual({ name: 'First', alias: 'OnlyCodex', fork: true, future: 'keep' })
            expect(parse(value).claude[0]).toEqual({ name: 'First', alias: 'Public', fork: true, future: 'keep' })
            expect(value).toContain('# keep reference comment')
            const draft = { alias: 'Public', value: 'Renamed', error: '', source }
            const shared = editor({ ...props, value: source }, '', {
                useState: (initial: unknown) => (initial === null ? [draft, noop] : ['', noop]),
            })
            const modal = find(shared, node => node.type === Modal && node.props.open === true)
            const confirm = find(
                modal.props.footer as ReactNode,
                node => node.type === Button && node.props.children === 'oauth_model_alias.diagram_rename_btn'
            )
            ;(confirm.props.onClick as () => void)()
            expect(parse(value).codex[0].alias).toBe('Renamed')
            expect(parse(value).claude[0].alias).toBe('Renamed')
            const confirmations: Array<{ onConfirm: () => void }> = []
            const removal = editor({ ...props, value: source }, '', {
                useNotificationStore: () => ({
                    showConfirmation: (action: { onConfirm: () => void }) => confirmations.push(action),
                    showNotification: noop,
                }),
            })
            const remove = find(
                removal,
                node =>
                    node.type === Button &&
                    node.props['aria-label'] === 'oauth_model_alias.diagram_delete_alias: Public'
            )
            ;(remove.props.onClick as () => void)()
            confirmations[0].onConfirm()
            expect(parse(value)).toEqual({})
        }
    )
}

for (const target of ['link', 'provider']) {
    test(`OAuth ${target} removal confirms the exact target and leaves other providers unchanged`, () => {
        const changes: string[] = []
        const confirmations: Array<{ onConfirm: () => void; message: ReactElement<Record<string, unknown>> }> = []
        const tree = editor(
            {
                kind: 'aliases',
                value: sharedAliases,
                disabled: false,
                onChange: text => changes.push(text),
            },
            '',
            {
                useNotificationStore: () => ({
                    showConfirmation: (options: (typeof confirmations)[number]) => confirmations.push(options),
                    showNotification: noop,
                }),
            }
        )
        const remove = find(
            tree,
            node =>
                node.type === Button &&
                node.props.children ===
                    (target === 'link'
                        ? 'common.delete'
                        : 'config_management.visual.sections.advanced.oauth_rules_remove_provider')
        )
        ;(remove.props.onClick as () => void)()
        expect(changes).toEqual([])
        expect(confirmations).toHaveLength(1)
        if (target === 'link') {
            expect(confirmations[0].message.props.values).toEqual({
                provider: 'codex',
                sourceModel: 'First',
                alias: 'Public',
            })
        }
        confirmations[0].onConfirm()
        expect(changes).toHaveLength(1)
        expect(parse(changes[0]).claude).toEqual(parse(sharedAliases).claude)
        expect(parse(changes[0]).codex).toEqual(target === 'link' ? [] : undefined)
    })
}

for (const transition of ['edited', 'disabled', 'unmounted']) {
    test(`shared OAuth alias deletion rejects ${transition} confirmations with a visible error`, () => {
        const changes: string[] = []
        const notifications: unknown[][] = []
        const confirmations: Array<{ onConfirm: () => void }> = []
        const state = {
            current: {
                value: sharedAliases,
                disabled: false,
                kind: 'aliases',
                onChange: noop,
            },
        }
        let cleanup = noop
        const scope = {
            useRef: (initial: unknown) => (typeof initial === 'object' ? state : { current: initial }),
            useEffect: (effect: () => () => void) => {
                cleanup = effect()
            },
            useNotificationStore: () => ({
                showConfirmation: (action: { onConfirm: () => void }) => confirmations.push(action),
                showNotification: (...values: unknown[]) => notifications.push(values),
            }),
        }
        const props: EditorProps = {
            kind: 'aliases',
            value: sharedAliases,
            disabled: false,
            onChange: value => changes.push(value),
        }
        const tree = editor(props, '', scope)
        const remove = find(
            tree,
            node =>
                node.type === Button && node.props['aria-label'] === 'oauth_model_alias.diagram_delete_alias: Public'
        )
        ;(remove.props.onClick as () => void)()
        if (transition === 'unmounted') {
            cleanup()
        } else {
            editor(
                {
                    ...props,
                    disabled: transition === 'disabled',
                    value: transition === 'edited' ? sharedAliases.replace('Public', 'Newer') : sharedAliases,
                },
                '',
                scope
            )
        }
        expect(confirmations[0].onConfirm).toThrow('config_management.confirmation_changed')
        expect(changes).toEqual([])
        expect(notifications).toEqual([['config_management.confirmation_changed', 'error']])
    })
}

for (const action of ['cancel', 'unchanged', 'disabled', 'changed-source']) {
    test(`shared OAuth alias rename handles ${action} without changing the configuration`, () => {
        const changes: string[] = []
        const dialog = {
            current: { alias: 'Public', value: 'Public', error: '', source: sharedAliases } as {
                alias: string
                value: string
                error: string
                source: string
            } | null,
        }
        const tree = editor(
            {
                kind: 'aliases',
                disabled: action === 'disabled',
                value: action === 'changed-source' ? sharedAliases.replace('First', 'Updated') : sharedAliases,
                onChange: value => changes.push(value),
            },
            '',
            {
                useState: (initial: unknown) =>
                    initial === null
                        ? [
                              dialog.current,
                              (next: typeof dialog.current) => {
                                  dialog.current = next
                              },
                          ]
                        : ['', noop],
            }
        )
        const modal = find(tree, node => node.type === Modal && node.props.open === true)
        const input = find(modal.props.children as ReactNode, node => node.type === Input)
        expect(input.props.id).toBe(modal.props.initialFocusId)
        expect(input.props.autoFocus).toBe(true)
        if (action === 'cancel') {
            ;(modal.props.onClose as () => void)()
        } else {
            const confirm = find(
                modal.props.footer as ReactNode,
                node => node.type === Button && node.props.children === 'oauth_model_alias.diagram_rename_btn'
            )
            expect(confirm.props.disabled).toBe(action === 'disabled')
            ;(confirm.props.onClick as () => void)()
        }
        expect(changes).toEqual([])
        if (action === 'cancel' || action === 'unchanged') {
            expect(dialog.current).toBeNull()
        }
        if (action === 'changed-source') {
            expect(dialog.current?.error).toBe('config_management.confirmation_changed')
        }
    })
}

test('model rebind exceptions retain exact identifiers, duplicates, comments and concurrent-list protection', () => {
    const source =
        'routing:\n  session-affinity-rebind-on: quota\n  session-affinity-rebind-on-models:\n' +
        '    - 001 # keep identifier\n    - +400\n    - TRUE\n    - model(8192)\n' +
        '    - dup\n    - dup\n' +
        'exact: 9223372036854775807\n'
    const decoded = decodeVisualConfigYaml(source)
    expect(decoded.values.routingSessionAffinityRebindOnModels).toEqual([
        '001',
        '+400',
        'TRUE',
        'model(8192)',
        'dup',
        'dup',
    ])
    const next = {
        ...decoded.values,
        routingSessionAffinityRebindOnModels: [...decoded.values.routingSessionAffinityRebindOnModels, 'new-model'],
    }
    const result = encodeVisualConfigYaml(source, next, decoded.values, decoded.apiKeysStorage, source)
    expect(parse(result).routing['session-affinity-rebind-on-models']).toEqual(
        next.routingSessionAffinityRebindOnModels
    )
    expect(result).toContain('# keep identifier')
    expect(result).toContain('9223372036854775807')
    expect(parse(result).routing['session-affinity-rebind-on']).toBe('quota')
    expect(() =>
        encodeVisualConfigYaml(
            source.replace('- +400', '- remote-change'),
            next,
            decoded.values,
            decoded.apiKeysStorage,
            source
        )
    ).toThrow('changed on the server')
    const cleared = encodeVisualConfigYaml(
        source,
        { ...decoded.values, routingSessionAffinityRebindOnModels: [] },
        decoded.values,
        decoded.apiKeysStorage,
        source
    )
    expect(parse(cleared).routing).toEqual({ 'session-affinity-rebind-on': 'quota' })
    const shared = 'shared: &models [model-a]\nrouting: {session-affinity-rebind-on-models: *models}\n'
    const loaded = decodeVisualConfigYaml(shared)
    expect(() =>
        encodeVisualConfigYaml(
            shared,
            { ...loaded.values, routingSessionAffinityRebindOnModels: ['edited'] },
            loaded.values,
            loaded.apiKeysStorage,
            shared
        )
    ).toThrow()
})

test(
    'catalog sources and normalized Claude TTL stay separate from model-catalog.models' + ' and unknown heartbeat YAML',
    () => {
        const source =
            'models-catalog-source: https://old.example.invalid/catalog.json\n' +
            'codex-models-catalog-source: /srv/codex.json\n' +
            'devin-models-catalog-source: /srv/devin.json\n' +
            'model-catalog: {models: [{name: kept, enabled: false}]}\n' +
            'streaming: {keepalive-seconds: 4, send-keepalive-before-ft: true}\n' +
            'claude: {cloak-cache-ttl: 5m}\n'
        for (const value of [
            'http://192.168.1.2/catalog.json',
            'https://[fe80::1%25eth0]/models.json',
            '/srv/custom.json',
            'C:\\catalog\\models.json',
            '\\\\server\\share\\models.json',
        ]) {
            const decoded = decodeVisualConfigYaml(source)
            const next = {
                ...decoded.values,
                yamlFieldEdits: { 'models-catalog-source': value, 'claude.cloak-cache-ttl': ' 1H ' },
            }
            const result = parse(encodeVisualConfigYaml(source, next, decoded.values, decoded.apiKeysStorage, source))
            expect(result['models-catalog-source']).toBe(value)
            expect(result['codex-models-catalog-source']).toBe('/srv/codex.json')
            expect(result['devin-models-catalog-source']).toBe('/srv/devin.json')
            expect(result['model-catalog'].models).toEqual([{ name: 'kept', enabled: false }])
            expect(result.streaming).toEqual({ 'keepalive-seconds': 4, 'send-keepalive-before-ft': true })
            expect(result.claude['cloak-cache-ttl']).toBe('1h')
        }
        const decoded = decodeVisualConfigYaml(source)
        for (const value of ['relative/models.json', 'ftp://example.invalid/models.json', 'javascript:invalid']) {
            expect(() =>
                encodeVisualConfigYaml(
                    source,
                    { ...decoded.values, yamlFieldEdits: { 'models-catalog-source': value } },
                    decoded.values,
                    decoded.apiKeysStorage,
                    source
                )
            ).toThrow('HTTP(S)')
        }
        for (const key of ['models-catalog-source', 'codex-models-catalog-source', 'devin-models-catalog-source']) {
            expect(
                parse(
                    encodeVisualConfigYaml(
                        source,
                        { ...decoded.values, yamlFieldEdits: { [key]: '' } },
                        decoded.values,
                        decoded.apiKeysStorage,
                        source
                    )
                )
            ).not.toHaveProperty(key)
        }
    }
)

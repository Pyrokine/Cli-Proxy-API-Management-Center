import type { VisualSectionId } from '@/components/config/configSearchIndex'
import { VisualConfigEditor } from '@/components/config/VisualConfigEditor'
import { CredentialOverrideFields, RequestScopedErrorsField } from '@/components/providers/CredentialOverrideFields'
import { Input } from '@/components/ui/Input'
import { ModelInputList } from '@/components/ui/ModelInputList'
import { getVisualConfigValidationErrors } from '@/hooks/useVisualConfig'
import i18n from '@/i18n'
import { ExcludedModelsField } from '@/pages/ProviderFormFields'
import { DEFAULT_VISUAL_VALUES, type VisualConfigFieldPath, type VisualConfigValues } from '@/types/visualConfig'
import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const FIELD_SECTIONS = {
    port: 'connectivity',
    tlsHttpRedirectPort: 'connectivity',
    rmCheckInterval: 'connectivity',
    requestRetry: 'network',
    quotaReservePercent: 'network',
    maxRetryCredentials: 'network',
    maxRetryInterval: 'network',
    authAutoRefreshWorkers: 'network',
    videoResultAuthCacheTTL: 'network',
    logsMaxTotalSizeMb: 'logging',
    imageArtifactCacheRetentionDays: 'logging',
    imageArtifactCacheMaxTotalSizeMb: 'logging',
    errorLogsMaxFiles: 'logging',
    redisUsageQueueRetentionSeconds: 'logging',
    usageRetentionDays: 'logging',
    usageRetentionMaxDbSizeMb: 'logging',
    usageRetentionWarningThresholdPct: 'logging',
    autoRefreshInterval: 'logging',
    modelRefreshInterval: 'logging',
    quotaRefreshInterval: 'quota',
    quotaRefreshMaxInterval: 'quota',
    transientErrorCooldownSeconds: 'quota',
    'streaming.keepaliveSeconds': 'streaming',
    'streaming.bootstrapRetries': 'streaming',
    'streaming.nonstreamKeepaliveInterval': 'streaming',
    antigravityConnectionPoolIdleTimeout: 'advanced',
    antigravityConnectionPoolMaxIdleConnsPerHost: 'advanced',
    codexLiveMediaRelayMaxSessions: 'advanced',
    codexLiveMediaRelayPublicIP: 'advanced',
    codexLiveMediaRelayUDPPortMin: 'advanced',
    codexLiveMediaRelayUDPPortMax: 'advanced',
    codexLiveMediaRelayICEServers: 'advanced',
    oauthModelAliasText: 'advanced',
    oauthExcludedModelsText: 'advanced',
    oauthSettingsText: 'advanced',
    oauthRequestScopedErrorsText: 'advanced',
    pluginStoreAuth: 'advanced',
    payloadReplaceRules: 'payload',
} satisfies Record<VisualConfigFieldPath, VisualSectionId>

function invalidFieldValues(field: VisualConfigFieldPath): VisualConfigValues {
    const values = { ...DEFAULT_VISUAL_VALUES, rmAutoCheckUpdate: true, codexLiveMediaRelayEnabled: true }
    if (field === 'payloadReplaceRules') {
        return {
            ...values,
            payloadReplaceRules: [
                {
                    id: 'invalid-replacement',
                    models: [{ id: 'model', name: 'synthetic-model' }],
                    target: { kind: 'role', role: 'user', all: false, positions: '0' },
                    replacements: [],
                },
            ],
        }
    }
    if (field === 'pluginStoreAuth') {
        return {
            ...values,
            pluginStoreAuth: [
                {
                    id: 'new-rule',
                    match: '',
                    applyTo: [],
                    type: 'bearer',
                    tokenEnv: '',
                    usernameEnv: '',
                    passwordEnv: '',
                    headerName: '',
                    headerValueEnv: '',
                    allowInsecure: false,
                },
            ],
        }
    }
    if (field === 'codexLiveMediaRelayICEServers') {
        return {
            ...values,
            codexLiveMediaRelayICEServers: [
                {
                    id: 'invalid-server',
                    urlsText: 'invalid',
                    username: '',
                    usernameConfigured: false,
                    usernameEdited: false,
                    credential: '',
                    credentialConfigured: false,
                    credentialEdited: false,
                },
            ],
        }
    }
    return field.startsWith('streaming.')
        ? { ...values, streaming: { ...values.streaming, [field.slice('streaming.'.length)]: 'invalid' } }
        : { ...values, [field]: 'invalid' }
}

function expectNavigationErrors(markup: string, expected: Partial<Record<VisualSectionId, number>>): void {
    const navigation = markup.match(/<aside\b[^>]*>(?<content>[\s\S]*?)<\/aside>/)?.[1] ?? ''
    const buttons = Array.from(navigation.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g), match => match[0])
    expect(buttons).toHaveLength(7)
    for (const section of [
        'connectivity',
        'network',
        'logging',
        'quota',
        'streaming',
        'advanced',
        'payload',
    ] as const) {
        const title = i18n.t(`config_management.visual.sections.${section}.title`)
        const button = buttons.find(item => item.includes(title)) ?? ''
        expect(button).toContain(title)
        const badges = Array.from(
            button.matchAll(/<span\b[^>]*aria-hidden="true"[^>]*>(?<count>\d+)<\/span>/g),
            match => Number(match[1])
        )
        expect(badges).toEqual(expected[section] ? [expected[section]] : [])
    }
    const overview = markup.slice(0, markup.indexOf('<aside'))
    expect(overview.includes(i18n.t('config_management.visual.validation.validation_blocked'))).toBe(
        Object.values(expected).some(count => count > 0)
    )
}

function attribute(tag: string, name: string): string | undefined {
    return tag.match(new RegExp(`(?:^|\\s)${name}="(?<value>[^"]*)"`))?.[1]
}

function renderEditor(values = DEFAULT_VISUAL_VALUES, disabled = false, mode: 'simple' | 'full' = 'full'): string {
    const priorStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: {
            getItem: () => mode,
            setItem: () => {},
        },
    })
    try {
        return renderToStaticMarkup(
            createElement(VisualConfigEditor, {
                values,
                disabled,
                payloadReplaceAvailable: true,
                validationErrors: getVisualConfigValidationErrors(values),
                onChange: () => {},
            })
        )
    } finally {
        if (priorStorage) {
            Object.defineProperty(globalThis, 'localStorage', priorStorage)
        } else {
            Reflect.deleteProperty(globalThis, 'localStorage')
        }
    }
}

describe('config validation navigation', () => {
    for (const disabled of [false, true]) {
        for (const [field, section] of Object.entries(FIELD_SECTIONS)) {
            test(`counts ${field} only in ${section} when ${disabled ? 'disabled' : 'editable'}`, () => {
                const values = invalidFieldValues(field as VisualConfigFieldPath)
                const errors = getVisualConfigValidationErrors(values)
                expect(
                    Object.entries(errors)
                        .filter(([, error]) => error)
                        .map(([name]) => name)
                ).toEqual([field])
                expectNavigationErrors(renderEditor(values, disabled), { [section]: 1 })
            })
        }
        test(`warns for an isolated transient cooldown error when ${disabled ? 'disabled' : 'editable'}`, () => {
            const markup = renderEditor(invalidFieldValues('transientErrorCooldownSeconds'), disabled)
            expect(markup.slice(0, markup.indexOf('<aside'))).toContain(
                i18n.t('config_management.visual.validation.validation_blocked')
            )
        })
        test(`omits badges and warning without errors when ${disabled ? 'disabled' : 'editable'}`, () => {
            expectNavigationErrors(renderEditor(DEFAULT_VISUAL_VALUES, disabled), {})
        })
        test(`combines errors by their actual sections when ${disabled ? 'disabled' : 'editable'}`, () => {
            const values = {
                ...DEFAULT_VISUAL_VALUES,
                port: 'invalid',
                rmCheckInterval: 'invalid',
                transientErrorCooldownSeconds: 'invalid',
                quotaRefreshInterval: 'invalid',
                requestRetry: 'invalid',
            }
            expectNavigationErrors(renderEditor(values, disabled), { connectivity: 2, quota: 2, network: 1 })
        })
    }
})

describe('config input accessibility', () => {
    for (const mode of ['simple', 'full'] as const) {
        test(`keeps both saved values and field anchors in one read-only quota summary in ${mode} mode`, () => {
            const values = { ...DEFAULT_VISUAL_VALUES, quotaSwitchProject: true, quotaSwitchPreviewModel: false }
            const markup = renderEditor(values, false, mode)
            const hint = i18n.t('config_management.visual.quota_switch_inactive_hint')
            expect(markup.split(hint)).toHaveLength(2)
            const group = markup.match(/<div role="group"[^>]*aria-describedby="[^"]+"[^>]*>/)?.[0] ?? ''
            expect(attribute(group, 'aria-label')).toBe(i18n.t('credentials.legacy_quota_settings'))
            expect(markup).toContain(`id="${attribute(group, 'aria-describedby')}">${hint}`)
            for (const [field, key] of [
                ['quotaSwitchProject', 'switch_project'],
                ['quotaSwitchPreviewModel', 'switch_preview_model'],
            ] as const) {
                const parts = markup.split(`id="cfg-field-${field}"`)
                expect(parts).toHaveLength(2)
                const row = parts[1].split('</div>')[0]
                expect(row).not.toContain('<input')
                expect(row).toContain(i18n.t(`config_management.visual.sections.quota.${key}`))
                expect(row).toContain(i18n.t(values[field] ? 'common.enabled' : 'common.disabled'))
            }
        })
    }

    for (const invalid of [false, true]) {
        test(`links numeric controls to labels, hints and ${invalid ? 'active' : 'absent'} errors`, () => {
            const suffix = invalid ? '.5' : ''
            const values = {
                ...DEFAULT_VISUAL_VALUES,
                logsMaxTotalSizeMb: `41${suffix}`,
                imageArtifactCacheMaxTotalSizeMb: `42${suffix}`,
                usageRetentionMaxDbSizeMb: `43${suffix}`,
                streaming: {
                    ...DEFAULT_VISUAL_VALUES.streaming,
                    keepaliveSeconds: `44${suffix}`,
                    nonstreamKeepaliveInterval: `45${suffix}`,
                },
            }
            const markup = renderEditor(values)
            const inputs = Array.from(markup.matchAll(/<input\b[^>]*>/g), match => match[0])
            for (const value of [
                values.logsMaxTotalSizeMb,
                values.imageArtifactCacheMaxTotalSizeMb,
                values.usageRetentionMaxDbSizeMb,
                values.streaming.keepaliveSeconds,
                values.streaming.nonstreamKeepaliveInterval,
            ]) {
                const input = inputs.find(tag => attribute(tag, 'value') === value) ?? ''
                const id = attribute(input, 'id')
                expect(id).toBeTruthy()
                expect(markup).toMatch(new RegExp(`<label\\b[^>]*for="${id}"`))
                expect(attribute(input, 'aria-describedby')).toBe(invalid ? `${id}-hint ${id}-error` : `${id}-hint`)
                expect(markup).toContain(`id="${id}-hint"`)
                if (invalid) {
                    expect(attribute(input, 'aria-invalid')).toBe('true')
                    expect(markup).toContain(`id="${id}-error"`)
                } else {
                    expect(attribute(input, 'aria-invalid')).not.toBe('true')
                    expect(markup).not.toContain(`id="${id}-error"`)
                }
            }
        })
    }

    for (const disabled of [false, true]) {
        test(`retains Redis usage retention bounds when ${disabled ? 'disabled' : 'editable'}`, () => {
            const values = { ...DEFAULT_VISUAL_VALUES, redisUsageQueueRetentionSeconds: '314' }
            const markup = renderEditor(values, disabled)
            const anchor = 'id="cfg-field-redisUsageQueueRetentionSeconds"'
            expect(markup.split(anchor)).toHaveLength(2)
            const fieldMarkup = markup.slice(markup.indexOf(anchor)).match(/^[\s\S]*?<\/div>\s*<\/div>/)?.[0] ?? ''
            const input = fieldMarkup.match(/<input\b[^>]*>/)?.[0] ?? ''
            expect(attribute(input, 'value')).toBe('314')
            expect(attribute(input, 'placeholder')).toBe('60')
            const id = attribute(input, 'id')
            expect(id).toBeTruthy()
            expect(fieldMarkup).toMatch(new RegExp(`<label\\b[^>]*for="${id}"`))
            expect(attribute(input, 'aria-describedby')).toBe(`${id}-hint`)
            expect(fieldMarkup).toContain(`id="${id}-hint"`)
            expect(attribute(input, 'type')).toBe('number')
            expect(attribute(input, 'min')).toBe('1')
            expect(attribute(input, 'max')).toBe('3600')
            // noinspection SpellCheckingInspection
            expect(/\sdisabled[=\s>]/.test(input)).toBe(disabled)
        })
    }

    for (const disabled of [false, true]) {
        test(`names model controls when ${disabled ? 'disabled' : 'editable'}`, () => {
            const markup = renderToStaticMarkup(
                createElement(ModelInputList, {
                    entries: [{ name: 'upstream-model', alias: 'local-model' }],
                    provider: 'codex',
                    metadataEditing: true,
                    disabled,
                    onChange: () => {},
                    namePlaceholder: '模型名称',
                    aliasPlaceholder: '模型别名',
                })
            )
            const inputs = Array.from(markup.matchAll(/<input\b[^>]*>/g), match => match[0])
            for (const [value, label] of [
                ['upstream-model', '模型名称'],
                ['local-model', '模型别名'],
            ]) {
                const input = inputs.find(tag => attribute(tag, 'value') === value) ?? ''
                expect(attribute(input, 'aria-label')).toBe(label)
                expect(attribute(input, 'placeholder')).toBe(label)
                // noinspection SpellCheckingInspection
                expect(/\sdisabled[=\s>]/.test(input)).toBe(disabled)
            }
        })
    }

    test('names configuration selects with their field labels and associates their hints', () => {
        const markup = renderEditor()
        const selects = Array.from(markup.matchAll(/<button\b[^>]*aria-haspopup="listbox"[^>]*>/g), match => match[0])
        expect(selects.length).toBeGreaterThanOrEqual(3)
        for (const select of selects) {
            const labelId = attribute(select, 'aria-labelledby')
            const hintId = attribute(select, 'aria-describedby')
            expect(labelId).toBeTruthy()
            expect(markup).toMatch(new RegExp(`<label\\b[^>]*id="${labelId}"`))
            expect(hintId).toBeTruthy()
            expect(markup).toContain(`id="${hintId}"`)
        }
    })

    for (const language of ['en', 'ru', 'zh-CN', 'zh-TW']) {
        test(`reads credential override and exclusion hints from their controls (${language})`, async () => {
            const previous = i18n.language
            await i18n.changeLanguage(language)
            try {
                const controls = [
                    [
                        createElement(CredentialOverrideFields, {
                            disabled: false,
                            onChange: () => {},
                        }),
                        'button',
                        'auth_files.cooling_policy_hint',
                    ],
                    [
                        createElement(ExcludedModelsField, {
                            value: 'model-*',
                            disabled: true,
                            onChange: () => {},
                        }),
                        'textarea',
                        'ai_providers.excluded_models_hint',
                    ],
                    [
                        createElement(RequestScopedErrorsField, {
                            rules: [{ status: 429, matchRegex: ['^fixture'], action: 'stop' }],
                            disabled: false,
                            onChange: () => {},
                        }),
                        'fieldset',
                        'ai_providers.error_rules_regex_hint',
                    ],
                ] as const
                for (const [element, tag, key] of controls) {
                    const markup = renderToStaticMarkup(element)
                    const hint = i18n.getResource(language, 'translation', key)
                    expect(typeof hint).toBe('string')
                    const descriptions = [...markup.matchAll(new RegExp(`<${tag}\\b[^>]*>`, 'g'))].map(([control]) =>
                        attribute(control, 'aria-describedby')
                    )
                    expect(
                        descriptions.some(
                            id =>
                                id &&
                                markup.includes(
                                    renderToStaticMarkup(
                                        createElement(
                                            'div',
                                            {
                                                id,
                                                className: 'hint',
                                            },
                                            hint
                                        )
                                    )
                                )
                        )
                    ).toBe(true)
                }
            } finally {
                await i18n.changeLanguage(previous)
            }
        })
    }

    test('names the provider exclusion field and links its visible help while read-only', () => {
        const markup = renderToStaticMarkup(
            createElement(ExcludedModelsField, {
                value: 'claude-*',
                disabled: true,
                onChange: () => {},
            })
        )
        const textarea = markup.match(/<textarea\b[^>]*>/)?.[0] ?? ''
        const id = attribute(textarea, 'id')
        expect(id).toBeTruthy()
        expect(attribute(textarea, 'aria-describedby')).toBe(`${id}-hint`)
        expect(textarea).toContain('disabled=""')
        expect(markup).toContain(`for="${id}"`)
        expect(markup).toContain(`id="${id}-hint" class="hint">${i18n.t('ai_providers.excluded_models_hint')}`)
    })

    test('associates rule order and RE2 syntax with their own groups', () => {
        const markup = renderToStaticMarkup(
            createElement(RequestScopedErrorsField, {
                rules: [{ status: 429, matchRegex: ['^quota$'], action: 'continue' }],
                disabled: false,
                onChange: () => {},
            })
        )
        const descriptions = [...markup.matchAll(/<fieldset\b[^>]*aria-describedby="(?<id>[^"]+)"/g)].map(
            ({ groups }) => groups?.id
        )
        expect(descriptions).toHaveLength(2)
        expect(markup).toContain(`id="${descriptions[0]}" class="hint">${i18n.t('ai_providers.error_rules_hint')}`)
        expect(markup).toContain(
            `id="${descriptions[1]}" class="hint">${i18n.t('ai_providers.error_rules_regex_hint')}`
        )
    })

    test('renders cooling inheritance help in all four languages and keeps zero retry explicit', () => {
        for (const language of ['en', 'ru', 'zh-CN', 'zh-TW']) {
            const t = i18n.getFixedT(language)
            const localized = t('auth_files.cooling_policy_hint')
            expect(i18n.getResource(language, 'translation', 'auth_files.cooling_policy_hint')).toBe(localized)
        }
        const markup = renderToStaticMarkup(
            createElement(CredentialOverrideFields, {
                requestRetry: 0,
                disableCooling: false,
                disabled: false,
                onChange: () => {},
            })
        )
        const control = markup.match(/<button\b[^>]*aria-haspopup="listbox"[^>]*>/)?.[0] ?? ''
        const id = attribute(control, 'id')
        expect(id).toBeTruthy()
        expect(attribute(control, 'aria-describedby')).toBe(`${id}-hint`)
        expect(markup).toContain(`id="${id}-hint" class="hint">${i18n.t('auth_files.cooling_policy_hint')}`)
        expect(markup).toContain(i18n.t('auth_files.cooling_enable'))
        expect(markup).toMatch(/<input\b[^>]*value="0"/)
    })

    test('associates the label, hint and error with the input', () => {
        const markup = renderToStaticMarkup(
            createElement(Input, {
                label: 'Port',
                hint: 'Listen port',
                error: 'Invalid port',
            })
        )
        const input = markup.match(/<input\b[^>]*>/)?.[0] ?? ''
        const id = attribute(input, 'id')
        expect(id).toBeTruthy()
        expect(markup).toContain(`<label for="${id}">Port</label>`)
        expect(attribute(input, 'aria-describedby')).toBe(`${id}-hint ${id}-error`)
        expect(attribute(input, 'aria-invalid')).toBe('true')
        expect(markup).toContain(`id="${id}-hint"`)
        expect(markup).toContain(`id="${id}-error"`)
    })

    test('preserves explicit ids and caller-provided accessibility attributes', () => {
        const markup = renderToStaticMarkup(
            createElement(Input, {
                id: 'custom-port',
                label: 'Port',
                hint: 'Listen port',
                error: 'Invalid port',
                'aria-describedby': 'external-description',
                'aria-invalid': false,
                'aria-label': 'Custom port',
            })
        )
        const input = markup.match(/<input\b[^>]*>/)?.[0] ?? ''
        expect(markup).toContain('<label for="custom-port">Port</label>')
        expect(attribute(input, 'id')).toBe('custom-port')
        expect(attribute(input, 'aria-describedby')).toBe('external-description custom-port-hint custom-port-error')
        expect(attribute(input, 'aria-invalid')).toBe('false')
        expect(attribute(input, 'aria-label')).toBe('Custom port')
    })

    test('uses distinct ids and omits absent descriptions and errors', () => {
        const markup = renderToStaticMarkup(
            createElement(
                'div',
                {},
                createElement(Input, { label: 'First' }),
                createElement(Input, { label: 'Second' })
            )
        )
        const ids = Array.from(markup.matchAll(/<input\b[^>]*>/g), match => attribute(match[0], 'id'))
        expect(ids).toHaveLength(2)
        expect(ids.every(Boolean)).toBe(true)
        expect(new Set(ids).size).toBe(2)
        expect(markup).not.toContain('aria-describedby')
        expect(markup).not.toContain('aria-invalid')
    })

    test('associates typed configuration fields with their labels and hints', () => {
        const markup = renderEditor(DEFAULT_VISUAL_VALUES)
        expect(markup).not.toContain('<textarea')
        for (const [field, kind] of [
            ['rmCheckInterval', 'input'],
            ['claude-header-defaults.timezone', 'input'],
            ['claude-header-defaults.stabilize-device-profile', 'select'],
        ]) {
            const start = markup.indexOf(`id="cfg-field-${field}"`)
            expect(start).toBeGreaterThan(-1)
            const control = markup.slice(start).match(new RegExp(`<${kind}\\b[^>]*>`))?.[0] ?? ''
            const id = attribute(control, 'id')
            const description = attribute(control, 'aria-describedby')
            expect(id).toBeTruthy()
            expect(description).toBeTruthy()
            expect(markup).toMatch(new RegExp(`<label\\b[^>]*for="${id}"`))
            expect(markup).toContain(`id="${description}"`)
        }
    })
})

import {
    type ConfigFieldSearchEntry,
    findConfigFieldById,
    searchConfigFields,
} from '@/components/config/configSearchIndex'
import { isYamlConfigFieldAvailable, yamlConfigField } from '@/hooks/visualConfigFields'
import i18n from '@/i18n'
import { translations } from '@/i18n/locales'
import { describe, expect, mock, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import { sourceCallback, sourceInitializer } from './sourceCallbacks'
import { expectSourceToContain } from './sourceContractAssertions'

const readSource = (relativePath: string) => readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8')

const configPageSource = readSource('../src/pages/ConfigPage.tsx')
const visualEditorSource = readSource('../src/components/config/VisualConfigEditor.tsx')
const authEditorSource = readSource('../src/features/authFiles/components/AuthFilesPrefixProxyEditorModal.tsx')
const credentialsPageSource = readSource('../src/pages/CredentialsPage.tsx')
const inputSource = readSource('../src/components/ui/Input.tsx')

describe('config field deep link', () => {
    test('resolves only known field identities', () => {
        expect(findConfigFieldById('routingStrategy')).toMatchObject({
            fieldId: 'routingStrategy',
            sectionId: 'network',
        })
        expect(findConfigFieldById('unknown')).toBeUndefined()
        expect(findConfigFieldById(null)).toBeUndefined()
    })

    test('finds every payload rule by its fork YAML path in each locale', () => {
        const rules = [
            ['payloadDefaultRules', 'default'],
            ['payloadDefaultRawRules', 'default-raw'],
            ['payloadOverrideRules', 'override'],
            ['payloadOverrideRawRules', 'override-raw'],
            ['payloadFilterRules', 'filter'],
        ] as const
        for (const locale of ['en', 'zh-CN', 'zh-TW', 'ru'] as const) {
            const translate = i18n.getFixedT(locale)
            for (const [fieldId, yamlKey] of rules) {
                expect(findConfigFieldById(fieldId)).toMatchObject({
                    sectionId: 'payload',
                    yamlKeys: ['payload', yamlKey],
                })
                for (const separator of ['.', ' ', '_', '-']) {
                    expect(
                        searchConfigFields(`payload${separator}${yamlKey}`, translate).some(
                            entry => entry.fieldId === fieldId
                        )
                    ).toBe(true)
                }
            }
        }
    })

    test('finds the provider settings entry from the request token limit YAML key', () => {
        const translate = i18n.getFixedT('zh-CN')
        for (const query of ['use-max-completion-tokens', 'max_completion_tokens', 'max_tokens']) {
            expect(searchConfigFields(query, translate).some(entry => entry.fieldId === 'providerConfig')).toBe(true)
        }
    })

    test('finds Redis usage retention by its YAML key, label and hint in every locale', () => {
        const fieldId = 'redisUsageQueueRetentionSeconds'
        expect(findConfigFieldById(fieldId)).toMatchObject({
            fieldId,
            sectionId: 'logging',
            yamlKeys: ['redis-usage-queue-retention-seconds'],
        })
        for (const locale of ['en', 'zh-CN', 'zh-TW', 'ru'] as const) {
            const translate = i18n.getFixedT(locale)
            const labelKey = 'config_management.visual.sections.system.redis_usage_retention'
            const hintKey = `${labelKey}_hint`
            expect(translate(labelKey)).not.toBe(labelKey)
            expect(translate(hintKey)).not.toBe(hintKey)
            for (const query of ['redis-usage-queue-retention-seconds', translate(labelKey), translate(hintKey)]) {
                expect(searchConfigFields(query, translate).some(entry => entry.fieldId === fieldId)).toBe(true)
            }
        }
    })

    test('delivers the Redis field query through the actual page and editor callbacks', () => {
        const location = {
            pathname: '/config',
            search: '?field=redisUsageQueueRetentionSeconds&keep=draft',
            hash: '#config',
            key: 'redis-request',
        }
        const requestedField = sourceInitializer<ConfigFieldSearchEntry | undefined>(
            'pages/ConfigPage.tsx',
            'requestedField',
            {
                useMemo: (callback: () => unknown) => callback(),
                // noinspection JSUnusedGlobalSymbols
                findConfigFieldById: findConfigFieldById,
                yamlConfigField,
                isYamlConfigFieldAvailable,
                payloadReplaceAvailable: false,
                serverFeatures: {},
                location,
            }
        )
        expect(requestedField?.fieldId).toBe('redisUsageQueueRetentionSeconds')
        const setFieldJumpRequest = mock()
        const navigate = mock()
        sourceCallback<() => void>(
            'pages/ConfigPage.tsx',
            'useEffect',
            {
                isCurrentConnection: () => true,
                requestedField,
                loading: false,
                saving: false,
                activeTab: 'visual',
                visualParseError: null,
                location,
                navigate,
                handledFieldRequestRef: { current: '' },
                queueMicrotask: (callback: () => void) => callback(),
                setFieldJumpRequest,
                allowNextNavigation: mock(),
            },
            'setFieldJumpRequest({ key: requestKey, entry: requestedField })'
        )()
        expect(setFieldJumpRequest).toHaveBeenCalledWith({
            key: 'redis-request:redisUsageQueueRetentionSeconds',
            entry: requestedField,
        })
        expect(navigate).toHaveBeenCalledWith(
            { pathname: '/config', search: '?keep=draft', hash: '#config' },
            { replace: true }
        )

        const setJumpRequest = mock()
        const handleModeChange = mock()
        const setActiveSectionId = mock()
        const handleResultJump = sourceCallback<(entry: ConfigFieldSearchEntry) => void>(
            'components/config/VisualConfigEditor.tsx',
            'handleResultJump',
            {
                ownerPath: '/config',
                setSearchOpen: mock(),
                handleModeChange,
                setActiveSectionId,
                setJumpRequest,
            }
        )
        sourceCallback<() => void>(
            'components/config/VisualConfigEditor.tsx',
            'useEffect',
            {
                requestedField,
                requestedFieldRequestKey: 'redis-request:redisUsageQueueRetentionSeconds',
                handledRequestedFieldRef: { current: '' },
                queueMicrotask: (callback: () => void) => callback(),
                handleResultJump,
            },
            'queueMicrotask(() => handleResultJump(requestedField))'
        )()
        expect(handleModeChange).toHaveBeenCalledWith('full')
        expect(setActiveSectionId).toHaveBeenCalledWith('logging')
        expect(setJumpRequest).toHaveBeenCalledWith({
            fieldId: 'redisUsageQueueRetentionSeconds',
            sectionId: 'logging',
        })
    })

    test('switches to the visual editor without dropping its current draft', () => {
        expect(configPageSource).toContain("new URLSearchParams(location.search).get('field')")
        expect(configPageSource).toContain("handleTabChange('visual')")
        expect(configPageSource).toContain('setFieldJumpRequest({ key: requestKey, entry: requestedField })')
        expect(configPageSource).toContain('requestedField={fieldJumpRequest?.entry}')
        expect(configPageSource).toContain('requestedFieldRequestKey={fieldJumpRequest?.key}')
        expect(configPageSource).toContain('allowNextNavigation()')
        expect(configPageSource).toContain("params.delete('field')")
    })

    test('treats every router location as a new request and waits for loading or saving to finish', () => {
        expect(configPageSource).toContain('`${location.key}:${requestedField.fieldId}`')
        expect(configPageSource).toContain('handledFieldRequestRef.current === requestKey')
        expectSourceToContain(configPageSource, '!requestedField || loading || saving')
        expect(configPageSource).toContain("(activeTab === 'visual' && visualParseError)")
    })

    test('opens the full section, highlights the field and moves keyboard focus', () => {
        expect(visualEditorSource).toContain("handleModeChange('full')")
        expect(visualEditorSource).toContain('setActiveSectionId(entry.sectionId)')
        expect(visualEditorSource).toContain('element.classList.add(styles.fieldHighlightActive)')
        expect(visualEditorSource).toContain(
            "'input:not([disabled]), textarea:not([disabled]), select:not([disabled]), '"
        )
        expect(visualEditorSource).toContain('?.focus({ preventScroll: true })')
    })
})

describe('credential weight routing link', () => {
    test('supports rich input hints and exposes the routing link in every locale', async () => {
        expect(inputSource).toContain('hint?: ReactNode')
        for (const locale of ['en', 'ru', 'zh-CN', 'zh-TW'] as const) {
            const messages = translations[locale] as {
                auth_files: { weight_hint: string }
            }
            expect(messages.auth_files.weight_hint).toContain('<settingsLink>')
            expect(messages.auth_files.weight_hint).toContain('</settingsLink>')
        }
    })

    test('confirms before discarding a dirty editor and blocks navigation while saving', () => {
        expectSourceToContain(credentialsPageSource, 'useUnsavedChangesGuard({ shouldBlock: prefixProxyDirty,')
        expect(authEditorSource).toContain('onClose={onClose}')
        expect(authEditorSource).toContain('to="/config?field=routingStrategy"')
        expectSourceToContain(authEditorSource, 'if (editor.saving) { event.preventDefault() }')
        expect(authEditorSource).toContain('aria-disabled={editor.saving}')
        expect(authEditorSource).toContain('tabIndex={editor.saving ? -1 : undefined}')
    })
})

test('new source and model-exception controls follow strict advertised capabilities in every locale', () => {
    const ids = [
        'models-catalog-source',
        'codex-models-catalog-source',
        'devin-models-catalog-source',
        'routing.session-affinity-rebind-on-models',
    ]
    for (const id of ids) {
        const spec = yamlConfigField(id)!
        expect(isYamlConfigFieldAvailable(spec, {})).toBe(false)
        const features = { external_model_catalog_sources: true, session_affinity_rebind_on_models: true }
        expect(isYamlConfigFieldAvailable(spec, features)).toBe(true)
        expect(findConfigFieldById(id)).toBeDefined()
        for (const locale of ['en', 'ru', 'zh-CN', 'zh-TW'] as const) {
            const translate = i18n.getFixedT(locale)
            expect(searchConfigFields(id, translate, {}, false, false, features).length).toBeGreaterThan(0)
            expect(searchConfigFields(id, translate, {}, false, false, {}).length).toBe(0)
        }
    }
    expect(yamlConfigField('streaming.send-keepalive-before-ft')).toBeUndefined()
    expect(configPageSource).not.toContain('streaming_keepalive_before_ft')
})

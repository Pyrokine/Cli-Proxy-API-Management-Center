import type {
    ApiKeyModelRule,
    ApiKeyPolicyLimit,
    CodexLiveICEServerDraft,
    PayloadFilterRule,
    PayloadHeaderEntry,
    PayloadModelEntry,
    PayloadParamEntry,
    PayloadParamValidationErrorCode,
    PayloadParamValueType,
    PayloadReplacement,
    PayloadReplaceRule,
    PayloadReplaceTarget,
    PayloadRule,
    PluginStoreAuthApplyTo,
    PluginStoreAuthRule,
    PluginStoreAuthType,
    VisualConfigValues,
    YamlConfigFieldState,
    YamlConfigFieldStates,
    YamlConfigFieldValue,
    YamlConfigPath,
} from '@/types/visualConfig'
import { isApiKeyModelRuleEmpty, PAYLOAD_REPLACE_ROLES } from '@/types/visualConfig'
import {
    activeConfigYaml,
    applyConfigSourceChanges,
    configYamlParseText,
    joinConfigYamlStream,
    splitConfigYamlStream,
} from '@/utils/configYaml'
import { rewriteModelMetadataForYaml } from '@/utils/modelMetadata'
import {
    getOAuthErrorRuleIssues,
    keepOAuthErrorRuleScalars,
    OAUTH_ERROR_RULES_KEY,
    OAuthErrorRulesDraftError,
} from '@/utils/oauthErrorRules'
import { diff } from '@codemirror/merge'
import { ChangeSet } from '@codemirror/state'
import {
    type Alias,
    isAlias,
    isMap,
    isNode,
    isScalar,
    isSeq,
    type Node,
    parseDocument,
    stringify as stringifyYaml,
    visit,
    type YAMLMap,
    type YAMLSeq,
} from 'yaml'
import {
    canEditYamlConfigField,
    REDIS_USAGE_QUEUE_RETENTION_SECONDS,
    VISUAL_YAML_FIELDS,
    type YamlConfigField,
    yamlConfigField,
    yamlConfigPathId,
} from './visualConfigFields'

function asRecord(value: unknown): Record<string, unknown> | null {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return null
    }
    return value as Record<string, unknown>
}

function normalizeBoolean(value: unknown): boolean | undefined {
    if (typeof value === 'boolean') {
        return value
    }
    if (typeof value === 'string') {
        if (['y', 'Y', 'yes', 'Yes', 'YES', 'on', 'On', 'ON'].includes(value)) {
            return true
        }
        if (['n', 'N', 'no', 'No', 'NO', 'off', 'Off', 'OFF'].includes(value)) {
            return false
        }
    }
    return undefined
}

function parseDisableImageGeneration(raw: unknown): VisualConfigValues['disableImageGeneration'] | undefined {
    if (raw != null && typeof raw !== 'string' && typeof raw !== 'boolean' && typeof raw !== 'bigint') {
        return undefined
    }
    switch (
        String(raw ?? '')
            .trim()
            .toLowerCase()
    ) {
        case '':
        case 'false':
        case 'off':
        case '0':
        case 'no':
            return 'off'
        case 'true':
        case 'all':
        case '1':
        case 'on':
        case 'yes':
            return 'all'
        case 'chat':
            return 'chat'
        case 'passthrough':
            return 'passthrough'
        default:
            return undefined
    }
}

function parseRoutingStrategy(raw: unknown): VisualConfigValues['routingStrategy'] {
    const normalized = String(raw ?? '')
        .trim()
        .toLowerCase()
    if (['weighted-round-robin', 'weightedroundrobin', 'wrr'].includes(normalized)) {
        return 'weighted-round-robin'
    }
    if (['quota-aware', 'quotaaware', 'qa'].includes(normalized)) {
        return 'quota-aware'
    }
    if (['fill-first', 'fillfirst', 'ff'].includes(normalized)) {
        return 'fill-first'
    }
    return 'round-robin'
}

function extractApiKeyValue(raw: unknown): string | null {
    if (typeof raw === 'string') {
        const trimmed = raw.trim()
        return trimmed ? trimmed : null
    }

    const record = asRecord(raw)
    if (!record) {
        return null
    }

    const candidates = [record['api-key'], record.apiKey, record.key, record.Key]
    for (const candidate of candidates) {
        if (typeof candidate === 'string') {
            const trimmed = candidate.trim()
            if (trimmed) {
                return trimmed
            }
        }
    }

    return null
}

function parseApiKeysText(raw: unknown): string {
    if (!Array.isArray(raw)) {
        return ''
    }

    const keys: string[] = []
    for (const item of raw) {
        const key = extractApiKeyValue(item)
        if (key) {
            keys.push(key)
        }
    }
    return keys.join('\n')
}

type YamlDocument = ReturnType<typeof parseDocument>
type YamlPath = string[]

function docHas(doc: YamlDocument, path: YamlPath): boolean {
    return doc.hasIn(path)
}

function ensureMapInDoc(doc: YamlDocument, path: YamlPath): void {
    const existing = doc.getIn(path, true)
    if (isMap(existing)) {
        return
    }
    if (isAlias(existing)) {
        const resolved = existing.resolve(doc)
        if (isMap(resolved)) {
            const replacement = resolved.clone()
            replacement.anchor = undefined
            doc.setIn(path, replacement)
            return
        }
    }
    const inherited = path.reduce<unknown>((value, key) => asRecord(value)?.[key], doc.toJS())
    doc.setIn(path, doc.createNode(asRecord(inherited) ?? {}))
}

function deleteIfMapEmpty(doc: YamlDocument, path: YamlPath): void {
    const value = doc.getIn(path, true)
    if (!isMap(value)) {
        return
    }
    if (value.items.length === 0) {
        doc.deleteIn(path)
    }
}

function setBooleanInDoc(doc: YamlDocument, path: YamlPath, value: boolean): void {
    doc.setIn(path, value)
}

function setStringInDoc(doc: YamlDocument, path: YamlPath, value: unknown): void {
    const safe = typeof value === 'string' ? value : ''
    const trimmed = safe.trim()
    if (trimmed !== '') {
        doc.setIn(path, safe)
        return
    }
    doc.deleteIn(path)
}

export function parseVisualConfigInteger(
    value: string,
    minimum = 0,
    maximum = Number.MAX_SAFE_INTEGER
): number | undefined {
    const trimmed = value.trim()
    if (!trimmed) {
        return undefined
    }
    const number = Number(trimmed)
    if (!/^-?\d+$/.test(trimmed) || !Number.isSafeInteger(number) || number < minimum || number > maximum) {
        throw new Error('Invalid configuration integer: ' + value)
    }
    return number
}

function setIntFromStringInDoc(
    doc: YamlDocument,
    path: YamlPath,
    value: string,
    minimum = 0,
    maximum = Number.MAX_SAFE_INTEGER
): void {
    const parsed = parseVisualConfigInteger(value, minimum, maximum)
    if (parsed === undefined) {
        doc.deleteIn(path)
    } else {
        doc.setIn(path, parsed)
    }
}

function yamlBlockToText(value: unknown): string {
    if (value === undefined) {
        return ''
    }
    return stringifyYaml(value).trimEnd()
}

function yamlNodeSnapshot(doc: YamlDocument, node: unknown): string {
    return stringifyYaml(node, { schema: doc.schema, verifyAliasOrder: false })
}

function hasYamlMergeKey(map: YAMLMap): boolean {
    return map.items.some(({ key }) => isScalar(key) && typeof key.value === 'symbol' && key.value.description === '<<')
}

function oauthRulesBlockText(doc: YamlDocument, key: string, parsed: unknown): string {
    const node = doc.get(key, true)
    if ((key === OAUTH_ERROR_RULES_KEY || key === 'oauth-model-alias') && node !== undefined) {
        keepOAuthErrorRuleScalars(doc, node)
        const text = yamlNodeSnapshot(doc, node)
        return key === OAUTH_ERROR_RULES_KEY ? text : text.trimEnd()
    }
    return isMap(node) || isAlias(node) || (isScalar(node) && node.value === null)
        ? yamlNodeSnapshot(doc, node).trimEnd()
        : yamlBlockToText(parsed ?? {})
}

function setOAuthRulesBlockInDoc(doc: YamlDocument, path: YamlPath, text: string): void {
    if (isAlias(doc.getIn(path, true)) || (!doc.hasIn(path) && configPathValue(doc.toJS(), path) !== undefined)) {
        throw new SharedConfigYamlValueError()
    }
    if (!text.trim()) {
        doc.deleteIn(path)
        return
    }
    const snippet = parseConfigDocument(text)
    const node = snippet.contents ?? doc.createNode(null)
    node.commentBefore = [snippet.commentBefore, node.commentBefore].filter(Boolean).join('\n') || undefined
    node.comment = [node.comment, snippet.comment].filter(Boolean).join('\n') || undefined
    doc.setIn(path, node)
}

function parseYamlBlockText(value: string): unknown {
    const trimmed = value.trim()
    if (!trimmed) {
        return undefined
    }
    const doc = parseDocument(trimmed)
    if (doc.errors.length > 0) {
        throw new Error(doc.errors[0]?.message ?? 'Invalid YAML block')
    }
    return doc.toJS()
}

const DECIMAL_PAYLOAD_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i

function parseConfigDocument(value: string): YamlDocument {
    const doc = parseDocument(configYamlParseText(value), {
        intAsBigInt: true,
        merge: true,
        customTags: tags =>
            tags.map(tag => {
                if (typeof tag === 'string' || tag.tag !== 'tag:yaml.org,2002:float' || !tag.stringify) {
                    return tag
                }
                const write = tag.stringify
                return {
                    ...tag,
                    // Editing a sibling must not rewrite a saved decimal through a JavaScript number.
                    stringify: (node, ...args) =>
                        isScalar(node) &&
                        typeof node.value === 'number' &&
                        node.source &&
                        DECIMAL_PAYLOAD_NUMBER.test(node.source) &&
                        Object.is(Number(node.source), node.value)
                            ? node.source
                            : write(node, ...args),
                }
            }),
    })
    if (doc.errors.length > 0) {
        throw new Error(doc.errors[0]?.message ?? 'Invalid YAML')
    }
    return doc
}

const configChild = (value: unknown, key: string | number): unknown => {
    if (typeof key === 'number') {
        return Array.isArray(value) ? value[key] : undefined
    }
    const mapping = asRecord(value)
    return mapping && Object.prototype.hasOwnProperty.call(mapping, key) ? mapping[key] : undefined
}
const configPathValue = (source: unknown, path: YamlConfigPath): unknown => path.reduce(configChild, source)

const isConfigSecretPlaceholder = (value: unknown) =>
    typeof value === 'string' && /^__CLI_PROXY_CONFIG_SECRET_[0-9a-f]{32}__$/.test(value)

const RESTART_CONFIG_FIELDS = [
    'host',
    'port',
    'tls.enable',
    'tls.cert',
    'tls.key',
    'tls.http-redirect-port',
    'model-refresh-interval',
    'commercial-mode',
] as const

export function getConfigRestartFields(previousYaml: string, nextYaml: string): string[] {
    const read = (source: string) => {
        try {
            const document = parseDocument(activeConfigYaml(source), {
                intAsBigInt: true,
                merge: true,
                uniqueKeys: false,
            })
            return document.errors.length ? undefined : ((document.toJS() ?? {}) as unknown)
        } catch {
            // An unreadable previous file must remain repairable from source mode.
            return undefined
        }
    }
    const previous = read(previousYaml)
    const next = read(nextYaml)
    if (previous === undefined || next === undefined) {
        return []
    }
    const startupValue = (source: unknown, id: (typeof RESTART_CONFIG_FIELDS)[number]) => {
        const field = yamlConfigField(id)!
        const raw = configPathValue(source, field.path)
        if (field.kind === 'boolean') {
            return normalizeBoolean(raw) ?? field.defaultValue
        }
        if (field.kind === 'integer') {
            if (id === 'model-refresh-interval' && typeof raw === 'bigint' && raw < 0n) {
                return '0'
            }
            return raw == null ? field.defaultValue : String(raw)
        }
        if (id === 'tls.cert' || id === 'tls.key') {
            return typeof raw === 'string' ? raw.trim() : ''
        }
        return raw ?? field.defaultValue
    }
    return RESTART_CONFIG_FIELDS.filter(id => startupValue(previous, id) !== startupValue(next, id))
}

function readYamlFieldValue(field: YamlConfigField, raw: unknown, literal?: string): YamlConfigFieldValue | undefined {
    if (field.id === 'disable-image-generation') {
        return parseDisableImageGeneration(literal ?? raw)
    }
    if (field.kind === 'boolean') {
        return normalizeBoolean(raw)
    }
    if (field.kind === 'integer') {
        if (
            typeof raw !== 'bigint' ||
            (field.integerRange && (raw < BigInt(field.integerRange[0]) || raw > BigInt(field.integerRange[1])))
        ) {
            return undefined
        }
        return String(raw)
    }
    if (field.kind === 'string') {
        if (field.choices) {
            const value =
                field.id === 'claude.cloak-cache-ttl' && typeof raw === 'string' ? raw.trim().toLowerCase() : raw
            return typeof value === 'string' && field.choices.includes(value) ? value : undefined
        }
        if (typeof raw === 'string') {
            return raw
        }
        if (typeof raw === 'boolean' || typeof raw === 'bigint' || typeof raw === 'number') {
            return literal ?? String(raw)
        }
    }
    if (field.kind === 'scalar') {
        if (typeof raw === 'boolean') {
            return raw
        }
        if (typeof raw === 'bigint' || (typeof raw === 'number' && Number.isFinite(raw))) {
            return String(raw)
        }
    }
    return undefined
}

function isModelCatalogSource(value: string): boolean {
    const source = value.trim()
    if (!source || /^(?:\/|[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(source)) {
        return true
    }
    try {
        const url = new URL(source.replace(/\[(?<address>[0-9a-f:.]+)%(?:25)?[^\]]+]/i, '[$<address>]'))
        return ['http:', 'https:'].includes(url.protocol) && Boolean(url.hostname) && !url.username && !url.password
    } catch {
        return false
    }
}

const MAX_RESPONSE_COMPRESSION_BYTES = 65_536
const MIN_REMOTE_MANAGEMENT_CHECK_SECONDS = 30
const YAML_INTEGER_BITS = 64

const RELAY_PRIVATE_PATH = ['codex', 'live-media-relay', 'disable-private-remote-ips']
const RELAY_LEGACY_PRIVATE_PATH = ['codex', 'live-media-relay', 'allow-private-remote-ips']
const PUBLIC_PAYLOAD_BUDGETS = new Set([
    'max_tokens',
    'max_completion_tokens',
    'max_output_tokens',
    'generationConfig.maxOutputTokens',
    'thinking.budget_tokens',
])

function effectiveYamlValue(field: YamlConfigField, value: YamlConfigFieldValue): YamlConfigFieldValue {
    switch (field.id) {
        case 'redis-usage-queue-retention-seconds': {
            const seconds = Number(value)
            const { defaultValue, maximum } = REDIS_USAGE_QUEUE_RETENTION_SECONDS
            if (seconds <= 0) {
                return String(defaultValue)
            }
            return seconds > maximum ? String(maximum) : value
        }
        case 'error-logs-max-files':
            return Number(value) < 0 ? '10' : value
        case 'logs-max-total-size-mb':
        case 'max-retry-credentials':
        case 'model-refresh-interval':
        case 'auto-refresh-interval':
            return Number(value) < 0 ? '0' : value
        case 'usage-retention.days':
            return value === '0' ? '-1' : value
        case 'usage-retention.warning-threshold-pct':
            return value === '0' ? '80' : value
        case 'codex.live-media-relay.max-sessions':
            return Number(value) <= 0 ? '32' : value
        case 'max-request-body-bytes':
            return Number(value) < 0 ? '0' : value
        case 'response-compression.min-bytes': {
            const bytes = Number(value)
            if (bytes <= 0) {
                return '1024'
            }
            return bytes > MAX_RESPONSE_COMPRESSION_BYTES ? String(MAX_RESPONSE_COMPRESSION_BYTES) : value
        }
        case 'codex.upstream-request-compression-min-bytes':
            return Number(value) <= 0 ? '1024' : value
        case 'client.codex.web-search-result-cache.limit':
            return value === '0' ? '1024' : value
        case 'remote-management.check-interval':
            return Number(value) < MIN_REMOTE_MANAGEMENT_CHECK_SECONDS ? '180' : value
        case 'pprof.addr':
        case 'gpt-image-2-base-model':
        case 'video-result-auth-cache-ttl':
            return String(value).trim() || field.defaultValue || value
        case 'routing.strategy':
            return parseRoutingStrategy(value)
        default:
            return value
    }
}

function readYamlConfigFields(doc: YamlDocument, parsed: unknown): YamlConfigFieldStates {
    const fields: YamlConfigFieldStates = {}
    const hiddenHomeGroups = new Set(
        ['credential-in-flight', 'credential-concurrency'].filter(key => {
            const group = configChild(parsed, key)
            return (
                isConfigSecretPlaceholder(group) || Object.keys(asRecord(group) ?? {}).some(isConfigSecretPlaceholder)
            )
        })
    )
    const read = (field: YamlConfigField, path: YamlConfigPath, raw: unknown): YamlConfigFieldState => {
        if (field.owner === 'runtime') {
            return { source: 'unset' }
        }
        const node = doc.getIn(path, true)
        const parentIsShared =
            (field.editable || field.target === 'routingSessionAffinityRebindOnModels') &&
            path.some((_, index) => {
                const parentPath = path.slice(0, index)
                const parent = index === 0 ? doc.contents : doc.getIn(parentPath, true)
                if (parent != null) {
                    return !isMap(parent) || Boolean(parent.anchor)
                }
                return index > 0 && parent === undefined && configPathValue(parsed, parentPath) !== undefined
            })
        const shared = isAlias(node) || (isNode(node) && Boolean(node.anchor)) || parentIsShared
        const source = node === undefined || isAlias(node) ? 'inherited' : 'yaml'
        const missing = raw === null || raw === undefined
        let state: YamlConfigFieldState
        if (field.id === 'remote-management.auto-update-panel') {
            const disabled = normalizeBoolean(
                configPathValue(parsed, ['remote-management', 'disable-auto-update-panel'])
            )
            if (disabled !== undefined) {
                return { source: 'legacy', value: !disabled }
            }
        }
        if (field.id === 'remote-management.disable-auto-update-panel' && missing) {
            const enabled = normalizeBoolean(configPathValue(parsed, ['remote-management', 'auto-update-panel']))
            if (enabled !== undefined) {
                return { source: 'fallback', value: !enabled, from: 'remote-management.auto-update-panel' }
            }
        }
        if (field.id === 'routing.session-affinity' && raw === undefined) {
            const enabled = normalizeBoolean(configPathValue(parsed, ['routing', 'claude-code-session-affinity']))
            if (enabled !== undefined) {
                return { source: 'legacy', value: enabled, from: 'routing.claude-code-session-affinity' }
            }
        }
        if (field.id === RELAY_PRIVATE_PATH.join('.') && raw === undefined) {
            const allowed = normalizeBoolean(configPathValue(parsed, RELAY_LEGACY_PRIVATE_PATH))
            if (allowed !== undefined) {
                return { source: 'legacy', value: !allowed, from: RELAY_LEGACY_PRIVATE_PATH.join('.') }
            }
        }
        if (isConfigSecretPlaceholder(raw) || (missing && hiddenHomeGroups.has(String(path[0])))) {
            state = { source: 'redacted' }
        } else if (
            field.inherits &&
            (missing || raw === '' || (field.inherits === 'request-retry' && typeof raw === 'bigint' && raw < 0n))
        ) {
            const inherited = yamlConfigField(field.inherits)
            const fallback = inherited
                ? read(inherited, inherited.path, configPathValue(parsed, inherited.path))
                : undefined
            state = { source: 'fallback', from: field.inherits, value: fallback?.effective ?? fallback?.value }
        } else if (raw === null && (field.choices || field.integerRange)) {
            state = { source: 'unsupported' }
        } else if (missing) {
            state =
                field.defaultValue === undefined
                    ? { source: 'unset' }
                    : { source: 'default', value: field.defaultValue }
        } else if (field.statusOnly) {
            state = { source }
        } else if (field.kind === 'list') {
            const modelExceptions = field.id === 'routing.session-affinity-rebind-on-models'
            const validModelList =
                !modelExceptions || (isSeq(node) && node.items.every(item => isScalar(item) && item.value !== null))
            state = Array.isArray(raw) && validModelList ? { source, size: raw.length } : { source: 'unsupported' }
        } else if (field.kind === 'object') {
            const mapping = asRecord(raw)
            state = mapping ? { source, size: Object.keys(mapping).length } : { source: 'unsupported' }
        } else {
            const scalar = isAlias(node) ? node.resolve(doc) : node
            const publicBudget =
                typeof raw === 'string' &&
                path[0] === 'payload' &&
                (path[1] === 'default-raw' || path[1] === 'override-raw') &&
                path[3] === 'params' &&
                PUBLIC_PAYLOAD_BUDGETS.has(String(path[4])) &&
                /^-?(?:0|[1-9]\d*)$/.test(raw.trim())
            const literal = isScalar(scalar) ? scalar.source : undefined
            const value = publicBudget ? raw.trim() : readYamlFieldValue(field, raw, literal)
            const missingSource = field.kind === 'scalar' ? source : 'unsupported'
            state = value === undefined ? { source: missingSource } : { source, value }
            if (value !== undefined) {
                const effective = effectiveYamlValue(field, value)
                if (effective !== value) {
                    state.effective = effective
                }
            }
        }
        return shared ? { ...state, shared: true } : state
    }
    for (const field of VISUAL_YAML_FIELDS) {
        if (!field.template) {
            fields[field.id] = read(field, field.path, configPathValue(parsed, field.path))
            continue
        }
        // Client API keys are map keys, including on older servers that return them unmasked.
        if (field.privateKeys) {
            continue
        }
        const expand = (raw: unknown, path: YamlConfigPath): void => {
            if (path.length === field.path.length) {
                const id = yamlConfigPathId(path)
                fields[id] ??= { ...read(field, path, raw), instance: { schemaId: field.id, path } }
                return
            }
            const next = field.path[path.length]
            if (next === '[]') {
                if (Array.isArray(raw)) {
                    raw.forEach((item, index) => expand(item, [...path, index]))
                }
            } else if (next === '{*}') {
                for (const [key, value] of Object.entries(asRecord(raw) ?? {})) {
                    if (!isConfigSecretPlaceholder(key)) {
                        expand(value, [...path, key])
                    }
                }
            } else if (raw != null) {
                expand(configChild(raw, next), [...path, next])
            }
        }
        expand(parsed, [])
    }
    return fields
}

export function readVisualYamlFieldCatalog(yaml: string): YamlConfigFieldStates {
    const document = parseConfigDocument(activeConfigYaml(yaml))
    if (document.contents !== null && !isMap(document.contents)) {
        throw new Error('Configuration must be a YAML map')
    }
    return readYamlConfigFields(document, document.toJS())
}

function setYamlBlockTextInDoc(doc: YamlDocument, path: YamlPath, value: string): void {
    const parsed = parseYamlBlockText(value)
    if (parsed === undefined) {
        if (docHas(doc, path)) {
            doc.deleteIn(path)
        }
        return
    }
    doc.setIn(path, parsed)
}

function parseStringList(raw: unknown): string[] {
    return Array.isArray(raw) ? raw.map(item => String(item ?? '').trim()).filter(Boolean) : []
}

function parseLiveICEServers(raw: unknown): CodexLiveICEServerDraft[] {
    if (!Array.isArray(raw)) {
        return []
    }
    return raw.map((item, index) => {
        const server = asRecord(item)
        return {
            id: `ice-${index}`,
            urlsText: Array.isArray(server?.urls) ? server.urls.map(url => String(url ?? '')).join('\n') : '',
            username: '',
            usernameConfigured: typeof server?.username === 'string' && server.username.length > 0,
            usernameEdited: false,
            credential: '',
            credentialConfigured: typeof server?.credential === 'string' && server.credential.length > 0,
            credentialEdited: false,
        }
    })
}

function areLiveICEServersEqual(left: CodexLiveICEServerDraft[], right: CodexLiveICEServerDraft[]): boolean {
    return (
        left.length === right.length &&
        left.every((server, index) => {
            const other = right[index]
            return (
                server.id === other.id &&
                server.urlsText === other.urlsText &&
                server.username === other.username &&
                server.usernameConfigured === other.usernameConfigured &&
                server.usernameEdited === other.usernameEdited &&
                server.credential === other.credential &&
                server.credentialConfigured === other.credentialConfigured &&
                server.credentialEdited === other.credentialEdited
            )
        })
    )
}

function readStringListInDoc(doc: YamlDocument, path: string[]): string[] {
    const node = doc.getIn(path, true)
    const sequence = isAlias(node) ? node.resolve(doc) : node
    return isSeq(sequence)
        ? sequence.items.flatMap(item =>
              isScalar(item) && item.value !== null
                  ? [typeof item.value === 'string' ? item.value : (item.source ?? String(item.value))]
                  : []
          )
        : []
}

function setStringListInDoc(doc: YamlDocument, path: YamlPath, value: string[]): void {
    const list = value.map(item => item.trim()).filter(Boolean)
    if (list.length > 0) {
        doc.setIn(path, list)
        return
    }
    if (docHas(doc, path)) {
        doc.deleteIn(path)
    }
}

function syncStringListInDoc(doc: YamlDocument, path: YamlPath, value: string[]): void {
    const list = value.map(item => item.trim()).filter(Boolean)
    if (list.length === 0) {
        if (docHas(doc, path)) {
            doc.deleteIn(path)
        }
        return
    }

    const existing = doc.getIn(path, true)
    if (!isSeq(existing)) {
        doc.setIn(path, list)
        return
    }

    const nodes = existing.items as Node[]
    const available = nodes.map((node, index) => ({
        index,
        value: isScalar(node)
            ? (typeof node.value === 'string' ? node.value : (node.source ?? String(node.value ?? ''))).trim()
            : '',
    }))
    const used = new Set<number>()
    const comments = new Map<Node, string | null | undefined>()
    nodes.forEach((node, index) => {
        comments.set(node, index === 0 ? existing.commentBefore : node.commentBefore)
    })

    const items = list.map(item => {
        const match = available.find(candidate => candidate.value === item && !used.has(candidate.index))
        const node = match ? nodes[match.index] : undefined
        if (match) {
            used.add(match.index)
        }
        if (isScalar(node)) {
            node.value = item
            return node
        }
        return doc.createNode(item) as Node
    })

    items.forEach(node => {
        node.commentBefore = comments.get(node)
    })
    existing.items = items
    existing.commentBefore = items[0]?.commentBefore
    if (items[0]) {
        items[0].commentBefore = undefined
    }
}

const providerConfigKeys = [
    'gemini-api-key',
    'interactions-api-key',
    'codex-api-key',
    'claude-api-key',
    'vertex-api-key',
    'meta-api-key',
    'xai-api-key',
    'openai-compatibility',
] as const

function normalizeProviderConfigModels(value: unknown): unknown {
    if (!Array.isArray(value)) {
        return value
    }
    return value.map(provider => {
        const record = asRecord(provider)
        if (!record || !Array.isArray(record.models)) {
            return provider
        }
        return {
            ...record,
            models: record.models.map(rewriteModelMetadataForYaml),
        }
    })
}

function buildProviderConfigText(parsed: Record<string, unknown>): string {
    return yamlBlockToText(
        Object.fromEntries(providerConfigKeys.map(key => [key, normalizeProviderConfigModels(parsed[key] ?? [])]))
    )
}

function setProviderConfigTextInDoc(doc: YamlDocument, value: string): void {
    const parsed = parseYamlBlockText(value)
    const record = asRecord(parsed) ?? {}
    providerConfigKeys.forEach(key => {
        const nextValue = record[key]
        if (nextValue === undefined) {
            doc.setIn([key], [])
        } else {
            doc.setIn([key], normalizeProviderConfigModels(nextValue))
        }
    })
}

function arePayloadModelEntriesEqual(left: PayloadRule['models'], right: PayloadRule['models']): boolean {
    if (left === right) {
        return true
    }
    if (left.length !== right.length) {
        return false
    }
    for (let i = 0; i < left.length; i++) {
        const current = left[i]
        const next = right[i]
        if (!current || !next) {
            return false
        }
        if (
            current.id !== next.id ||
            !areMergeValuesEqual(payloadModelIdentity(current), payloadModelIdentity(next)) ||
            !arePayloadParamEntriesEqual(current.match ?? [], next.match ?? []) ||
            !arePayloadParamEntriesEqual(current.notMatch ?? [], next.notMatch ?? [])
        ) {
            return false
        }
    }
    return true
}

function arePayloadParamEntriesEqual(left: PayloadRule['params'], right: PayloadRule['params']): boolean {
    if (left === right) {
        return true
    }
    if (left.length !== right.length) {
        return false
    }
    for (let i = 0; i < left.length; i++) {
        const current = left[i]
        const next = right[i]
        if (!current || !next) {
            return false
        }
        if (
            current.id !== next.id ||
            current.path !== next.path ||
            current.valueType !== next.valueType ||
            current.value !== next.value
        ) {
            return false
        }
    }
    return true
}

function areApiKeyRulesEqual(left: Record<string, ApiKeyModelRule>, right: Record<string, ApiKeyModelRule>): boolean {
    const leftKeys = Object.keys(left).sort()
    const rightKeys = Object.keys(right).sort()
    if (!areStringArraysEqual(leftKeys, rightKeys)) {
        return false
    }
    for (const key of leftKeys) {
        const leftRule = left[key]
        const rightRule = right[key]
        if (!leftRule || !rightRule) {
            return false
        }
        if (
            !areStringArraysEqual([...leftRule.blockedModels].sort(), [...rightRule.blockedModels].sort()) ||
            !areStringArraysEqual([...leftRule.providers].sort(), [...rightRule.providers].sort()) ||
            !areStringArraysEqual([...leftRule.canonicalModels].sort(), [...rightRule.canonicalModels].sort()) ||
            leftRule.policyProfile !== rightRule.policyProfile ||
            leftRule.reservationTtl !== rightRule.reservationTtl
        ) {
            return false
        }
        const leftMappings = Object.entries(leftRule.modelMappings).sort(([a], [b]) => a.localeCompare(b))
        const rightMappings = Object.entries(rightRule.modelMappings).sort(([a], [b]) => a.localeCompare(b))
        if (
            leftMappings.length !== rightMappings.length ||
            leftMappings.some(
                ([source, target], index) =>
                    source !== rightMappings[index]?.[0] || target !== rightMappings[index]?.[1]
            )
        ) {
            return false
        }
        const sortLimits = (limits: ApiKeyPolicyLimit[]) =>
            [...limits].sort(
                (a, b) =>
                    a.window.localeCompare(b.window) ||
                    a.requests.localeCompare(b.requests) ||
                    a.tokens.localeCompare(b.tokens) ||
                    a.costMicro.localeCompare(b.costMicro)
            )
        const leftLimits = sortLimits(leftRule.limits)
        const rightLimits = sortLimits(rightRule.limits)
        if (
            leftLimits.length !== rightLimits.length ||
            leftLimits.some((limit, index) => {
                const other = rightLimits[index]
                return (
                    !other ||
                    limit.window !== other.window ||
                    limit.requests !== other.requests ||
                    limit.tokens !== other.tokens ||
                    limit.costMicro !== other.costMicro
                )
            })
        ) {
            return false
        }
    }
    return true
}

function areStringArraysEqual(left: string[], right: string[]): boolean {
    if (left === right) {
        return true
    }
    if (left.length !== right.length) {
        return false
    }
    for (let i = 0; i < left.length; i++) {
        if (left[i] !== right[i]) {
            return false
        }
    }
    return true
}

function arePluginStoreAuthRulesEqual(left: PluginStoreAuthRule[], right: PluginStoreAuthRule[]): boolean {
    if (left === right) {
        return true
    }
    if (left.length !== right.length) {
        return false
    }
    for (let i = 0; i < left.length; i++) {
        const current = left[i]
        const next = right[i]
        if (!current || !next) {
            return false
        }
        if (
            current.id !== next.id ||
            current.match !== next.match ||
            current.type !== next.type ||
            current.tokenEnv !== next.tokenEnv ||
            current.usernameEnv !== next.usernameEnv ||
            current.passwordEnv !== next.passwordEnv ||
            current.headerName !== next.headerName ||
            current.headerValueEnv !== next.headerValueEnv ||
            current.allowInsecure !== next.allowInsecure ||
            !areStringArraysEqual(current.applyTo, next.applyTo)
        ) {
            return false
        }
    }
    return true
}

function arePayloadRulesEqual(left: PayloadRule[], right: PayloadRule[]): boolean {
    if (left === right) {
        return true
    }
    if (left.length !== right.length) {
        return false
    }
    for (let i = 0; i < left.length; i++) {
        const current = left[i]
        const next = right[i]
        if (!current || !next) {
            return false
        }
        if (current.id !== next.id) {
            return false
        }
        if (!arePayloadModelEntriesEqual(current.models, next.models)) {
            return false
        }
        if (!arePayloadParamEntriesEqual(current.params, next.params)) {
            return false
        }
    }
    return true
}

function arePayloadFilterRulesEqual(left: PayloadFilterRule[], right: PayloadFilterRule[]): boolean {
    if (left === right) {
        return true
    }
    if (left.length !== right.length) {
        return false
    }
    for (let i = 0; i < left.length; i++) {
        const current = left[i]
        const next = right[i]
        if (!current || !next) {
            return false
        }
        if (current.id !== next.id) {
            return false
        }
        if (!arePayloadModelEntriesEqual(current.models, next.models)) {
            return false
        }
        if (!areStringArraysEqual(current.params, next.params)) {
            return false
        }
    }
    return true
}

function areMergeValuesEqual(left: unknown, right: unknown): boolean {
    if (Object.is(left, right)) {
        return true
    }
    if (Array.isArray(left) || Array.isArray(right)) {
        if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
            return false
        }
        return left.every((value, index) => areMergeValuesEqual(value, right[index]))
    }
    const leftRecord = asRecord(left)
    const rightRecord = asRecord(right)
    if (!leftRecord || !rightRecord) {
        return false
    }
    const leftKeys = Object.keys(leftRecord)
    const rightKeys = Object.keys(rightRecord)
    return (
        leftKeys.length === rightKeys.length &&
        leftKeys.every(
            key =>
                Object.prototype.hasOwnProperty.call(rightRecord, key) &&
                areMergeValuesEqual(leftRecord[key], rightRecord[key])
        )
    )
}

export class SharedConfigYamlValueError extends Error {
    constructor() {
        super('This change affects a shared YAML value. Undo the form edit, then review its references in source mode.')
    }
}

function readSharedYamlValues(doc: YamlDocument): Map<Alias, string | undefined> {
    const anchors = new Map<string, Node>()
    const serialized = new Map<Node, string>()
    const aliases = new Map<Alias, string | undefined>()
    visit(doc, {
        Node(_key, node) {
            if (!isAlias(node)) {
                if (node.anchor) {
                    anchors.set(node.anchor, node)
                }
                return
            }
            const target = anchors.get(node.source)
            if (target && !serialized.has(target)) {
                serialized.set(target, yamlNodeSnapshot(doc, target))
            }
            aliases.set(node, target && serialized.get(target))
        },
    })
    return aliases
}

export function patchKnownYamlFields(
    doc: YamlDocument,
    map: YAMLMap,
    before: Record<string, unknown>,
    after: Record<string, unknown>,
    legacyKeys: Record<string, string> = {},
    sequenceSources?: Record<string, number[]>
): void {
    const patchNode = (node: unknown, previous: unknown, next: unknown, sources?: number[]): Node => {
        const oldRecord = asRecord(previous)
        const newRecord = asRecord(next)
        if (isMap(node) && oldRecord && newRecord) {
            patchKnownYamlFields(doc, node, oldRecord, newRecord)
            return node
        }
        if (isSeq(node) && Array.isArray(previous) && Array.isArray(next) && node.items.length === previous.length) {
            const items = [...node.items]
            if (sources) {
                node.items = next.map((value, index) => {
                    const source = sources[index]
                    if (source === undefined) {
                        return doc.createNode(value)
                    }
                    return areMergeValuesEqual(previous[source], value)
                        ? items[source]
                        : patchNode(items[source], previous[source], value)
                })
                return node
            }
            const used = new Set<number>()
            const indexes = next.map(value => {
                const index = previous.findIndex((entry, i) => !used.has(i) && areMergeValuesEqual(entry, value))
                if (index >= 0) {
                    used.add(index)
                }
                return index
            })
            const unmatched = previous.map((_, i) => i).filter(i => !used.has(i))
            node.items = next.map((value, index) => {
                const match = indexes[index]!
                if (match >= 0) {
                    return items[match]
                }
                const old = unmatched.shift()
                return old === undefined ? doc.createNode(value) : patchNode(items[old], previous[old], value)
            })
            return node
        }
        const replacement = doc.createNode(next)
        if (isNode(node)) {
            replacement.comment = node.comment
            replacement.commentBefore = node.commentBefore
            replacement.spaceBefore = node.spaceBefore
            if (isScalar(node) && isScalar(replacement) && typeof node.value === typeof replacement.value) {
                replacement.type = node.type
            }
        }
        return replacement
    }
    const own = (record: Record<string, unknown>, key: string) =>
        Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        const previous = own(before, key)
        const next = own(after, key)
        if (areMergeValuesEqual(previous, next)) {
            continue
        }
        const legacy = own(legacyKeys, key) as string | undefined
        if (next === undefined) {
            map.delete(key)
        } else {
            const node = map.has(key) || !legacy ? map.get(key, true) : map.get(legacy, true)
            map.set(key, patchNode(node, previous, next, sequenceSources?.[key]))
        }
        if (legacy) {
            map.delete(legacy)
        }
    }
}

function mergeVisualChanges(current: unknown, next: unknown, baseline: unknown): { value: unknown; baseline: unknown } {
    if (areMergeValuesEqual(next, baseline)) {
        return { value: current, baseline: current }
    }

    const currentRecord = asRecord(current)
    const nextRecord = asRecord(next)
    const baselineRecord = asRecord(baseline)
    if (!currentRecord || !nextRecord || !baselineRecord) {
        return { value: next, baseline }
    }

    const value: Record<string, unknown> = Object.create(null)
    const mergedBaseline: Record<string, unknown> = Object.create(null)
    const keys = new Set([...Object.keys(currentRecord), ...Object.keys(nextRecord), ...Object.keys(baselineRecord)])
    for (const key of keys) {
        const merged = mergeVisualChanges(
            Object.prototype.hasOwnProperty.call(currentRecord, key) ? currentRecord[key] : undefined,
            Object.prototype.hasOwnProperty.call(nextRecord, key) ? nextRecord[key] : undefined,
            Object.prototype.hasOwnProperty.call(baselineRecord, key) ? baselineRecord[key] : undefined
        )
        if (merged.value !== undefined) {
            value[key] = merged.value
        }
        if (merged.baseline !== undefined) {
            mergedBaseline[key] = merged.baseline
        }
    }
    return { value, baseline: mergedBaseline }
}

const VISUAL_SCALAR_FIELDS = [
    'host',
    'port',
    'tlsEnable',
    'tlsCert',
    'tlsKey',
    'tlsHttpRedirectPort',
    'tlsRequireForAuth',
    'tlsTrustForwardedProto',
    'rmAllowRemote',
    'rmSecretKey',
    'rmDisableControlPanel',
    'rmAutoUpdatePanel',
    'rmAutoUpdateCPA',
    'rmAutoCheckUpdate',
    'rmCheckInterval',
    'rmPanelRepo',
    'rmCpaRepo',
    'authDir',
    'usageDataDir',
    'usageStatisticsFile',
    'pluginsEnabled',
    'pluginsDir',
    'pluginConfigsText',
    'apiKeysText',
    'apiKeyAliasesText',
    'debug',
    'commercialMode',
    'loggingToFile',
    'requestLog',
    'pprofEnable',
    'pprofAddr',
    'logsMaxTotalSizeMb',
    'imageArtifactCacheRetentionDays',
    'imageArtifactCacheMaxTotalSizeMb',
    'errorLogsMaxFiles',
    'redisUsageQueueRetentionSeconds',
    'usageStatisticsEnabled',
    'usageRetentionDays',
    'usageRetentionMaxDbSizeMb',
    'usageRetentionWarningThresholdPct',
    'autoRefreshInterval',
    'modelRefreshInterval',
    'proxyUrl',
    'forceModelPrefix',
    'enableGeminiCliEndpoint',
    'passthroughHeaders',
    'disableImageGeneration',
    'gptImage2BaseModel',
    'videoResultAuthCacheTTL',
    'antigravityConnectionPoolEnabled',
    'antigravityConnectionPoolIdleTimeout',
    'antigravityConnectionPoolMaxIdleConnsPerHost',
    'codexLiveMediaRelayEnabled',
    'codexLiveMediaRelayMaxSessions',
    'codexLiveMediaRelayDisablePrivateRemoteIPs',
    'codexLiveMediaRelayPublicIP',
    'codexLiveMediaRelayUDPPortMin',
    'codexLiveMediaRelayUDPPortMax',
    'authAutoRefreshWorkers',
    'requestRetry',
    'maxRetryCredentials',
    'maxRetryInterval',
    'quotaSwitchProject',
    'quotaSwitchPreviewModel',
    'quotaAntigravityCredits',
    'disableCooling',
    'saveCooldownStatus',
    'transientErrorCooldownSeconds',
    'quotaRefreshEnabled',
    'quotaRefreshInterval',
    'quotaRefreshMaxInterval',
    'routingStrategy',
    'routingSessionAffinity',
    'routingSessionAffinitySubagents',
    'routingSessionAffinityTTL',
    'wsAuth',
    'allowQueryAuth',
    'corsAllowedOrigins',
    'providerConfigText',
    'oauthExcludedModelsText',
    'oauthModelAliasText',
    'clientCodexEnableApplyPatch',
    'oauthSettingsText',
    'oauthRequestScopedErrorsText',
    'codexIdentityConfuse',
    'codexOptimizeMultiAgentV2',
    'codexDisableCloaking',
    'codexOrphanDelegationCompatibility',
    'claudeDisableCloakMode',
    'claudeCodeDisableCloakingModelList',
    'claudeModelLevelCooling',
    'xaiInjectXSearch',
] as const satisfies ReadonlyArray<keyof VisualConfigValues>

const VISUAL_STREAMING_FIELDS = ['keepaliveSeconds', 'bootstrapRetries', 'nonstreamKeepaliveInterval'] as const

export function areVisualConfigValuesEqual(left: VisualConfigValues, right: VisualConfigValues): boolean {
    if (!VISUAL_SCALAR_FIELDS.every(field => left[field] === right[field])) {
        return false
    }
    if (!VISUAL_STREAMING_FIELDS.every(field => left.streaming[field] === right.streaming[field])) {
        return false
    }
    const stringListFields = [
        'rmTrustedProxies',
        'pluginStoreSources',
        'antigravitySensitiveWords',
        'devinSensitiveWords',
        'routingSessionAffinityRebindOnModels',
    ] as const
    if (!stringListFields.every(field => areStringArraysEqual(left[field], right[field]))) {
        return false
    }
    if (!arePluginStoreAuthRulesEqual(left.pluginStoreAuth, right.pluginStoreAuth)) {
        return false
    }
    if (!areApiKeyRulesEqual(left.apiKeyRules, right.apiKeyRules)) {
        return false
    }
    if (!areLiveICEServersEqual(left.codexLiveMediaRelayICEServers, right.codexLiveMediaRelayICEServers)) {
        return false
    }
    const mergeFields = ['yamlFieldEdits', 'payloadReplaceRules'] as const
    if (!mergeFields.every(field => areMergeValuesEqual(left[field], right[field]))) {
        return false
    }
    const payloadRuleFields = [
        'payloadDefaultRules',
        'payloadDefaultRawRules',
        'payloadOverrideRules',
        'payloadOverrideRawRules',
    ] as const
    if (!payloadRuleFields.every(field => arePayloadRulesEqual(left[field], right[field]))) {
        return false
    }
    return arePayloadFilterRulesEqual(left.payloadFilterRules, right.payloadFilterRules)
}

export const hasImageArtifactCacheChanges = (
    values: Pick<VisualConfigValues, 'imageArtifactCacheRetentionDays' | 'imageArtifactCacheMaxTotalSizeMb'>,
    baseline: Pick<VisualConfigValues, 'imageArtifactCacheRetentionDays' | 'imageArtifactCacheMaxTotalSizeMb'>
): boolean =>
    values.imageArtifactCacheRetentionDays !== baseline.imageArtifactCacheRetentionDays ||
    values.imageArtifactCacheMaxTotalSizeMb !== baseline.imageArtifactCacheMaxTotalSizeMb

function parseApiKeyRuleInteger(raw: unknown): string {
    if (typeof raw === 'bigint') {
        return raw.toString()
    }
    if (typeof raw === 'number' && Number.isFinite(raw)) {
        return String(raw)
    }
    return typeof raw === 'string' ? raw.trim() : ''
}

function parseApiKeyPolicyLimits(raw: unknown): ApiKeyPolicyLimit[] {
    if (!Array.isArray(raw)) {
        return []
    }
    return raw.flatMap(item => {
        const limit = asRecord(item)
        if (!limit) {
            return []
        }
        const parsed: ApiKeyPolicyLimit = {
            window: typeof limit.window === 'string' ? limit.window.trim() : String(limit.window ?? '').trim(),
            requests: parseApiKeyRuleInteger(limit.requests),
            tokens: parseApiKeyRuleInteger(limit.tokens),
            costMicro: parseApiKeyRuleInteger(limit['cost-micro'] ?? limit.costMicro),
        }
        return parsed.window || parsed.requests || parsed.tokens || parsed.costMicro ? [parsed] : []
    })
}

function parseApiKeyRules(raw: unknown): Record<string, ApiKeyModelRule> {
    const rules: Record<string, ApiKeyModelRule> = Object.create(null)
    const record = asRecord(raw)
    if (!record) {
        return rules
    }
    for (const [apiKey, rawRule] of Object.entries(record)) {
        const key = apiKey.trim()
        const rule = asRecord(rawRule)
        if (!key || !rule) {
            continue
        }
        const mappingsRaw = asRecord(rule['model-mappings'] ?? rule.modelMappings) ?? {}
        const modelMappings = Object.fromEntries(
            Object.entries(mappingsRaw)
                .map(([source, target]) => [source.trim(), String(target ?? '').trim()])
                .filter(([source, target]) => Boolean(source && target))
        )
        const parsed: ApiKeyModelRule = {
            blockedModels: parseStringList(rule['blocked-models'] ?? rule.blockedModels),
            providers: parseStringList(rule.providers),
            canonicalModels: parseStringList(rule['canonical-models'] ?? rule.canonicalModels),
            modelMappings,
            policyProfile:
                typeof (rule['policy-profile'] ?? rule.policyProfile) === 'string'
                    ? String(rule['policy-profile'] ?? rule.policyProfile).trim()
                    : '',
            reservationTtl:
                typeof (rule['reservation-ttl'] ?? rule.reservationTtl) === 'string'
                    ? String(rule['reservation-ttl'] ?? rule.reservationTtl).trim()
                    : '',
            limits: parseApiKeyPolicyLimits(rule.limits),
        }
        if (!isApiKeyModelRuleEmpty(parsed)) {
            rules[key] = parsed
        }
    }
    return rules
}

function serializeApiKeyRuleInteger(raw: string): number | bigint | string {
    const value = raw.trim()
    if (!/^\d+$/.test(value)) {
        return value
    }
    const integer = BigInt(value)
    return integer <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(integer) : integer
}

function serializeApiKeyRulesForYaml(rules: Record<string, ApiKeyModelRule>): Record<string, unknown> {
    const out: Record<string, unknown> = Object.create(null)
    for (const [apiKey, rule] of Object.entries(rules)) {
        const key = apiKey.trim()
        if (!key || isApiKeyModelRuleEmpty(rule)) {
            continue
        }
        const serialized: Record<string, unknown> = {}
        const blockedModels = [...new Set(rule.blockedModels.map(model => model.trim()).filter(Boolean))]
        const providers = [...new Set(rule.providers.map(provider => provider.trim()).filter(Boolean))]
        const canonicalModels = [...new Set(rule.canonicalModels.map(model => model.trim()).filter(Boolean))]
        const modelMappings = Object.fromEntries(
            Object.entries(rule.modelMappings)
                .map(([source, target]) => [source.trim(), target.trim()])
                .filter(([source, target]) => Boolean(source && target))
                .sort(([a], [b]) => a.localeCompare(b))
        )
        if (blockedModels.length > 0) {
            serialized['blocked-models'] = blockedModels
        }
        if (providers.length > 0) {
            serialized.providers = providers
        }
        if (canonicalModels.length > 0) {
            serialized['canonical-models'] = canonicalModels
        }
        if (Object.keys(modelMappings).length > 0) {
            serialized['model-mappings'] = modelMappings
        }
        if (rule.policyProfile.trim()) {
            serialized['policy-profile'] = rule.policyProfile.trim()
        }
        if (rule.reservationTtl.trim()) {
            serialized['reservation-ttl'] = rule.reservationTtl.trim()
        }
        const limits = rule.limits.flatMap(limit => {
            const item: Record<string, unknown> = {}
            if (limit.window.trim()) {
                item.window = limit.window.trim()
            }
            if (limit.requests.trim()) {
                item.requests = serializeApiKeyRuleInteger(limit.requests)
            }
            if (limit.tokens.trim()) {
                item.tokens = serializeApiKeyRuleInteger(limit.tokens)
            }
            if (limit.costMicro.trim()) {
                item['cost-micro'] = serializeApiKeyRuleInteger(limit.costMicro)
            }
            return Object.keys(item).length > 0 ? [item] : []
        })
        if (limits.length > 0) {
            serialized.limits = limits
        }
        out[key] = serialized
    }
    return out
}

function syncApiKeyRules(
    doc: YamlDocument,
    baseline: VisualConfigValues['apiKeyRules'],
    desired: VisualConfigValues['apiKeyRules']
): void {
    const existing = doc.get('api-key-rules', true)
    if (isAlias(existing)) {
        throw new SharedConfigYamlValueError()
    }
    const map = isMap(existing) ? existing : (doc.createNode({}) as YAMLMap)
    const before = serializeApiKeyRulesForYaml(baseline)
    const after = serializeApiKeyRulesForYaml(desired)
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (areMergeValuesEqual(before[key], after[key])) {
            continue
        }
        const next = asRecord(after[key])
        if (!next) {
            map.delete(key)
            continue
        }
        const node = map.get(key, true)
        if (isAlias(node)) {
            throw new SharedConfigYamlValueError()
        }
        const rule = isMap(node) ? node : (doc.createNode({}) as YAMLMap)
        patchKnownYamlFields(doc, rule, asRecord(before[key]) ?? {}, next, {
            'blocked-models': 'blockedModels',
            'canonical-models': 'canonicalModels',
            'model-mappings': 'modelMappings',
            'policy-profile': 'policyProfile',
            'reservation-ttl': 'reservationTtl',
        })
        map.set(key, rule)
    }
    if (map.items.length) {
        doc.set('api-key-rules', map)
    } else {
        doc.delete('api-key-rules')
    }
    const effective = parseApiKeyRules(configPathValue(doc.toJS(), ['api-key-rules']))
    if (!areMergeValuesEqual(serializeApiKeyRulesForYaml(effective), after)) {
        throw new SharedConfigYamlValueError()
    }
}

const PLUGIN_STORE_AUTH_TYPES: PluginStoreAuthType[] = ['none', 'bearer', 'basic', 'header', 'github-token']
const PLUGIN_STORE_AUTH_APPLY_TO: PluginStoreAuthApplyTo[] = ['registry', 'metadata', 'artifact']

function parsePluginStoreAuthType(raw: unknown): PluginStoreAuthType {
    const value = String(raw ?? '')
        .trim()
        .toLowerCase()
    return PLUGIN_STORE_AUTH_TYPES.includes(value as PluginStoreAuthType) ? (value as PluginStoreAuthType) : 'none'
}

function parsePluginStoreAuthApplyTo(raw: unknown): PluginStoreAuthApplyTo[] {
    return parseStringList(raw)
        .map(item => item.toLowerCase())
        .filter((item): item is PluginStoreAuthApplyTo =>
            PLUGIN_STORE_AUTH_APPLY_TO.includes(item as PluginStoreAuthApplyTo)
        )
}

function parsePluginStoreAuthRules(raw: unknown): PluginStoreAuthRule[] {
    if (!Array.isArray(raw)) {
        return []
    }

    return raw
        .map((item, index): PluginStoreAuthRule | null => {
            const record = asRecord(item)
            if (!record) {
                return null
            }
            const match = typeof record.match === 'string' ? record.match : ''
            const rule: PluginStoreAuthRule = {
                id: `plugin-store-auth-${index}`,
                match,
                applyTo: parsePluginStoreAuthApplyTo(record['apply-to'] ?? record.apply_to),
                type: parsePluginStoreAuthType(record.type),
                tokenEnv: typeof record['token-env'] === 'string' ? record['token-env'] : '',
                usernameEnv: typeof record['username-env'] === 'string' ? record['username-env'] : '',
                passwordEnv: typeof record['password-env'] === 'string' ? record['password-env'] : '',
                headerName: typeof record['header-name'] === 'string' ? record['header-name'] : '',
                headerValueEnv: typeof record['header-value-env'] === 'string' ? record['header-value-env'] : '',
                allowInsecure: normalizeBoolean(record['allow-insecure'] ?? record.allow_insecure) ?? false,
            }
            return rule.match.trim() ||
                rule.type !== 'none' ||
                rule.applyTo.length > 0 ||
                rule.tokenEnv.trim() ||
                rule.usernameEnv.trim() ||
                rule.passwordEnv.trim() ||
                rule.headerName.trim() ||
                rule.headerValueEnv.trim() ||
                rule.allowInsecure
                ? rule
                : null
        })
        .filter((rule): rule is PluginStoreAuthRule => Boolean(rule))
}

export function isPluginStoreAuthMatchMissing(rule: PluginStoreAuthRule, baseline?: PluginStoreAuthRule): boolean {
    return !rule.match.trim() && !areMergeValuesEqual(rule, baseline)
}

function serializePluginStoreAuthRule(rule: PluginStoreAuthRule): Record<string, unknown> {
    const item: Record<string, unknown> = { match: rule.match.trim(), type: rule.type }
    if (rule.applyTo.length) {
        item['apply-to'] = rule.applyTo
    }
    for (const [key, value] of [
        ['token-env', rule.tokenEnv],
        ['username-env', rule.usernameEnv],
        ['password-env', rule.passwordEnv],
        ['header-name', rule.headerName],
        ['header-value-env', rule.headerValueEnv],
    ]) {
        if (value.trim()) {
            item[key] = value.trim()
        }
    }
    if (rule.allowInsecure) {
        item['allow-insecure'] = true
    }
    return item
}

function syncPluginStoreAuthRules(
    doc: YamlDocument,
    baseline: PluginStoreAuthRule[],
    desired: PluginStoreAuthRule[]
): void {
    const path = ['plugins', 'store-auth']
    const existing = doc.getIn(path, true)
    if (!isSeq(existing) && (isAlias(existing) || baseline.length)) {
        throw new SharedConfigYamlValueError()
    }
    const sequence = isSeq(existing) ? existing : (doc.createNode([]) as YAMLSeq)
    const priorById = new Map(baseline.map(rule => [rule.id, rule]))
    const nextById = new Map(desired.map(rule => [rule.id, rule]))
    sequence.items = sequence.items.flatMap((node, index) => {
        const id = `plugin-store-auth-${index}`
        const previous = priorById.get(id)
        if (!previous) {
            return [node]
        }
        const next = nextById.get(id)
        if (!next) {
            return []
        }
        if (!areMergeValuesEqual(previous, next)) {
            if (!isMap(node)) {
                throw new SharedConfigYamlValueError()
            }
            patchKnownYamlFields(
                doc,
                node,
                serializePluginStoreAuthRule(previous),
                serializePluginStoreAuthRule(next),
                {
                    'apply-to': 'apply_to',
                    'allow-insecure': 'allow_insecure',
                }
            )
        }
        return [node]
    })
    for (const rule of desired) {
        if (!priorById.has(rule.id)) {
            sequence.items.push(doc.createNode(serializePluginStoreAuthRule(rule)))
        }
    }
    if (sequence.items.length) {
        doc.setIn(path, sequence)
    } else {
        doc.deleteIn(path)
        deleteIfMapEmpty(doc, ['plugins'])
    }
}

const JSON_STRING_OR_NUMBER = /"(?:[^"\\]|\\[\s\S])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g

function decimalPayloadValue(text: string): string {
    const [coefficient, exponent = '0'] = text.toLowerCase().split('e')
    const [integer, fraction = ''] = coefficient.split('.')
    const digits = `${integer.replace(/^[+-]/, '')}${fraction}`.replace(/^0+/, '')
    if (!digits) {
        return '0'
    }
    const significant = digits.replace(/0+$/, '')
    const scale = BigInt(exponent) + BigInt(digits.length - significant.length - fraction.length)
    return `${text.startsWith('-') ? '-' : ''}${significant}e${scale}`
}

function isSafePayloadNumber(text: string, value: number): boolean {
    return (
        text !== '' &&
        Number.isFinite(value) &&
        (!Number.isInteger(value) || Number.isSafeInteger(value)) &&
        (!DECIMAL_PAYLOAD_NUMBER.test(text) || decimalPayloadValue(text) === decimalPayloadValue(String(value)))
    )
}

function serializePayloadParamValue(param: PayloadParamEntry, rawJson = false): unknown {
    const text = param.value.trim()
    if (rawJson || param.valueType === 'json') {
        const errorMessage = 'Invalid payload JSON: ' + param.path
        let parsed: unknown
        try {
            parsed = JSON.parse(text)
        } catch {
            throw new Error(errorMessage)
        }
        if (rawJson) {
            return param.value
        }
        for (const [token] of text.matchAll(JSON_STRING_OR_NUMBER)) {
            if (!token.startsWith('"') && !isSafePayloadNumber(token, Number(token))) {
                throw new Error(errorMessage)
            }
        }
        return parsed
    }
    if (param.valueType === 'number') {
        const value = Number(text)
        if (!isSafePayloadNumber(text, value)) {
            throw new Error('Invalid payload number: ' + param.path)
        }
        return value
    }
    if (param.valueType === 'boolean') {
        if (text !== 'true' && text !== 'false') {
            throw new Error('Invalid payload boolean: ' + param.path)
        }
        return text === 'true'
    }
    return param.value
}

export function getPayloadParamValidationError(
    param: PayloadParamEntry,
    rawJson = false
): PayloadParamValidationErrorCode | undefined {
    try {
        serializePayloadParamValue(param, rawJson)
    } catch {
        if (rawJson || param.valueType === 'json') {
            return 'payload_invalid_json'
        }
        if (param.valueType === 'number' || param.valueType === 'boolean') {
            return `payload_invalid_${param.valueType}`
        }
    }
    return undefined
}

const INVALID_PAYLOAD_VALUE = Symbol()

function comparablePayloadParamValue(param: PayloadParamEntry, rawJson = false): unknown {
    try {
        return serializePayloadParamValue(param, rawJson)
    } catch {
        return [INVALID_PAYLOAD_VALUE, param.valueType, param.value]
    }
}

function parsePayloadParamValue(raw: unknown): { valueType: PayloadParamValueType; value: string } {
    if (typeof raw === 'number' || typeof raw === 'bigint') {
        return { valueType: 'number', value: String(raw) }
    }

    if (typeof raw === 'boolean') {
        return { valueType: 'boolean', value: String(raw) }
    }

    if (raw === null || typeof raw === 'object') {
        return { valueType: 'json', value: parseRawPayloadParamValue(raw) }
    }

    return { valueType: 'string', value: String(raw ?? '') }
}

function parsePayloadProtocol(raw: unknown): string | undefined {
    if (typeof raw !== 'string') {
        return undefined
    }
    return raw.trim() ? raw : undefined
}

const PAYLOAD_CONDITIONS = { match: 'match', notMatch: 'not-match' } as const

function parsePayloadConditions(raw: unknown, id: string): PayloadParamEntry[] {
    if (raw === null) {
        return []
    }
    if (!Array.isArray(raw)) {
        throw new Error('Invalid payload condition sequence')
    }
    return raw.flatMap((item, index) => {
        const record = asRecord(item)
        if (!record) {
            throw new Error('Invalid payload condition map')
        }
        return Object.entries(record).map(([path, value], fieldIndex) => ({
            id: `${id}-${index}-${fieldIndex}`,
            path,
            ...parsePayloadParamValue(value),
        }))
    })
}

export function getPayloadModelHeaderError(
    headers: PayloadHeaderEntry[] | undefined
): 'payload_invalid_headers' | undefined {
    const names = new Set<string>()
    for (const header of headers ?? []) {
        const name = header.name
        if (names.has(name)) {
            return 'payload_invalid_headers'
        }
        names.add(name)
    }
    return undefined
}

const samePayloadParamValue = (prior: PayloadParamEntry | undefined, entry: PayloadParamEntry): boolean =>
    prior?.valueType === entry.valueType && prior.value === entry.value

function hasInvalidPayloadParams(
    params: (PayloadParamEntry | string)[],
    baseline: (PayloadParamEntry | string)[] = [],
    rawJson = false
): boolean {
    return params.some(
        entry =>
            typeof entry !== 'string' &&
            entry.path.trim() &&
            !samePayloadParamValue(
                baseline.find(
                    (prior): prior is PayloadParamEntry => typeof prior !== 'string' && prior.id === entry.id
                ),
                entry
            ) &&
            getPayloadParamValidationError(entry, rawJson)
    )
}

function hasInvalidPayloadModelConditions(models: PayloadModelEntry[], baseline: PayloadModelEntry[]): boolean {
    return models.some(model => {
        const prior = baseline.find(entry => entry.id === model.id)
        return (
            (!areMergeValuesEqual(model.headers, prior?.headers) && getPayloadModelHeaderError(model.headers)) ||
            hasInvalidPayloadParams(model.match ?? [], prior?.match) ||
            hasInvalidPayloadParams(model.notMatch ?? [], prior?.notMatch)
        )
    })
}

export function hasPayloadParamValidationErrors(
    rules: (PayloadRule | PayloadFilterRule)[],
    baseline: (PayloadRule | PayloadFilterRule)[] = [],
    rawJson = false
): boolean {
    return rules.some(rule => {
        const prior = baseline.find(entry => entry.id === rule.id)
        return (
            hasInvalidPayloadParams(rule.params, prior?.params, rawJson) ||
            hasInvalidPayloadModelConditions(rule.models, prior?.models ?? [])
        )
    })
}

function parsePayloadModel(raw: unknown, id: string, source?: Node, document?: YamlDocument): PayloadModelEntry {
    const resolve = (node: unknown) => (isAlias(node) && document ? node.resolve(document) : node)
    const resolved = resolve(source)
    const sourceMap = isMap(resolved) ? resolved : undefined
    const scalarText = (value: unknown, node?: unknown): string => {
        const scalar = resolve(node)
        if (isScalar(scalar)) {
            if (scalar.value === null) {
                return ''
            }
            return typeof scalar.value === 'string' ? scalar.value : (scalar.source ?? String(scalar.value))
        }
        if (value == null || ['string', 'number', 'boolean', 'bigint'].includes(typeof value)) {
            return String(value ?? '')
        }
        throw new Error('Invalid payload scalar condition')
    }
    const record = asRecord(raw)
    const nameRaw = typeof raw === 'string' ? raw : (record?.name ?? record?.id ?? '')
    const name = typeof nameRaw === 'string' ? nameRaw : String(nameRaw ?? '')
    if (!record) {
        return { id, name }
    }

    const extra = { ...record }
    delete extra.name
    delete extra.protocol
    const model: PayloadModelEntry = { id, name, protocol: parsePayloadProtocol(record.protocol) }
    if (record['from-protocol'] !== undefined) {
        model.fromProtocol = scalarText(record['from-protocol'], sourceMap?.get('from-protocol', true))
        delete extra['from-protocol']
    }
    if (record.headers !== undefined) {
        const headers = asRecord(record.headers)
        if (record.headers !== null && !headers) {
            throw new Error('Invalid payload header match')
        }
        const headerNode = resolve(sourceMap?.get('headers', true))
        model.headers =
            isMap(headerNode) && !hasYamlMergeKey(headerNode)
                ? headerNode.items.map((pair, index) => ({
                      id: `${id}-header-${index}`,
                      name: scalarText(undefined, pair.key),
                      value: scalarText(undefined, pair.value),
                  }))
                : Object.entries(headers ?? {}).map(([name, value], index) => ({
                      id: `${id}-header-${index}`,
                      name,
                      value: scalarText(value),
                  }))
        delete extra.headers
    }
    for (const [property, key] of [
        ['exist', 'exist'],
        ['notExist', 'not-exist'],
    ] as const) {
        if (record[key] !== undefined) {
            const value = record[key]
            if (value !== null && !Array.isArray(value)) {
                throw new Error('Invalid payload path condition')
            }
            const sequence = resolve(sourceMap?.get(key, true))
            model[property] = isSeq(sequence)
                ? sequence.items.map(node => scalarText(undefined, node))
                : ((value as unknown[] | null)?.map(path => scalarText(path)) ?? [])
            delete extra[key]
        }
    }
    for (const [property, key] of Object.entries(PAYLOAD_CONDITIONS) as Array<
        [keyof typeof PAYLOAD_CONDITIONS, string]
    >) {
        if (record[key] !== undefined) {
            model[property] = parsePayloadConditions(record[key], `${id}-${key}`)
            delete extra[key]
        }
    }
    if (Object.keys(extra).length > 0) {
        model.extra = extra
    }
    return model
}

function serializePayloadModel(
    model: PayloadModelEntry,
    mode: 'write' | 'compare' | 'fields' = 'write'
): Record<string, unknown> {
    const output: Record<string, unknown> = { ...(model.extra ?? {}), name: model.name.trim() }
    if (model.protocol) {
        output.protocol = model.protocol
    } else {
        delete output.protocol
    }
    if (model.fromProtocol?.trim()) {
        output['from-protocol'] = model.fromProtocol
    } else {
        delete output['from-protocol']
    }
    if (getPayloadModelHeaderError(model.headers)) {
        if (mode === 'write') {
            throw new Error('Invalid payload header match')
        }
        output.headers = model.headers
    } else if (model.headers?.length) {
        output.headers = Object.fromEntries(model.headers.map(({ name, value }) => [name, value]))
    } else {
        delete output.headers
    }
    for (const [property, key] of [
        ['exist', 'exist'],
        ['notExist', 'not-exist'],
    ] as const) {
        const paths = model[property]?.map(path => path.trim()).filter(Boolean) ?? []
        if (paths.length) {
            output[key] = paths
        } else {
            delete output[key]
        }
    }
    if (mode !== 'fields') {
        const serializeValue = mode === 'compare' ? comparablePayloadParamValue : serializePayloadParamValue
        for (const [property, key] of Object.entries(PAYLOAD_CONDITIONS) as Array<
            [keyof typeof PAYLOAD_CONDITIONS, string]
        >) {
            const entries = model[property]
            if (entries !== undefined) {
                const conditions = entries
                    .filter(entry => entry.path.trim())
                    .map(entry => ({ [entry.path]: serializeValue(entry) }))
                if (conditions.length) {
                    output[key] = conditions
                } else {
                    delete output[key]
                }
            }
        }
    }
    return output
}

function parsePayloadRules(rules: unknown): PayloadRule[] {
    if (!Array.isArray(rules)) {
        return []
    }

    return rules.map((rule, index) => {
        const record = asRecord(rule) ?? {}

        const modelsRaw = record.models
        const models = Array.isArray(modelsRaw)
            ? modelsRaw.map((model, modelIndex) => parsePayloadModel(model, `model-${index}-${modelIndex}`))
            : []

        const paramsRecord = asRecord(record.params)
        const params = paramsRecord
            ? Object.entries(paramsRecord).map(([path, value], pIndex) => {
                  const parsedValue = parsePayloadParamValue(value)
                  return {
                      id: `param-${index}-${pIndex}`,
                      path,
                      valueType: parsedValue.valueType,
                      value: parsedValue.value,
                  }
              })
            : []

        return { id: `payload-rule-${index}`, models, params }
    })
}

function parsePayloadFilterRules(rules: unknown): PayloadFilterRule[] {
    if (!Array.isArray(rules)) {
        return []
    }

    return rules.map((rule, index) => {
        const record = asRecord(rule) ?? {}

        const modelsRaw = record.models
        const models = Array.isArray(modelsRaw)
            ? modelsRaw.map((model, modelIndex) => parsePayloadModel(model, `filter-model-${index}-${modelIndex}`))
            : []

        const paramsRaw = record.params
        const params = Array.isArray(paramsRaw) ? paramsRaw.map(String) : []

        return { id: `payload-filter-rule-${index}`, models, params }
    })
}

type ApiKeysStorageMode = 'legacy' | 'auth-provider'
type ApiKeysEntryMode = 'string' | 'object'

function replaceApiKeyValue(entry: unknown, apiKey: string): unknown {
    const record = asRecord(entry)
    if (!record) {
        return apiKey
    }
    if ('api-key' in record) {
        return { ...record, 'api-key': apiKey }
    }
    if ('apiKey' in record) {
        return { ...record, apiKey }
    }
    if ('key' in record) {
        return { ...record, key: apiKey }
    }
    if ('Key' in record) {
        return { ...record, Key: apiKey }
    }
    return { ...record, 'api-key': apiKey }
}

function parseApiKeysInputText(value: string): string[] {
    return value
        .split('\n')
        .map(key => key.trim())
        .filter(Boolean)
}

function buildApiKeyEntries(
    apiKeys: string[],
    metadata: ApiKeysStorageMetadata
): Array<string | Record<string, unknown>> {
    const originals = metadata.originalEntries.map(entry => ({
        entry,
        key: extractApiKeyValue(entry),
        used: false,
    }))

    return apiKeys.map((apiKey, index) => {
        const exactMatch = originals.find(original => !original.used && original.key === apiKey)
        const positionalFallback = originals[index]
        const selected = exactMatch ?? (positionalFallback && !positionalFallback.used ? positionalFallback : undefined)
        if (selected) {
            selected.used = true
        }
        const originalEntry = selected?.entry
        if (metadata.entryMode === 'object' && !selected) {
            const replaced = replaceApiKeyValue(originalEntry, apiKey)
            return asRecord(replaced) ?? { 'api-key': apiKey }
        }
        const record = asRecord(originalEntry)
        return record ? { ...record, ...(replaceApiKeyValue(record, apiKey) as Record<string, unknown>) } : apiKey
    })
}

function syncApiKeyEntries(
    doc: YamlDocument,
    path: string[],
    entries: Array<string | Record<string, unknown>>,
    previous: unknown[]
): void {
    const existing = doc.getIn(path, true)
    if (isAlias(existing)) {
        throw new SharedConfigYamlValueError()
    }
    if (!entries.length) {
        if (docHas(doc, path)) {
            doc.deleteIn(path)
        }
        return
    }
    if (!isSeq(existing)) {
        doc.setIn(path, entries)
        return
    }
    const nodes = existing.items as Node[]
    const indexes = entries.map((entry, index) => (areMergeValuesEqual(entry, previous[index]) ? index : -1))
    const used = new Set(indexes.filter(index => index >= 0))
    entries.forEach((entry, index) => {
        if (indexes[index] === -1) {
            const match = previous.findIndex((item, i) => !used.has(i) && areMergeValuesEqual(entry, item))
            if (match >= 0) {
                indexes[index] = match
                used.add(match)
            }
        }
    })
    existing.items = entries.map((entry, index) => {
        const match = indexes[index]!
        if (match >= 0) {
            return nodes[match]!
        }
        const node = used.has(index) ? undefined : nodes[index]
        const old = asRecord(previous[index])
        if (isAlias(node)) {
            throw new SharedConfigYamlValueError()
        }
        if (isMap(node) && old && typeof entry !== 'string') {
            patchKnownYamlFields(doc, node, old, entry)
            return node
        }
        const replacement = doc.createNode(entry)
        if (node) {
            replacement.comment = node.comment
            replacement.commentBefore = node.commentBefore
            replacement.spaceBefore = node.spaceBefore
            if (isScalar(node) && isScalar(replacement) && typeof node.value === 'string') {
                replacement.type = node.type
            }
        }
        return replacement
    })
    // The YAML parser can attach the first item's leading comment to the sequence.
    if (nodes[0] && (indexes[0] !== -1 || used.has(0)) && indexes[0] !== 0 && existing.commentBefore) {
        const retained = existing.items.find(node => node === nodes[0]) as Node | undefined
        if (retained) {
            retained.commentBefore = [existing.commentBefore, retained.commentBefore].filter(Boolean).join('\n')
        }
        existing.commentBefore = undefined
    }
}

function resolveApiKeysStorage(parsed: Record<string, unknown>): { text: string; metadata: ApiKeysStorageMetadata } {
    const legacyEntries = Array.isArray(parsed['api-keys']) ? parsed['api-keys'] : []
    const auth = asRecord(parsed.auth)
    const providers = asRecord(auth?.providers)
    const configApiKeyProvider = asRecord(providers?.['config-api-key'])

    if (configApiKeyProvider) {
        const providerListKey = Array.isArray(configApiKeyProvider['api-key-entries']) ? 'api-key-entries' : 'api-keys'
        const rawEntries = configApiKeyProvider[providerListKey]
        const providerEntries = Array.isArray(rawEntries) ? rawEntries : []
        const originalEntries = [
            ...providerEntries,
            ...legacyEntries.filter(
                entry =>
                    !providerEntries.some(
                        providerEntry => extractApiKeyValue(providerEntry) === extractApiKeyValue(entry)
                    )
            ),
        ]

        return {
            text: parseApiKeysText(originalEntries),
            metadata: {
                source: 'auth-provider',
                providerListKey,
                entryMode:
                    providerListKey === 'api-key-entries' || providerEntries.some(entry => Boolean(asRecord(entry)))
                        ? 'object'
                        : 'string',
                originalEntries,
                providerEntries,
                legacyEntries,
                syncLegacy: legacyEntries.length > 0,
            },
        }
    }

    return {
        text: parseApiKeysText(legacyEntries),
        metadata: {
            source: 'legacy',
            entryMode: legacyEntries.some(entry => Boolean(asRecord(entry))) ? 'object' : 'string',
            originalEntries: legacyEntries,
            legacyEntries,
            syncLegacy: false,
        },
    }
}

function parseRawPayloadParamValue(raw: unknown): string {
    if (typeof raw === 'string') {
        return raw
    }
    if (raw === undefined) {
        return ''
    }
    try {
        return stringifyYaml(raw, { schema: 'json', collectionStyle: 'flow', aliasDuplicateObjects: false }).trimEnd()
    } catch {
        return String(raw ?? '')
    }
}

function parseRawPayloadRules(rules: unknown): PayloadRule[] {
    if (!Array.isArray(rules)) {
        return []
    }

    return rules.map((rule, index) => {
        const record = asRecord(rule) ?? {}

        const modelsRaw = record.models
        const models = Array.isArray(modelsRaw)
            ? modelsRaw.map((model, modelIndex) => parsePayloadModel(model, `raw-model-${index}-${modelIndex}`))
            : []

        const paramsRecord = asRecord(record.params)
        const params = paramsRecord
            ? Object.entries(paramsRecord).map(([path, value], pIndex) => ({
                  id: `raw-param-${index}-${pIndex}`,
                  path,
                  valueType: 'json' as const,
                  value: parseRawPayloadParamValue(value),
              }))
            : []

        return { id: `payload-raw-rule-${index}`, models, params }
    })
}

function serializePayloadRule(rule: EditablePayloadRule, section: string, mode: 'write' | 'compare') {
    const models = rule.models.filter(model => model.name.trim()).map(model => serializePayloadModel(model, mode))
    if (section === 'filter') {
        return { models, params: (rule as PayloadFilterRule).params.map(path => path.trim()).filter(Boolean) }
    }
    const serializeValue = mode === 'compare' ? comparablePayloadParamValue : serializePayloadParamValue
    const rawJson = section.endsWith('-raw')
    const params = Object.fromEntries(
        (rule as PayloadRule).params.flatMap(param => {
            const path = param.path.trim()
            return path ? [[path, serializeValue(param, rawJson)]] : []
        })
    )
    return { models, params }
}

export type ApiKeysStorageMetadata = {
    source: ApiKeysStorageMode
    providerListKey?: 'api-keys' | 'api-key-entries'
    entryMode: ApiKeysEntryMode
    originalEntries: unknown[]
    providerEntries?: unknown[]
    legacyEntries: unknown[]
    syncLegacy: boolean
}

export const DEFAULT_API_KEYS_STORAGE_METADATA: ApiKeysStorageMetadata = {
    source: 'legacy',
    entryMode: 'string',
    originalEntries: [],
    legacyEntries: [],
    syncLegacy: false,
}

function arrayWithoutIndex(values: string[], index: number): string[] {
    return values.filter((_, currentIndex) => currentIndex !== index)
}

export function updateApiKeysStorageMetadata(
    metadata: ApiKeysStorageMetadata,
    previousText: string,
    nextText: string
): ApiKeysStorageMetadata {
    const previousKeys = parseApiKeysInputText(previousText)
    const nextKeys = parseApiKeysInputText(nextText)
    if (metadata.originalEntries.length !== previousKeys.length) {
        return metadata
    }

    const entries = [...metadata.originalEntries]
    if (nextKeys.length === previousKeys.length) {
        const changed = previousKeys.flatMap((key, index) => (key === nextKeys[index] ? [] : [index]))
        if (changed.length !== 1) {
            return metadata
        }
        const index = changed[0]!
        entries[index] = replaceApiKeyValue(entries[index], nextKeys[index]!)
        return {
            ...metadata,
            originalEntries: entries,
            providerEntries: metadata.providerEntries?.map((entry, entryIndex, all) =>
                entryIndex === all.findIndex(item => extractApiKeyValue(item) === previousKeys[index])
                    ? replaceApiKeyValue(entry, nextKeys[index]!)
                    : entry
            ),
            legacyEntries: metadata.legacyEntries.map((entry, entryIndex, all) =>
                entryIndex === all.findIndex(item => extractApiKeyValue(item) === previousKeys[index])
                    ? replaceApiKeyValue(entry, nextKeys[index]!)
                    : entry
            ),
        }
    }

    if (nextKeys.length === previousKeys.length - 1) {
        const deletedIndex = previousKeys.findIndex((_, index) =>
            arrayWithoutIndex(previousKeys, index).every((key, nextIndex) => key === nextKeys[nextIndex])
        )
        if (deletedIndex < 0) {
            return metadata
        }
        entries.splice(deletedIndex, 1)
        return {
            ...metadata,
            originalEntries: entries,
            providerEntries: nextKeys.includes(previousKeys[deletedIndex]!)
                ? metadata.providerEntries
                : metadata.providerEntries?.filter(entry => extractApiKeyValue(entry) !== previousKeys[deletedIndex]),
            legacyEntries: nextKeys.includes(previousKeys[deletedIndex]!)
                ? metadata.legacyEntries
                : metadata.legacyEntries.filter(entry => extractApiKeyValue(entry) !== previousKeys[deletedIndex]),
        }
    }

    if (nextKeys.length === previousKeys.length + 1) {
        const insertedIndex = nextKeys.findIndex((_, index) =>
            arrayWithoutIndex(nextKeys, index).every((key, previousIndex) => key === previousKeys[previousIndex])
        )
        if (insertedIndex < 0) {
            return metadata
        }
        const apiKey = nextKeys[insertedIndex]!
        const entry = metadata.entryMode === 'object' ? { 'api-key': apiKey } : apiKey
        entries.splice(insertedIndex, 0, entry)
        return {
            ...metadata,
            originalEntries: entries,
            providerEntries: metadata.providerEntries ? [...metadata.providerEntries, entry] : undefined,
            legacyEntries: metadata.syncLegacy ? [...metadata.legacyEntries, apiKey] : metadata.legacyEntries,
        }
    }

    return metadata
}

export function decodeVisualConfigYaml(
    yamlContent: string,
    apiKeysSourceYaml: string = yamlContent
): {
    values: VisualConfigValues
    apiKeysStorage: ApiKeysStorageMetadata
} {
    const document = parseDocument(activeConfigYaml(yamlContent), { merge: true })
    if (document.errors.length > 0) {
        throw new Error(document.errors[0]?.message ?? 'Invalid YAML')
    }

    const apiKeysDocument =
        apiKeysSourceYaml === yamlContent
            ? document
            : parseDocument(activeConfigYaml(apiKeysSourceYaml), { merge: true })
    if (apiKeysDocument.errors.length > 0) {
        throw new Error(apiKeysDocument.errors[0]?.message ?? 'Invalid YAML')
    }

    const parsedRaw: unknown = document.toJS() || {}
    const parsed = asRecord(parsedRaw) ?? {}
    const apiKeysParsed = asRecord(apiKeysDocument.toJS() || {}) ?? {}
    const exactDocument = parseConfigDocument(activeConfigYaml(yamlContent))
    const exact = asRecord(exactDocument.toJS()) ?? {}
    const { text: apiKeysText, metadata: nextApiKeysStorage } = resolveApiKeysStorage(apiKeysParsed)
    const tls = asRecord(parsed.tls)
    const remoteManagement = asRecord(parsed['remote-management'])
    const pprof = asRecord(parsed.pprof)
    const usageRetention = asRecord(parsed['usage-retention'])
    const imageArtifactCache = asRecord(parsed['image-artifact-cache'])
    const quotaExceeded = asRecord(parsed['quota-exceeded'])
    const quotaRefresh = asRecord(parsed['quota-refresh'])
    const plugins = asRecord(parsed.plugins)
    const antigravity = asRecord(parsed.antigravity)
    const antigravityPool = asRecord(antigravity?.['connection-pool'])
    const codexRelay = asRecord(asRecord(parsed.codex)?.['live-media-relay'])
    const devin = asRecord(parsed.devin)
    const routing = asRecord(parsed.routing)
    const payload = asRecord(exact.payload)
    const streaming = asRecord(parsed.streaming)
    const yamlFields = readYamlConfigFields(exactDocument, exact)

    const newValues: VisualConfigValues = {
        host: typeof parsed.host === 'string' ? parsed.host : '',
        port: String(parsed.port ?? ''),

        tlsEnable: normalizeBoolean(tls?.enable) ?? false,
        tlsCert: typeof tls?.cert === 'string' ? tls.cert : '',
        tlsKey: typeof tls?.key === 'string' ? tls.key : '',
        tlsHttpRedirectPort: String(tls?.['http-redirect-port'] ?? ''),
        tlsRequireForAuth: normalizeBoolean(tls?.['require-for-auth']) ?? false,
        tlsTrustForwardedProto: normalizeBoolean(tls?.['trust-forwarded-proto']) ?? false,

        rmAllowRemote: normalizeBoolean(remoteManagement?.['allow-remote']) ?? false,
        rmTrustedProxies: parseStringList(remoteManagement?.['trusted-proxies']),
        rmSecretKey: typeof remoteManagement?.['secret-key'] === 'string' ? remoteManagement['secret-key'] : '',
        rmDisableControlPanel: normalizeBoolean(remoteManagement?.['disable-control-panel']) ?? false,
        rmAutoUpdatePanel: yamlFields['remote-management.auto-update-panel']?.value !== false,
        rmAutoUpdateCPA: normalizeBoolean(remoteManagement?.['auto-update-cpa']) ?? false,
        rmAutoCheckUpdate: normalizeBoolean(remoteManagement?.['auto-check-update']) ?? false,
        rmCheckInterval: String(remoteManagement?.['check-interval'] ?? ''),
        rmPanelRepo:
            typeof remoteManagement?.['panel-github-repository'] === 'string'
                ? remoteManagement['panel-github-repository']
                : '',
        rmCpaRepo:
            typeof remoteManagement?.['cpa-github-repository'] === 'string'
                ? remoteManagement['cpa-github-repository']
                : '',

        authDir: typeof parsed['auth-dir'] === 'string' ? parsed['auth-dir'] : '',
        usageDataDir: typeof parsed['usage-data-dir'] === 'string' ? parsed['usage-data-dir'] : '',
        usageStatisticsFile: typeof parsed['usage-statistics-file'] === 'string' ? parsed['usage-statistics-file'] : '',
        pluginsEnabled: normalizeBoolean(plugins?.enabled) ?? false,
        pluginsDir: typeof plugins?.dir === 'string' ? plugins.dir : 'plugins',
        pluginStoreSources: parseStringList(plugins?.['store-sources']),
        pluginStoreAuth: parsePluginStoreAuthRules(plugins?.['store-auth']),
        pluginConfigsText: yamlBlockToText(plugins?.configs ?? {}),
        apiKeysText,
        apiKeyAliasesText: yamlBlockToText(parsed['api-key-aliases'] ?? {}),
        apiKeyRules: parseApiKeyRules(exact['api-key-rules']),

        debug: normalizeBoolean(parsed.debug) ?? false,
        commercialMode: normalizeBoolean(parsed['commercial-mode']) ?? false,
        loggingToFile: normalizeBoolean(parsed['logging-to-file']) ?? false,
        requestLog: normalizeBoolean(parsed['request-log']) ?? false,
        pprofEnable: normalizeBoolean(pprof?.enable) ?? false,
        pprofAddr: typeof pprof?.addr === 'string' ? pprof.addr : '',
        logsMaxTotalSizeMb: String(parsed['logs-max-total-size-mb'] ?? ''),
        imageArtifactCacheRetentionDays: String(imageArtifactCache?.['retention-days'] ?? ''),
        imageArtifactCacheMaxTotalSizeMb: String(imageArtifactCache?.['max-total-size-mb'] ?? ''),
        errorLogsMaxFiles: String(parsed['error-logs-max-files'] ?? ''),
        redisUsageQueueRetentionSeconds: String(parsed['redis-usage-queue-retention-seconds'] ?? ''),
        usageStatisticsEnabled: normalizeBoolean(parsed['usage-statistics-enabled']) ?? false,
        usageRetentionDays: String(usageRetention?.days ?? ''),
        usageRetentionMaxDbSizeMb: String(usageRetention?.['max-db-size-mb'] ?? ''),
        usageRetentionWarningThresholdPct: String(usageRetention?.['warning-threshold-pct'] ?? ''),
        autoRefreshInterval: String(parsed['auto-refresh-interval'] ?? ''),
        modelRefreshInterval: String(parsed['model-refresh-interval'] ?? ''),

        proxyUrl: typeof parsed['proxy-url'] === 'string' ? parsed['proxy-url'] : '',
        forceModelPrefix: normalizeBoolean(parsed['force-model-prefix']) ?? false,
        enableGeminiCliEndpoint: normalizeBoolean(parsed['enable-gemini-cli-endpoint']) ?? false,
        passthroughHeaders: normalizeBoolean(parsed['passthrough-headers']) ?? false,
        disableImageGeneration: (yamlFields['disable-image-generation']?.value ??
            '') as VisualConfigValues['disableImageGeneration'],
        gptImage2BaseModel:
            typeof parsed['gpt-image-2-base-model'] === 'string' ? parsed['gpt-image-2-base-model'] : '',
        videoResultAuthCacheTTL:
            typeof parsed['video-result-auth-cache-ttl'] === 'string' ? parsed['video-result-auth-cache-ttl'] : '',
        antigravityConnectionPoolEnabled: normalizeBoolean(antigravityPool?.enabled) ?? false,
        antigravityConnectionPoolIdleTimeout: String(antigravityPool?.['idle-conn-timeout'] ?? ''),
        antigravityConnectionPoolMaxIdleConnsPerHost: String(antigravityPool?.['max-idle-conns-per-host'] ?? ''),
        codexLiveMediaRelayEnabled: normalizeBoolean(codexRelay?.enabled) ?? false,
        codexLiveMediaRelayMaxSessions: String(codexRelay?.['max-sessions'] ?? ''),
        codexLiveMediaRelayDisablePrivateRemoteIPs:
            yamlFields['codex.live-media-relay.disable-private-remote-ips']?.value === true,
        codexLiveMediaRelayPublicIP: typeof codexRelay?.['public-ip'] === 'string' ? codexRelay['public-ip'] : '',
        codexLiveMediaRelayUDPPortMin: String(codexRelay?.['udp-port-min'] ?? ''),
        codexLiveMediaRelayUDPPortMax: String(codexRelay?.['udp-port-max'] ?? ''),
        codexLiveMediaRelayICEServers: parseLiveICEServers(codexRelay?.['ice-servers']),
        authAutoRefreshWorkers: String(parsed['auth-auto-refresh-workers'] ?? ''),
        requestRetry: String(parsed['request-retry'] ?? ''),
        maxRetryCredentials: String(parsed['max-retry-credentials'] ?? ''),
        maxRetryInterval: String(parsed['max-retry-interval'] ?? ''),
        wsAuth: normalizeBoolean(parsed['ws-auth']) ?? true,
        antigravitySensitiveWords: parseStringList(antigravity?.['sensitive-words']),
        devinSensitiveWords: parseStringList(devin?.['sensitive-words']),
        allowQueryAuth: normalizeBoolean(parsed['allow-query-auth']) ?? false,
        corsAllowedOrigins: Array.isArray(parsed['cors-allowed-origins'])
            ? (parsed['cors-allowed-origins'] as string[]).join(', ')
            : '',
        providerConfigText: buildProviderConfigText(parsed),
        oauthExcludedModelsText: oauthRulesBlockText(
            exactDocument,
            'oauth-excluded-models',
            exact['oauth-excluded-models']
        ),
        oauthModelAliasText: oauthRulesBlockText(exactDocument, 'oauth-model-alias', exact['oauth-model-alias']),
        clientCodexEnableApplyPatch:
            normalizeBoolean(asRecord(asRecord(parsed.client)?.codex)?.['enable-apply-patch']) ?? false,
        oauthSettingsText: oauthRulesBlockText(exactDocument, 'oauth-settings', exact['oauth-settings']),
        oauthRequestScopedErrorsText: oauthRulesBlockText(
            exactDocument,
            OAUTH_ERROR_RULES_KEY,
            exact[OAUTH_ERROR_RULES_KEY]
        ),
        codexIdentityConfuse: normalizeBoolean(asRecord(parsed.codex)?.['identity-confuse']) ?? false,
        codexOptimizeMultiAgentV2: normalizeBoolean(asRecord(parsed.codex)?.['optimize-multi-agent-v2']) ?? false,
        codexDisableCloaking: normalizeBoolean(asRecord(parsed.codex)?.['disable-codex-cloaking']) ?? false,
        codexOrphanDelegationCompatibility:
            normalizeBoolean(asRecord(parsed.codex)?.['orphan-delegation-compatibility']) ?? false,
        claudeDisableCloakMode: normalizeBoolean(parsed['disable-claude-cloak-mode']) ?? false,
        claudeCodeDisableCloakingModelList:
            normalizeBoolean(asRecord(parsed['claude-code'])?.['disable-cloaking-model-list']) ?? false,
        claudeModelLevelCooling: normalizeBoolean(asRecord(parsed.claude)?.['model-level-cooling']) ?? false,
        xaiInjectXSearch: normalizeBoolean(asRecord(parsed.xai)?.['inject-x-search']) ?? false,
        yamlFields,
        yamlFieldEdits: {},

        quotaSwitchProject: normalizeBoolean(quotaExceeded?.['switch-project']) ?? false,
        quotaSwitchPreviewModel: normalizeBoolean(quotaExceeded?.['switch-preview-model']) ?? false,
        quotaAntigravityCredits: normalizeBoolean(quotaExceeded?.['antigravity-credits']) ?? false,
        disableCooling: normalizeBoolean(parsed['disable-cooling']) ?? false,
        saveCooldownStatus: normalizeBoolean(parsed['save-cooldown-status']) ?? false,
        transientErrorCooldownSeconds: String(parsed['transient-error-cooldown-seconds'] ?? ''),
        quotaRefreshEnabled: normalizeBoolean(quotaRefresh?.enabled) ?? false,
        quotaRefreshInterval: String(quotaRefresh?.interval ?? ''),
        quotaRefreshMaxInterval: String(quotaRefresh?.['max-interval'] ?? ''),

        routingStrategy: parseRoutingStrategy(routing?.strategy),
        routingSessionAffinity:
            normalizeBoolean(
                routing?.['session-affinity'] === undefined
                    ? routing?.['claude-code-session-affinity']
                    : routing['session-affinity']
            ) ?? false,
        routingSessionAffinitySubagents: normalizeBoolean(routing?.['session-affinity-subagents']) ?? true,
        routingSessionAffinityRebindOnModels: readStringListInDoc(exactDocument, [
            'routing',
            'session-affinity-rebind-on-models',
        ]),
        routingSessionAffinityTTL:
            typeof routing?.['session-affinity-ttl'] === 'string' ? routing['session-affinity-ttl'] : '',

        payloadDefaultRules: parsePayloadRules(payload?.default),
        payloadDefaultRawRules: parseRawPayloadRules(payload?.['default-raw']),
        payloadOverrideRules: parsePayloadRules(payload?.override),
        payloadOverrideRawRules: parseRawPayloadRules(payload?.['override-raw']),
        payloadReplaceRules: readPayloadReplaceRules(exactDocument, payload?.replace),
        payloadFilterRules: parsePayloadFilterRules(payload?.filter),

        streaming: {
            keepaliveSeconds: String(streaming?.['keepalive-seconds'] ?? ''),
            bootstrapRetries: String(streaming?.['bootstrap-retries'] ?? ''),
            nonstreamKeepaliveInterval: String(parsed['nonstream-keepalive-interval'] ?? ''),
        },
    }
    for (const [field, section] of Object.entries(PAYLOAD_WITH_REPLACEMENTS)) {
        const rules = newValues[field as keyof typeof PAYLOAD_WITH_REPLACEMENTS]
        rules.forEach((rule, index) => {
            const node = exactDocument.getIn(['payload', section, index], true)
            rule.sourceYaml = yamlNodeSnapshot(exactDocument, node)
            if ('unsupported' in rule && rule.unsupported) {
                return
            }
            rule.models.forEach((model, modelIndex) => {
                const original = exactDocument.getIn(['payload', section, index, 'models', modelIndex], true)
                model.sourceYaml = yamlNodeSnapshot(exactDocument, original)
                const modelNode = isAlias(original) ? original.resolve(exactDocument) : original
                if (isMap(modelNode)) {
                    const conditions = parsePayloadModel(
                        modelNode.toJS(exactDocument),
                        model.id,
                        modelNode,
                        exactDocument
                    )
                    model.fromProtocol = conditions.fromProtocol
                    model.headers = conditions.headers
                    model.exist = conditions.exist
                    model.notExist = conditions.notExist
                }
                for (const [property, key] of Object.entries(PAYLOAD_CONDITIONS) as Array<
                    [keyof typeof PAYLOAD_CONDITIONS, string]
                >) {
                    const sequence = isMap(modelNode) ? modelNode.get(key, true) : undefined
                    if (isSeq(sequence)) {
                        const nodes = payloadConditionNodes(exactDocument, sequence)
                        if (nodes) {
                            model[property]?.forEach((entry, entryIndex) => {
                                entry.sourceYaml = yamlNodeSnapshot(exactDocument, nodes[entryIndex])
                            })
                        }
                    }
                }
            })
        })
    }
    for (const [field, contract] of Object.entries(VISUAL_INTEGER_FIELDS)) {
        const node = exactDocument.getIn(contract.path, true)
        if (isScalar(node) && typeof node.value === 'bigint') {
            if (field.startsWith('streaming.')) {
                newValues.streaming[field.slice('streaming.'.length) as keyof VisualConfigValues['streaming']] = String(
                    node.value
                )
            } else {
                Object.assign(newValues, { [field]: String(node.value) })
            }
        }
    }
    return { values: newValues, apiKeysStorage: nextApiKeysStorage }
}

export const VISUAL_INTEGER_FIELDS: Record<string, { path: string[]; minimum: number; maximum: number }> = {
    port: { path: ['port'], minimum: 1, maximum: 65535 },
    tlsHttpRedirectPort: { path: ['tls', 'http-redirect-port'], minimum: 0, maximum: 65535 },
    // Both update schedulers convert the interval from minutes to a Go time.Duration.
    rmCheckInterval: { path: ['remote-management', 'check-interval'], minimum: 0, maximum: 153722867 },
    logsMaxTotalSizeMb: { path: ['logs-max-total-size-mb'], minimum: Number.MIN_SAFE_INTEGER, maximum: 8796093022207 },
    imageArtifactCacheRetentionDays: { path: ['image-artifact-cache', 'retention-days'], minimum: 0, maximum: 106751 },
    imageArtifactCacheMaxTotalSizeMb: {
        path: ['image-artifact-cache', 'max-total-size-mb'],
        minimum: 0,
        maximum: 8796093022207,
    },
    errorLogsMaxFiles: { path: ['error-logs-max-files'], minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    redisUsageQueueRetentionSeconds: {
        path: ['redis-usage-queue-retention-seconds'],
        minimum: REDIS_USAGE_QUEUE_RETENTION_SECONDS.minimum,
        maximum: REDIS_USAGE_QUEUE_RETENTION_SECONDS.maximum,
    },
    usageRetentionDays: { path: ['usage-retention', 'days'], minimum: -1, maximum: Number.MAX_SAFE_INTEGER },
    usageRetentionMaxDbSizeMb: { path: ['usage-retention', 'max-db-size-mb'], minimum: 0, maximum: 8796093022207 },
    usageRetentionWarningThresholdPct: { path: ['usage-retention', 'warning-threshold-pct'], minimum: 0, maximum: 100 },
    autoRefreshInterval: { path: ['auto-refresh-interval'], minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    modelRefreshInterval: { path: ['model-refresh-interval'], minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    requestRetry: { path: ['request-retry'], minimum: 0, maximum: 2147483647 },
    maxRetryCredentials: { path: ['max-retry-credentials'], minimum: Number.MIN_SAFE_INTEGER, maximum: 2147483647 },
    maxRetryInterval: { path: ['max-retry-interval'], minimum: -9223372036, maximum: 9223372036 },
    transientErrorCooldownSeconds: {
        path: ['transient-error-cooldown-seconds'],
        minimum: Number.MIN_SAFE_INTEGER,
        maximum: 9223372036,
    },
    authAutoRefreshWorkers: {
        path: ['auth-auto-refresh-workers'],
        minimum: Number.MIN_SAFE_INTEGER,
        maximum: Number.MAX_SAFE_INTEGER,
    },
    antigravityConnectionPoolMaxIdleConnsPerHost: {
        path: ['antigravity', 'connection-pool', 'max-idle-conns-per-host'],
        minimum: Number.MIN_SAFE_INTEGER,
        maximum: Number.MAX_SAFE_INTEGER,
    },
    codexLiveMediaRelayMaxSessions: {
        path: ['codex', 'live-media-relay', 'max-sessions'],
        minimum: Number.MIN_SAFE_INTEGER,
        maximum: Number.MAX_SAFE_INTEGER,
    },
    codexLiveMediaRelayUDPPortMin: { path: ['codex', 'live-media-relay', 'udp-port-min'], minimum: 0, maximum: 65535 },
    codexLiveMediaRelayUDPPortMax: { path: ['codex', 'live-media-relay', 'udp-port-max'], minimum: 0, maximum: 65535 },
    quotaRefreshInterval: { path: ['quota-refresh', 'interval'], minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    quotaRefreshMaxInterval: { path: ['quota-refresh', 'max-interval'], minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    'streaming.keepaliveSeconds': {
        path: ['streaming', 'keepalive-seconds'],
        minimum: Number.MIN_SAFE_INTEGER,
        maximum: 9223372036,
    },
    'streaming.bootstrapRetries': {
        path: ['streaming', 'bootstrap-retries'],
        minimum: Number.MIN_SAFE_INTEGER,
        maximum: Number.MAX_SAFE_INTEGER,
    },
    'streaming.nonstreamKeepaliveInterval': {
        path: ['nonstream-keepalive-interval'],
        minimum: Number.MIN_SAFE_INTEGER,
        maximum: 9223372036,
    },
}

export function integerFieldValue(values: VisualConfigValues, field: string): string {
    if (field.startsWith('streaming.')) {
        return values.streaming[field.slice('streaming.'.length) as keyof VisualConfigValues['streaming']]
    }
    return values[field as keyof VisualConfigValues] as string
}

const PAYLOAD_FIELDS = {
    payloadDefaultRules: 'default',
    payloadDefaultRawRules: 'default-raw',
    payloadOverrideRules: 'override',
    payloadOverrideRawRules: 'override-raw',
    payloadFilterRules: 'filter',
} as const

const PAYLOAD_WITH_REPLACEMENTS = { ...PAYLOAD_FIELDS, payloadReplaceRules: 'replace' } as const

const REPLACE_SECTION = 'replace'
const REPLACE_PATH = ['payload', REPLACE_SECTION]

function readReplacement(doc: YamlDocument, node: unknown, id: string): PayloadReplacement | undefined {
    if (!isMap(node)) {
        return undefined
    }
    const entries: [string, string][] = []
    for (const { key, value } of node.items) {
        if (!isScalar(key) || typeof key.value !== 'string' || !isScalar(value) || typeof value.value !== 'string') {
            return undefined
        }
        entries.push([key.value, value.value])
    }
    const raw = new Map(entries)
    const regex = entries.length === 2 && raw.has('pattern') && raw.has('replacement')
    if (entries.length !== 1 && !regex) {
        return undefined
    }
    const [source, replacement] = regex ? [raw.get('pattern')!, raw.get('replacement')!] : entries[0]!
    return { id, sourceYaml: yamlNodeSnapshot(doc, node), regex, source, replacement }
}

function readReplaceTarget(node: unknown): PayloadReplaceTarget | undefined {
    const target = asRecord(node)
    if (!target) {
        return undefined
    }
    if (Object.prototype.hasOwnProperty.call(target, 'paths')) {
        return Object.keys(target).length === 1 &&
            Array.isArray(target.paths) &&
            target.paths.every((path: unknown) => typeof path === 'string')
            ? { kind: 'paths', paths: target.paths as string[] }
            : undefined
    }
    const role = PAYLOAD_REPLACE_ROLES.find(role => role === target.role)
    const { all, positions } = target
    if (!role || Object.keys(target).some(key => !['role', 'all', 'positions'].includes(key))) {
        return undefined
    }
    if (all !== undefined && typeof all !== 'boolean') {
        return undefined
    }
    if (positions !== undefined) {
        const maxPosition = BigInt(Number.MAX_SAFE_INTEGER)
        const validPosition = (item: unknown) => typeof item === 'bigint' && item >= 1n && item <= maxPosition
        if (!Array.isArray(positions) || !positions.every(validPosition)) {
            return undefined
        }
    }
    const positionText = positions?.join(', ') ?? ''
    return all && positionText ? undefined : { kind: 'role', role, all: all === true, positions: positionText }
}

function readPayloadReplaceRules(doc: YamlDocument, raw: unknown): PayloadReplaceRule[] {
    const payload = doc.get('payload', true)
    const sequence = isAlias(payload) ? payload : doc.getIn(REPLACE_PATH, true)
    if (sequence === undefined) {
        return []
    }
    const items = isSeq(sequence) ? sequence.items : [sequence]
    return items.map((node, index) => {
        const id = `replace-${index}`
        const targetNode = isMap(node) ? node.get('target', true) : undefined
        const target = isMap(targetNode) ? readReplaceTarget(targetNode.toJS(doc)) : undefined
        const list = isMap(node) ? node.get('replacements', true) : undefined
        const replacements = isSeq(list)
            ? list.items.flatMap((item, i) => readReplacement(doc, item, `${id}-${i}`) ?? [])
            : []
        const models = isMap(node) ? node.get('models', true) : undefined
        let modelValues: PayloadModelEntry[] = []
        let unsupportedModels = models !== undefined && !isSeq(models)
        if (isSeq(models)) {
            try {
                const value = Array.isArray(raw) ? asRecord(raw[index]) : undefined
                const modelList = Array.isArray(value?.models) ? value.models : []
                modelValues = models.items.map((item, modelIndex) =>
                    parsePayloadModel(modelList[modelIndex], `${id}-model-${modelIndex}`, item as Node, doc)
                )
            } catch {
                unsupportedModels = true
            }
        }
        const hasValidReplacements = isSeq(list) && list.items.length === replacements.length
        const hasKnownKeys =
            isMap(node) &&
            node.items.every(
                ({ key }) => isScalar(key) && ['models', 'target', 'replacements'].includes(String(key.value))
            )
        const isRuleSequence = isSeq(sequence)
        const validRule = hasKnownKeys && target && hasValidReplacements && !unsupportedModels
        let unsupported: PayloadReplaceRule['unsupported']
        if (!isRuleSequence) {
            unsupported = 'section'
        } else if (!validRule) {
            unsupported = 'rule'
        }
        return {
            id,
            sourceYaml: yamlNodeSnapshot(doc, node),
            ...(unsupported && { unsupported }),
            target: target ?? { kind: 'role', role: 'user', all: true, positions: '' },
            models: modelValues,
            replacements,
        }
    })
}

const replacePositions = (positions: string) => positions.split(',').map(value => value.trim())

export function payloadReplaceRuleError(rule: PayloadReplaceRule): string | undefined {
    if (rule.unsupported) {
        return 'unsupported'
    }
    const target = rule.target
    if (
        target.kind === 'paths'
            ? !target.paths.length || target.paths.some(path => !path.trim())
            : !target.all &&
              replacePositions(target.positions).some(
                  value => !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))
              )
    ) {
        return 'invalid_target'
    }
    if (
        !rule.models.length ||
        rule.models.some(model => !model.name.trim() || getPayloadModelHeaderError(model.headers))
    ) {
        return 'invalid_models'
    }
    if (!rule.replacements.length || rule.replacements.some(item => !item.regex && item.source === '')) {
        return 'invalid_replacements'
    }
    return undefined
}

export function hasInvalidPayloadReplacementChanges(
    next: PayloadReplaceRule[],
    baseline: PayloadReplaceRule[] = []
): boolean {
    return next.some(rule => {
        const prior = baseline.find(entry => entry.id === rule.id)
        return (
            !areMergeValuesEqual(rule, prior) &&
            (payloadReplaceRuleError(rule) || hasInvalidPayloadModelConditions(rule.models, prior?.models ?? []))
        )
    })
}

const serializeReplacement = (item: PayloadReplacement): Record<string, string> =>
    item.regex ? { pattern: item.source, replacement: item.replacement } : { [item.source]: item.replacement }

function serializeReplaceTarget(target: PayloadReplaceTarget): Record<string, unknown> {
    if (target.kind === 'paths') {
        return { paths: target.paths }
    }
    return target.all
        ? { role: target.role, all: true }
        : { role: target.role, positions: replacePositions(target.positions).map(Number) }
}

function syncPayloadReplaceRules(
    doc: YamlDocument,
    current: PayloadReplaceRule[],
    baseline: PayloadReplaceRule[],
    desired: PayloadReplaceRule[]
): void {
    if (isAlias(doc.get('payload', true))) {
        throw new SharedConfigYamlValueError()
    }
    ensureMapInDoc(doc, ['payload'])
    const existing = doc.getIn(REPLACE_PATH, true)
    if (existing !== undefined && !isSeq(existing)) {
        payloadConflict(REPLACE_SECTION)
    }
    const sequence = existing ?? doc.createNode([])
    if (hasInvalidPayloadReplacementChanges(desired, baseline)) {
        throw new Error('Invalid payload.replace rule')
    }
    const identity = (rule: PayloadReplaceRule) =>
        rule.unsupported
            ? rule.sourceYaml
            : [
                  rule.models.map(payloadModelIdentity),
                  serializeReplaceTarget(rule.target),
                  rule.replacements.map(serializeReplacement),
              ]
    syncPayloadSequence(
        sequence,
        current,
        baseline,
        desired,
        identity,
        (node, prior, rule) => {
            if (!prior || !node || prior.unsupported) {
                return doc.createNode({
                    models: rule.models.map(model => serializePayloadModel(model)),
                    target: serializeReplaceTarget(rule.target),
                    replacements: rule.replacements.map(serializeReplacement),
                })
            }
            if (!isMap(node)) {
                payloadConflict(REPLACE_SECTION)
            }
            syncPayloadModels(doc, node, prior.models, rule.models, REPLACE_SECTION)
            if (!areMergeValuesEqual(prior.target, rule.target)) {
                const before = node.get('target', true)
                if (!isMap(before)) {
                    payloadConflict(REPLACE_SECTION)
                }
                if (hasYamlMergeKey(before)) {
                    throw new SharedConfigYamlValueError()
                }
                patchKnownYamlFields(doc, before, before.toJS(doc), serializeReplaceTarget(rule.target))
            }
            if (!areMergeValuesEqual(prior.replacements, rule.replacements)) {
                const list = node.get('replacements', true)
                if (!isSeq(list)) {
                    payloadConflict(REPLACE_SECTION)
                }
                const current = list.items.map((entry, i) => readReplacement(doc, entry, `current-${i}`)!)
                syncPayloadSequence(
                    list,
                    current,
                    prior.replacements,
                    rule.replacements,
                    serializeReplacement,
                    (itemNode, before, item) => {
                        if (!isMap(itemNode) || !before) {
                            return doc.createNode(serializeReplacement(item))
                        }
                        const pair = itemNode.items[0]
                        if (!before.regex && !item.regex && isScalar(pair?.key) && isScalar(pair.value)) {
                            pair.key.value = item.source
                            pair.value.value = item.replacement
                        } else {
                            patchKnownYamlFields(
                                doc,
                                itemNode,
                                serializeReplacement(before),
                                serializeReplacement(item)
                            )
                        }
                        return itemNode
                    },
                    REPLACE_SECTION
                )
            }
            return node
        },
        REPLACE_SECTION
    )
    if (sequence.items.length || existing !== undefined) {
        doc.setIn(REPLACE_PATH, sequence)
    }
}

type EditablePayloadRule = PayloadRule | PayloadFilterRule

function payloadConditionNodes(doc: YamlDocument, sequence: YAMLSeq): YAMLMap[] | undefined {
    const maps = sequence.items.map(item => (isAlias(item) ? item.resolve(doc) : item))
    if (maps.some(map => isMap(map) && hasYamlMergeKey(map))) {
        return undefined
    }
    return maps.flatMap((original, index) => {
        if (!isMap(original)) {
            throw new Error('Invalid payload condition map')
        }
        return Object.keys(original.toJS(doc)).map(key => {
            const node = original.clone() as YAMLMap
            const pairIndex = node.items.findIndex(pair => isScalar(pair.key) && String(pair.key.value) === key)
            if (pairIndex < 0) {
                throw new Error('Invalid payload condition path')
            }
            const first = pairIndex === 0
            node.commentBefore = first
                ? [index === 0 ? sequence.commentBefore : undefined, node.commentBefore].filter(Boolean).join('\n') ||
                  undefined
                : undefined
            node.comment = pairIndex === node.items.length - 1 ? node.comment : undefined
            node.spaceBefore = first ? node.spaceBefore : undefined
            node.anchor = undefined
            node.items = [node.items[pairIndex]!]
            return node
        })
    })
}

// Go 按 YAML 标量原文读取字符串条件，保留十六进制大小写等匹配内容
function preservePayloadConditionScalarText(doc: YamlDocument, source: string): string {
    if (!doc.has('payload')) {
        return source
    }
    const serialized = parseConfigDocument(source)
    const resolve = (node: unknown, owner: YamlDocument) => (isAlias(node) ? node.resolve(owner) : node)
    const replacements = new Map<number, { end: number; text: string }>()
    const preserve = (original: unknown, rendered: unknown) => {
        const current = resolve(original, doc)
        const next = resolve(rendered, serialized)
        if (
            !isScalar(current) ||
            !isScalar(next) ||
            typeof current.value === 'string' ||
            !current.source ||
            !next.range ||
            current.source === next.source
        ) {
            return
        }
        const reference = parseConfigDocument(current.source).contents
        if (isScalar(reference) && Object.is(reference.value, current.value)) {
            replacements.set(next.range[0], { end: next.range[1], text: current.source })
        }
    }
    for (const section of Object.values(PAYLOAD_WITH_REPLACEMENTS)) {
        const rules = resolve(doc.getIn(['payload', section], true), doc)
        const nextRules = resolve(serialized.getIn(['payload', section], true), serialized)
        if (!isSeq(rules) || !isSeq(nextRules)) {
            continue
        }
        rules.items.forEach((entry, ruleIndex) => {
            const rule = resolve(entry, doc)
            const nextRule = resolve(nextRules.items[ruleIndex], serialized)
            if (!isMap(rule) || !isMap(nextRule)) {
                return
            }
            const models = resolve(rule.get('models', true), doc)
            const nextModels = resolve(nextRule.get('models', true), serialized)
            if (!isSeq(models) || !isSeq(nextModels)) {
                return
            }
            models.items.forEach((entry, modelIndex) => {
                const model = resolve(entry, doc)
                const nextModel = resolve(nextModels.items[modelIndex], serialized)
                if (!isMap(model) || !isMap(nextModel)) {
                    return
                }
                preserve(model.get('from-protocol', true), nextModel.get('from-protocol', true))
                const headers = resolve(model.get('headers', true), doc)
                const nextHeaders = resolve(nextModel.get('headers', true), serialized)
                if (isMap(headers) && isMap(nextHeaders)) {
                    headers.items.forEach((pair, index) => {
                        preserve(pair.key, nextHeaders.items[index]?.key)
                        preserve(pair.value, nextHeaders.items[index]?.value)
                    })
                }
                for (const key of ['exist', 'not-exist']) {
                    const paths = resolve(model.get(key, true), doc)
                    const nextPaths = resolve(nextModel.get(key, true), serialized)
                    if (isSeq(paths) && isSeq(nextPaths)) {
                        paths.items.forEach((node, index) => preserve(node, nextPaths.items[index]))
                    }
                }
            })
        })
    }
    let output = source
    for (const [start, { end, text }] of [...replacements].sort(([left], [right]) => right - left)) {
        output = output.slice(0, start) + text + output.slice(end)
    }
    return output
}

function payloadModelIdentity(model: PayloadModelEntry): unknown {
    const conditions = (entries: PayloadParamEntry[] | undefined) =>
        (entries ?? []).map(({ path, valueType, value }) => ({
            path,
            valueType,
            value,
        }))
    return {
        name: model.name,
        protocol: model.protocol ?? '',
        extra: model.extra ?? {},
        fromProtocol: model.fromProtocol ?? '',
        headers: (model.headers ?? []).map(({ name, value }) => ({ name, value })),
        exist: model.exist ?? [],
        notExist: model.notExist ?? [],
        match: conditions(model.match),
        notMatch: conditions(model.notMatch),
    }
}

function payloadRuleIdentity(rule: EditablePayloadRule): unknown {
    return rule.models.map(payloadModelIdentity)
}

function payloadConflict(section: string): never {
    throw new Error(`Payload conflict: ${section}; reload and reconcile the changed rules`)
}

function syncPayloadSequence<T extends { id: string; sourceYaml?: string }>(
    sequence: YAMLSeq,
    current: T[],
    baseline: T[],
    desired: T[],
    identity: (entry: T) => unknown,
    update: (node: Node | undefined, prior: T | undefined, entry: T) => Node,
    section: string,
    distinguish?: (entry: T, prior: T) => boolean
): void {
    const nodes = sequence.items as Node[]
    const priorById = new Map(baseline.map(entry => [entry.id, entry]))
    const desiredById = new Map(desired.map(entry => [entry.id, entry]))
    if (desiredById.size !== desired.length || nodes.length !== current.length) {
        payloadConflict(section)
    }
    const sameSource = (entry: T, prior: T) =>
        prior.sourceYaml === undefined
            ? areMergeValuesEqual(identity(entry), identity(prior)) && (!distinguish || distinguish(entry, prior))
            : entry.sourceYaml === prior.sourceYaml
    const originalEntries = current.flatMap((entry, index) =>
        baseline.some(prior => sameSource(entry, prior)) ? [{ entry, index }] : []
    )
    const unchanged =
        originalEntries.length === baseline.length &&
        baseline.every((prior, index) => sameSource(originalEntries[index]!.entry, prior))
    const matched = new Map<string, Node>()
    const owner = new Map<Node, string>()
    for (const [priorIndex, prior] of baseline.entries()) {
        let candidates = current.flatMap((entry, index) =>
            areMergeValuesEqual(identity(entry), identity(prior)) ? [index] : []
        )
        if (candidates.length > 1 && unchanged) {
            candidates = candidates.filter(index => index === originalEntries[priorIndex]!.index)
        }
        if (candidates.length > 1 && prior.sourceYaml !== undefined) {
            const exact = candidates.filter(index => current[index]!.sourceYaml === prior.sourceYaml)
            if (exact.length) {
                candidates = exact
            }
        }
        if (candidates.length > 1 && distinguish) {
            candidates = candidates.filter(index => distinguish(current[index]!, prior))
        }
        if (candidates.length === 0) {
            const next = desiredById.get(prior.id)
            if (!next || areMergeValuesEqual(next, prior)) {
                continue
            }
        }
        if (candidates.length !== 1) {
            payloadConflict(section)
        }
        const node = nodes[candidates[0]!]!
        if (!node || owner.has(node)) {
            payloadConflict(section)
        }
        matched.set(prior.id, node)
        owner.set(node, prior.id)
    }
    const updated = new Map<string, Node>()
    for (const entry of desired) {
        const prior = priorById.get(entry.id)
        const node = matched.get(entry.id)
        if (prior && !node) {
            continue
        }
        updated.set(entry.id, node && areMergeValuesEqual(prior, entry) ? node : update(node, prior, entry))
    }
    const retained = baseline.filter(entry => desiredById.has(entry.id) && matched.has(entry.id)).map(entry => entry.id)
    const desiredOrder = desired.filter(entry => matched.has(entry.id)).map(entry => entry.id)
    const currentOrder = nodes.flatMap(node => {
        const id = owner.get(node)
        return id !== undefined && desiredById.has(id) ? [id] : []
    })
    const reordered = !areStringArraysEqual(retained, desiredOrder)
    if (
        reordered &&
        !areStringArraysEqual(currentOrder, retained) &&
        !areStringArraysEqual(currentOrder, desiredOrder)
    ) {
        payloadConflict(section)
    }
    let position = 0
    const result = nodes.flatMap(node => {
        const id = owner.get(node)
        if (id === undefined) {
            return [node]
        }
        if (!updated.has(id)) {
            return []
        }
        if (!reordered) {
            return [updated.get(id)!]
        }
        const nextId = desiredOrder[position]!
        position += 1
        return [updated.get(nextId)!]
    })
    for (let i = 0; i < desired.length; i++) {
        const entry = desired[i]!
        if (priorById.has(entry.id)) {
            continue
        }
        const next = desired.slice(i + 1).find(candidate => result.includes(updated.get(candidate.id)!))
        const index = next ? result.indexOf(updated.get(next.id)!) : result.length
        result.splice(index, 0, updated.get(entry.id)!)
    }
    if (nodes[0] && sequence.commentBefore) {
        nodes[0].commentBefore = [sequence.commentBefore, nodes[0].commentBefore].filter(Boolean).join('\n')
        sequence.commentBefore = undefined
    }
    sequence.items = result
}

function syncPayloadConditions(
    doc: YamlDocument,
    model: YAMLMap,
    key: string,
    baseline: PayloadParamEntry[],
    desired: PayloadParamEntry[],
    section: string
): void {
    if (arePayloadParamEntriesEqual(baseline, desired)) {
        return
    }
    const previous = model.get(key, true)
    if (isAlias(previous)) {
        throw new SharedConfigYamlValueError()
    }
    const sequence = isSeq(previous) ? previous : doc.createNode([])
    if (!isSeq(previous) && baseline.length) {
        payloadConflict(section)
    }
    const nodes = payloadConditionNodes(doc, sequence)
    if (!nodes) {
        throw new SharedConfigYamlValueError()
    }
    const current = parsePayloadConditions(sequence.toJS(doc), 'current').map((entry, index) => ({
        ...entry,
        sourceYaml: yamlNodeSnapshot(doc, nodes[index]),
    }))
    sequence.items = nodes
    sequence.commentBefore = undefined
    syncPayloadSequence(
        sequence,
        current,
        baseline,
        desired.filter(entry => entry.path.trim()),
        ({ path, valueType, value }) => ({ path, valueType, value }),
        (node, prior, entry) => {
            if (!isMap(node) || !prior) {
                return doc.createNode({ [entry.path]: serializePayloadParamValue(entry) })
            }
            const pair = node.items[0]!
            if (isScalar(pair.key)) {
                pair.key.value = entry.path
            }
            if (prior.valueType !== entry.valueType || prior.value !== entry.value) {
                const value = serializePayloadParamValue(entry)
                if (isScalar(pair.value) && (value === null || typeof value !== 'object')) {
                    pair.value.value = value
                    pair.value.tag = undefined
                    pair.value.format = undefined
                } else {
                    const replacement = doc.createNode(value)
                    const previousValue = pair.value as Node | null
                    replacement.comment = previousValue?.comment
                    replacement.commentBefore = previousValue?.commentBefore
                    pair.value = replacement
                }
            }
            return node
        },
        section
    )
    if (sequence.items.length) {
        model.set(key, sequence)
    } else {
        model.delete(key)
    }
}

function syncPayloadModels(
    doc: YamlDocument,
    node: Node,
    baseline: PayloadModelEntry[],
    desired: PayloadModelEntry[],
    section: string
): void {
    if (arePayloadModelEntriesEqual(baseline, desired)) {
        return
    }
    if (!isMap(node)) {
        payloadConflict(section)
    }
    let sequence: unknown = node.get('models', true)
    if (!isSeq(sequence)) {
        if (baseline.length) {
            payloadConflict(section)
        }
        sequence = doc.createNode([])
        node.set('models', sequence)
    }
    const seq = sequence as YAMLSeq
    const current = seq.items.map((model, index) => ({
        ...parsePayloadModel((model as Node)?.toJS(doc), `current-${index}`, model as Node, doc),
        sourceYaml: yamlNodeSnapshot(doc, model),
    }))
    syncPayloadSequence(
        seq,
        current,
        baseline,
        desired,
        payloadModelIdentity,
        (existingNode, prior, model) => {
            let existing = existingNode
            if (isAlias(existing)) {
                const resolved = existing.resolve(doc)
                if (!resolved) {
                    payloadConflict(section)
                }
                const replacement = resolved.clone() as Node
                if (!isAlias(replacement)) {
                    replacement.anchor = undefined
                }
                existing = replacement
            }
            if (!existing || !prior) {
                return doc.createNode(serializePayloadModel(model))
            }
            if (isMap(existing) && hasYamlMergeKey(existing)) {
                throw new SharedConfigYamlValueError()
            }
            if (
                !isMap(existing) &&
                (model.protocol !== prior.protocol ||
                    model.fromProtocol !== prior.fromProtocol ||
                    !areMergeValuesEqual(prior.headers ?? [], model.headers ?? []) ||
                    !areStringArraysEqual(prior.exist ?? [], model.exist ?? []) ||
                    !areStringArraysEqual(prior.notExist ?? [], model.notExist ?? []) ||
                    !arePayloadParamEntriesEqual(prior.match ?? [], model.match ?? []) ||
                    !arePayloadParamEntriesEqual(prior.notMatch ?? [], model.notMatch ?? []))
            ) {
                const replacement = doc.createNode(serializePayloadModel(model))
                replacement.comment = existing.comment
                replacement.commentBefore = existing.commentBefore
                return replacement
            }
            if (model.name !== prior.name) {
                if (isScalar(existing)) {
                    existing.value = model.name
                } else if (isMap(existing)) {
                    existing.set(!existing.has('name') && existing.has('id') ? 'id' : 'name', model.name)
                }
            }
            if (isMap(existing)) {
                if (model.protocol !== prior.protocol) {
                    if (model.protocol) {
                        existing.set('protocol', model.protocol)
                    } else {
                        existing.delete('protocol')
                    }
                }
                const before = serializePayloadModel(prior, 'fields')
                const after = serializePayloadModel(model, 'fields')
                for (const key of ['from-protocol', 'headers', 'exist', 'not-exist']) {
                    if (areMergeValuesEqual(before[key], after[key])) {
                        continue
                    }
                    const value = after[key]
                    const previous = existing.get(key, true) as Node | undefined
                    if (key === 'headers') {
                        if (getPayloadModelHeaderError(model.headers)) {
                            throw new Error('Invalid payload header match')
                        }
                        const headers = isAlias(previous) ? previous.resolve(doc) : previous
                        if (isMap(headers) && hasYamlMergeKey(headers)) {
                            throw new SharedConfigYamlValueError()
                        }
                    }
                    if (value === undefined) {
                        existing.delete(key)
                    } else if (isScalar(previous) && typeof value === 'string') {
                        previous.value = value
                    } else if (key === 'headers' && isMap(previous) && asRecord(value)) {
                        const headers = asRecord(value)!
                        const previousHeaders = asRecord(before.headers)
                        const pairs = new Map(
                            (prior.headers ?? []).map((header, index) => [header.name, previous.items[index]])
                        )
                        const retainedPairs = new Set(Object.keys(headers).map(name => pairs.get(name)))
                        previous.items = previous.items.filter(pair => retainedPairs.has(pair))
                        for (const [name, pattern] of Object.entries(headers)) {
                            if (previousHeaders?.[name] === pattern) {
                                continue
                            }
                            const pair = pairs.get(name)
                            if (pair && isScalar(pair.value)) {
                                pair.value.value = pattern
                            } else if (pair) {
                                pair.value = doc.createNode(pattern)
                            } else {
                                previous.set(name, doc.createNode(pattern))
                            }
                        }
                    } else {
                        const replacement = doc.createNode(value)
                        replacement.comment = previous?.comment
                        replacement.commentBefore = previous?.commentBefore
                        existing.set(key, replacement)
                    }
                }
                for (const [property, key] of Object.entries(PAYLOAD_CONDITIONS) as Array<
                    [keyof typeof PAYLOAD_CONDITIONS, string]
                >) {
                    syncPayloadConditions(doc, existing, key, prior[property] ?? [], model[property] ?? [], section)
                }
            }
            return existing
        },
        section
    )
}

function syncPayloadRules(
    doc: YamlDocument,
    section: string,
    current: EditablePayloadRule[],
    baseline: EditablePayloadRule[],
    desired: EditablePayloadRule[],
    baselineDoc?: YamlDocument
): void {
    ensureMapInDoc(doc, ['payload'])
    let sequence = doc.getIn(['payload', section], true)
    if (!isSeq(sequence)) {
        if (sequence !== undefined) {
            payloadConflict(section)
        }
        sequence = doc.createNode([])
        doc.setIn(['payload', section], sequence)
    }
    const priorIds = new Set(baseline.map(rule => rule.id))
    const rules = desired.filter(rule => priorIds.has(rule.id) || rule.models.some(model => model.name.trim()))
    const baselineSequence = baselineDoc?.getIn(['payload', section], true)
    if (baselineDoc && isSeq(baselineSequence)) {
        const retainedIds = new Set(rules.map(rule => rule.id))
        const nodes = (sequence as YAMLSeq).items as Node[]
        for (const [index, prior] of baseline.entries()) {
            if (retainedIds.has(prior.id)) {
                continue
            }
            const original = baselineSequence.items[index] as Node | undefined
            if (!original) {
                payloadConflict(section)
            }
            const matches = current.flatMap((entry, currentIndex) =>
                areMergeValuesEqual(payloadRuleIdentity(entry), payloadRuleIdentity(prior)) ? [currentIndex] : []
            )
            const originalValue: unknown = original.toJS(baselineDoc)
            if (
                matches.length &&
                matches.filter(currentIndex => areMergeValuesEqual(nodes[currentIndex]?.toJS(doc), originalValue))
                    .length !== 1
            ) {
                payloadConflict(section)
            }
        }
    }
    const rawJson = section.endsWith('-raw')
    syncPayloadSequence(
        sequence as YAMLSeq,
        current,
        baseline,
        rules,
        payloadRuleIdentity,
        (existing, prior, rule) => {
            if (!existing || !prior) {
                return doc.createNode(serializePayloadRule(rule, section, 'write'))
            }
            if (!isMap(existing)) {
                payloadConflict(section)
            }
            syncPayloadModels(doc, existing, prior.models, rule.models, section)
            if (areMergeValuesEqual(prior.params, rule.params)) {
                return existing
            }
            const previousParams = existing.get('params', true)
            if (
                isAlias(previousParams) ||
                (isMap(previousParams) && hasYamlMergeKey(previousParams)) ||
                (previousParams === undefined &&
                    hasYamlMergeKey(existing) &&
                    configChild(existing.toJS(doc), 'params') !== undefined)
            ) {
                throw new SharedConfigYamlValueError()
            }
            if (section === 'filter') {
                const params = isSeq(previousParams) ? previousParams : doc.createNode([])
                const priorParams = (prior.params as string[]).map((value, index) => ({ id: `prior-${index}`, value }))
                const currentParams = (params.toJS(doc) as unknown[]).map((value, index) => ({
                    id: `current-${index}`,
                    value: String(value),
                }))

                const added = (rule.params as string[]).filter(
                    value => !priorParams.some(entry => entry.value === value)
                )
                for (const value of new Set(prior.params as string[])) {
                    const count = priorParams.filter(entry => entry.value === value).length
                    const retained = (rule.params as string[]).filter(entry => entry === value).length
                    if (count > 1 && retained > 0 && retained !== count) {
                        payloadConflict(section)
                    }
                    const current = currentParams.filter(entry => entry.value === value).length
                    if (
                        retained < count &&
                        current < count &&
                        added.some(entry => !currentParams.some(param => param.value === entry))
                    ) {
                        payloadConflict(section)
                    }
                }
                const remaining = [...priorParams]
                const next = (rule.params as string[]).map((value, index) => {
                    const match = remaining.findIndex(entry => entry.value === value)
                    return match < 0 ? { id: `added-${index}`, value } : remaining.splice(match, 1)[0]!
                })
                syncPayloadSequence(
                    params,
                    currentParams,
                    priorParams,
                    next,
                    entry => entry.value,
                    (node, _prior, entry) => node ?? doc.createNode(entry.value),
                    section
                )
                if (!isSeq(previousParams)) {
                    existing.set('params', params)
                }
                return existing
            }
            const params: YAMLMap = isMap(previousParams) ? previousParams : doc.createNode({})
            const firstKey = params.items[0]?.key
            if (params.commentBefore && isScalar(firstKey)) {
                firstKey.commentBefore = [params.commentBefore, firstKey.commentBefore].filter(Boolean).join('\n')
                params.commentBefore = undefined
            }
            if (!isMap(previousParams)) {
                existing.set('params', params)
            }
            const priorParams = (prior as PayloadRule).params
            const nextParams = (rule as PayloadRule).params.filter(entry => entry.path.trim())
            const nextIds = new Set(nextParams.map(entry => entry.id))
            const keys = nextParams.map(entry => entry.path.trim())
            if (new Set(keys).size !== keys.length) {
                payloadConflict(section)
            }
            const pairs = new Map(
                priorParams.map(entry => [
                    entry.id,
                    params.items.find(pair => isScalar(pair.key) && String(pair.key.value) === entry.path.trim()),
                ])
            )
            const currentValue = (pair: YAMLMap['items'][number]) => {
                const { value } = pair
                const resolved: unknown = isNode(value) ? value.toJS(doc) : value
                return rawJson
                    ? { valueType: 'json', value: parseRawPayloadParamValue(resolved) }
                    : parsePayloadParamValue(resolved)
            }
            for (const entry of priorParams) {
                if (!nextIds.has(entry.id)) {
                    const pair = pairs.get(entry.id)
                    if (
                        pair &&
                        !areMergeValuesEqual(currentValue(pair), { valueType: entry.valueType, value: entry.value })
                    ) {
                        payloadConflict(section)
                    }
                    params.delete(entry.path.trim())
                }
            }
            for (const entry of nextParams) {
                const previous = priorParams.find(candidate => candidate.id === entry.id)
                if (areMergeValuesEqual(previous, entry)) {
                    continue
                }
                const pair = pairs.get(entry.id)
                const key = entry.path.trim()
                if (
                    pair &&
                    previous &&
                    (previous.valueType !== entry.valueType || previous.value !== entry.value) &&
                    !areMergeValuesEqual(currentValue(pair), {
                        valueType: previous.valueType,
                        value: previous.value,
                    }) &&
                    !areMergeValuesEqual(currentValue(pair), { valueType: entry.valueType, value: entry.value })
                ) {
                    payloadConflict(section)
                }
                if (pair) {
                    if (previous?.path.trim() !== key && params.has(key)) {
                        payloadConflict(section)
                    }
                    if (isScalar(pair.key)) {
                        pair.key.value = key
                    }
                    if (samePayloadParamValue(previous, entry)) {
                        continue
                    }
                    const value = serializePayloadParamValue(entry, rawJson)
                    if (isScalar(pair.value) && (value === null || typeof value !== 'object')) {
                        pair.value.value = value
                        pair.value.tag = undefined
                        pair.value.format = undefined
                    } else {
                        const replacement = doc.createNode(value)
                        const previousNode = pair.value as Node | null
                        replacement.comment = previousNode?.comment
                        replacement.commentBefore = previousNode?.commentBefore
                        pair.value = replacement
                    }
                } else {
                    if (previous || params.has(key)) {
                        payloadConflict(section)
                    }
                    params.set(key, doc.createNode(serializePayloadParamValue(entry, rawJson)))
                }
            }
            return existing
        },
        section,
        (entry, prior) => {
            const params = (rule: EditablePayloadRule) =>
                rule.params.map(param =>
                    typeof param === 'string'
                        ? param
                        : {
                              path: param.path,
                              value: param.value,
                              valueType: param.valueType,
                          }
                )
            return areMergeValuesEqual(params(entry), params(prior))
        }
    )
    if ((sequence as YAMLSeq).items.length === 0) {
        doc.deleteIn(['payload', section])
        deleteIfMapEmpty(doc, ['payload'])
    }
}

function syncLiveICEServers(
    doc: YamlDocument,
    desired: CodexLiveICEServerDraft[],
    baseline: CodexLiveICEServerDraft[],
    baselineDoc?: YamlDocument
): void {
    const path = ['codex', 'live-media-relay', 'ice-servers']
    const current = doc.getIn(path, true)
    const original = baselineDoc?.getIn(path, true)
    if (baselineDoc) {
        if (
            isSeq(original) !== isSeq(current) ||
            (isSeq(original) &&
                isSeq(current) &&
                (original.items.length !== current.items.length ||
                    original.items.some((node, index) => {
                        const previous = isMap(node) ? asRecord(node.toJSON()) : null
                        const latest = isMap(current.items[index]) ? asRecord(current.items[index].toJSON()) : null
                        return (
                            !previous ||
                            !latest ||
                            !['urls', 'username', 'credential'].every(key =>
                                areMergeValuesEqual(previous[key], latest[key])
                            )
                        )
                    })))
        ) {
            throw new Error('ICE server list changed on the server; reload configuration before editing it')
        }
    }
    if (current !== undefined && current !== null && !isSeq(current)) {
        throw new Error('ICE server list must be a YAML sequence; edit it in source mode')
    }
    if (desired.length === 0) {
        doc.deleteIn(path)
        deleteIfMapEmpty(doc, ['codex', 'live-media-relay'])
        deleteIfMapEmpty(doc, ['codex'])
        return
    }
    ensureMapInDoc(doc, ['codex'])
    ensureMapInDoc(doc, ['codex', 'live-media-relay'])
    const sequence = isSeq(current) ? current : (doc.createNode([]) as YAMLSeq)
    const positions = new Map(baseline.map((row, index) => [row.id, index]))
    const seen = new Set<string>()
    sequence.items = desired.map((row, nextIndex) => {
        if (seen.has(row.id)) {
            throw new Error('Duplicate ICE server row; reload configuration before saving')
        }
        seen.add(row.id)
        const index = positions.get(row.id)
        const previous = index === undefined ? undefined : baseline[index]
        const existing = index === undefined ? undefined : sequence.items[index]
        if (previous && !isMap(existing)) {
            throw new Error('ICE server row changed on the server; reload configuration before editing it')
        }
        const server = isMap(existing) ? existing : (doc.createNode({}) as YAMLMap)
        if (!previous || previous.urlsText !== row.urlsText) {
            const urls = row.urlsText
                .split(/\r?\n/)
                .map(url => url.trim())
                .filter(Boolean)
            const oldUrls = server.get('urls', true)
            const list = isSeq(oldUrls) ? oldUrls : (doc.createNode([]) as YAMLSeq)
            const available = [...list.items]
            list.items = urls.map(url => {
                const match = available.findIndex(item => isScalar(item) && item.value === url)
                return match < 0 ? doc.createNode(url) : available.splice(match, 1)[0]
            })
            server.set('urls', list)
        }
        if (row.usernameEdited) {
            if (row.username) {
                server.set('username', row.username)
            } else {
                server.delete('username')
            }
        }
        if (row.credentialEdited) {
            if (row.credential) {
                server.set('credential', row.credential)
            } else {
                server.delete('credential')
            }
        }
        if (
            index !== undefined &&
            index !== nextIndex &&
            ((row.usernameConfigured && !row.usernameEdited) ||
                (row.credentialConfigured && !row.credentialEdited) ||
                /__CLI_PROXY_CONFIG_SECRET_|cpa_config_anchor_/.test(yamlNodeSnapshot(doc, server)))
        ) {
            throw new Error('ICE server row contains saved redacted values; replace them before moving this row')
        }
        return server
    })
    doc.setIn(path, sequence)
}

export function encodeVisualConfigYaml(
    currentYaml: string,
    nextValues: VisualConfigValues,
    originalBaselineValues: VisualConfigValues,
    apiKeysStorage: ApiKeysStorageMetadata,
    baselineYaml?: string
): string {
    if (areVisualConfigValuesEqual(nextValues, originalBaselineValues)) {
        return currentYaml
    }
    const doc = parseConfigDocument(activeConfigYaml(currentYaml))
    if (!isMap(doc.contents)) {
        if (doc.contents !== null) {
            throw new Error('Configuration must be a YAML map')
        }
        doc.contents = doc.createNode({})
    }
    const originalDocument = doc.clone()
    const sharedValuesBefore = readSharedYamlValues(doc)
    const { values: currentValues, apiKeysStorage: currentApiKeys } = decodeVisualConfigYaml(currentYaml)
    const baselineDoc = baselineYaml === undefined ? undefined : parseConfigDocument(activeConfigYaml(baselineYaml))
    const merged = mergeVisualChanges(currentValues, nextValues, originalBaselineValues)
    const values = merged.value as VisualConfigValues
    const dirty = (field: keyof VisualConfigValues) =>
        !areMergeValuesEqual(nextValues[field], originalBaselineValues[field])
    let serverSnapshot: unknown
    let baselineSnapshot: unknown
    const shouldWriteAtomicField = (
        field: keyof VisualConfigValues,
        label: string[],
        paths: string[][] = [label]
    ): boolean => {
        if (!dirty(field) || areMergeValuesEqual(nextValues[field], currentValues[field])) {
            return false
        }
        const pathValue = (source: unknown, path: string[]) =>
            path.reduce<unknown>((value, part) => asRecord(value)?.[part], source)
        const rawChanged =
            baselineDoc &&
            paths.some(path => {
                serverSnapshot ??= doc.toJS()
                baselineSnapshot ??= baselineDoc.toJS()
                return !areMergeValuesEqual(pathValue(serverSnapshot, path), pathValue(baselineSnapshot, path))
            })
        if (rawChanged || !areMergeValuesEqual(currentValues[field], originalBaselineValues[field])) {
            throw new Error(`${label.join('.')} changed on the server; reload configuration before editing it`)
        }
        return true
    }
    const preparePath = (path: string[]) => {
        for (let i = 1; i < path.length; i++) {
            ensureMapInDoc(doc, path.slice(0, i))
        }
    }
    const setField = (
        field: keyof VisualConfigValues,
        path: string[],
        kind: 'string' | 'boolean' | 'list' | 'yaml'
    ) => {
        if (kind === 'list' || kind === 'yaml' ? !shouldWriteAtomicField(field, path) : !dirty(field)) {
            return
        }
        preparePath(path)
        const value = values[field]
        if (kind === 'string') {
            setStringInDoc(doc, path, value)
        } else if (kind === 'boolean') {
            setBooleanInDoc(doc, path, value as boolean)
        } else if (kind === 'list') {
            setStringListInDoc(doc, path, value as string[])
        } else if (field === 'oauthRequestScopedErrorsText') {
            const issue = getOAuthErrorRuleIssues(values[field], originalBaselineValues[field])[0]
            if (issue) {
                throw new OAuthErrorRulesDraftError(issue)
            }
            setOAuthRulesBlockInDoc(doc, path, values[field])
        } else if (field === 'oauthExcludedModelsText' || field === 'oauthSettingsText') {
            setOAuthRulesBlockInDoc(doc, path, value as string)
        } else if (field === 'oauthModelAliasText') {
            setOAuthRulesBlockInDoc(doc, path, values[field].trim() ? values[field] : '{}')
        } else {
            setYamlBlockTextInDoc(doc, path, value as string)
        }
        for (let i = path.length - 1; i > 0; i--) {
            deleteIfMapEmpty(doc, path.slice(0, i))
        }
    }
    setField('host', ['host'], 'string')
    setField('tlsCert', ['tls', 'cert'], 'string')
    setField('tlsKey', ['tls', 'key'], 'string')
    setField('rmSecretKey', ['remote-management', 'secret-key'], 'string')
    setField('rmPanelRepo', ['remote-management', 'panel-github-repository'], 'string')
    setField('rmCpaRepo', ['remote-management', 'cpa-github-repository'], 'string')
    setField('authDir', ['auth-dir'], 'string')
    setField('usageDataDir', ['usage-data-dir'], 'string')
    setField('usageStatisticsFile', ['usage-statistics-file'], 'string')
    setField('pluginsDir', ['plugins', 'dir'], 'string')
    setField('pprofAddr', ['pprof', 'addr'], 'string')
    setField('proxyUrl', ['proxy-url'], 'string')
    setField('disableImageGeneration', ['disable-image-generation'], 'string')
    setField('gptImage2BaseModel', ['gpt-image-2-base-model'], 'string')
    setField('videoResultAuthCacheTTL', ['video-result-auth-cache-ttl'], 'string')
    setField('antigravityConnectionPoolIdleTimeout', ['antigravity', 'connection-pool', 'idle-conn-timeout'], 'string')
    setField('codexLiveMediaRelayPublicIP', ['codex', 'live-media-relay', 'public-ip'], 'string')
    setField('routingStrategy', ['routing', 'strategy'], 'string')
    if (
        shouldWriteAtomicField('routingSessionAffinityRebindOnModels', ['routing', 'session-affinity-rebind-on-models'])
    ) {
        const state = currentValues.yamlFields['routing.session-affinity-rebind-on-models']
        if (state?.shared || state?.source === 'inherited' || state?.source === 'unsupported') {
            throw new SharedConfigYamlValueError()
        }
        preparePath(['routing', 'session-affinity-rebind-on-models'])
        syncStringListInDoc(
            doc,
            ['routing', 'session-affinity-rebind-on-models'],
            values.routingSessionAffinityRebindOnModels
        )
        deleteIfMapEmpty(doc, ['routing'])
    }
    setField('routingSessionAffinityTTL', ['routing', 'session-affinity-ttl'], 'string')
    setField('tlsEnable', ['tls', 'enable'], 'boolean')
    setField('tlsRequireForAuth', ['tls', 'require-for-auth'], 'boolean')
    setField('tlsTrustForwardedProto', ['tls', 'trust-forwarded-proto'], 'boolean')
    setField('rmAllowRemote', ['remote-management', 'allow-remote'], 'boolean')
    setField('rmDisableControlPanel', ['remote-management', 'disable-control-panel'], 'boolean')
    if (dirty('rmAutoUpdatePanel') && currentValues.rmAutoUpdatePanel !== values.rmAutoUpdatePanel) {
        const legacy = currentValues.yamlFields['remote-management.auto-update-panel']?.source === 'legacy'
        const path = ['remote-management', legacy ? 'disable-auto-update-panel' : 'auto-update-panel']
        preparePath(path)
        setBooleanInDoc(doc, path, legacy ? !values.rmAutoUpdatePanel : values.rmAutoUpdatePanel)
    }
    setField('rmAutoUpdateCPA', ['remote-management', 'auto-update-cpa'], 'boolean')
    setField('rmAutoCheckUpdate', ['remote-management', 'auto-check-update'], 'boolean')
    setField('pluginsEnabled', ['plugins', 'enabled'], 'boolean')
    setField('debug', ['debug'], 'boolean')
    setField('commercialMode', ['commercial-mode'], 'boolean')
    setField('loggingToFile', ['logging-to-file'], 'boolean')
    setField('requestLog', ['request-log'], 'boolean')
    setField('pprofEnable', ['pprof', 'enable'], 'boolean')
    setField('usageStatisticsEnabled', ['usage-statistics-enabled'], 'boolean')
    setField('forceModelPrefix', ['force-model-prefix'], 'boolean')
    setField('enableGeminiCliEndpoint', ['enable-gemini-cli-endpoint'], 'boolean')
    setField('passthroughHeaders', ['passthrough-headers'], 'boolean')
    setField('wsAuth', ['ws-auth'], 'boolean')
    if (shouldWriteAtomicField('antigravitySensitiveWords', ['antigravity', 'sensitive-words'])) {
        preparePath(['antigravity', 'sensitive-words'])
        syncStringListInDoc(doc, ['antigravity', 'sensitive-words'], values.antigravitySensitiveWords)
        deleteIfMapEmpty(doc, ['antigravity'])
    }
    if (shouldWriteAtomicField('devinSensitiveWords', ['devin', 'sensitive-words'])) {
        preparePath(['devin', 'sensitive-words'])
        syncStringListInDoc(doc, ['devin', 'sensitive-words'], values.devinSensitiveWords)
        deleteIfMapEmpty(doc, ['devin'])
    }
    setField('allowQueryAuth', ['allow-query-auth'], 'boolean')
    setField('codexIdentityConfuse', ['codex', 'identity-confuse'], 'boolean')
    setField('codexOptimizeMultiAgentV2', ['codex', 'optimize-multi-agent-v2'], 'boolean')
    setField('codexDisableCloaking', ['codex', 'disable-codex-cloaking'], 'boolean')
    setField('codexOrphanDelegationCompatibility', ['codex', 'orphan-delegation-compatibility'], 'boolean')
    setField('antigravityConnectionPoolEnabled', ['antigravity', 'connection-pool', 'enabled'], 'boolean')
    setField('codexLiveMediaRelayEnabled', ['codex', 'live-media-relay', 'enabled'], 'boolean')
    if (
        shouldWriteAtomicField('codexLiveMediaRelayDisablePrivateRemoteIPs', RELAY_PRIVATE_PATH, [
            RELAY_PRIVATE_PATH,
            RELAY_LEGACY_PRIVATE_PATH,
        ])
    ) {
        const legacy = currentValues.yamlFields[RELAY_PRIVATE_PATH.join('.')]?.source === 'legacy'
        const path = legacy ? RELAY_LEGACY_PRIVATE_PATH : RELAY_PRIVATE_PATH
        preparePath(path)
        setBooleanInDoc(
            doc,
            path,
            legacy
                ? !values.codexLiveMediaRelayDisablePrivateRemoteIPs
                : values.codexLiveMediaRelayDisablePrivateRemoteIPs
        )
    }
    setField('claudeDisableCloakMode', ['disable-claude-cloak-mode'], 'boolean')
    setField('claudeCodeDisableCloakingModelList', ['claude-code', 'disable-cloaking-model-list'], 'boolean')
    setField('claudeModelLevelCooling', ['claude', 'model-level-cooling'], 'boolean')
    setField('xaiInjectXSearch', ['xai', 'inject-x-search'], 'boolean')
    setField('routingSessionAffinitySubagents', ['routing', 'session-affinity-subagents'], 'boolean')
    setField('quotaSwitchProject', ['quota-exceeded', 'switch-project'], 'boolean')
    setField('quotaSwitchPreviewModel', ['quota-exceeded', 'switch-preview-model'], 'boolean')
    setField('quotaAntigravityCredits', ['quota-exceeded', 'antigravity-credits'], 'boolean')
    setField('disableCooling', ['disable-cooling'], 'boolean')
    setField('saveCooldownStatus', ['save-cooldown-status'], 'boolean')
    setField('quotaRefreshEnabled', ['quota-refresh', 'enabled'], 'boolean')
    setField('routingSessionAffinity', ['routing', 'session-affinity'], 'boolean')
    setField('pluginConfigsText', ['plugins', 'configs'], 'yaml')
    setField('apiKeyAliasesText', ['api-key-aliases'], 'yaml')
    setField('oauthExcludedModelsText', ['oauth-excluded-models'], 'yaml')
    setField('oauthModelAliasText', ['oauth-model-alias'], 'yaml')
    setField('clientCodexEnableApplyPatch', ['client', 'codex', 'enable-apply-patch'], 'boolean')
    setField('oauthSettingsText', ['oauth-settings'], 'yaml')
    setField('oauthRequestScopedErrorsText', [OAUTH_ERROR_RULES_KEY], 'yaml')
    for (const [id, draft] of Object.entries(nextValues.yamlFieldEdits)) {
        const field = yamlConfigField(id)
        const before = originalBaselineValues.yamlFields[id]
        const latest = currentValues.yamlFields[id]
        if (!field || !canEditYamlConfigField(field, before) || !canEditYamlConfigField(field, latest)) {
            throw new Error(`${id} is read-only in the form`)
        }
        const valueType = field.kind === 'integer' ? 'string' : field.kind
        if (draft !== null && typeof draft !== valueType) {
            throw new Error(`${id} has an invalid value type`)
        }
        const catalogSource = [
            'models-catalog-source',
            'codex-models-catalog-source',
            'devin-models-catalog-source',
        ].includes(id)
        const input =
            id === 'claude.cloak-cache-ttl' && typeof draft === 'string'
                ? draft.trim().toLowerCase()
                : draft === null && field.integerRange && typeof field.defaultValue === 'string'
                  ? field.defaultValue
                  : draft
        if (field.choices && input !== null && (typeof input !== 'string' || !field.choices.includes(input))) {
            throw new Error(`${id} must be one of ${field.choices.join(', ')}`)
        }
        if (catalogSource && typeof input === 'string' && !isModelCatalogSource(input)) {
            throw new Error(`${id} must be an HTTP(S) URL or an absolute server file path`)
        }
        let value: typeof draft | bigint = input
        if (field.kind === 'integer' && typeof input === 'string') {
            if (!/^[+-]?\d+$/.test(input.trim())) {
                throw new Error(`${id} must be an integer`)
            }
            value = BigInt(input)
            if (field.integerRange) {
                const [minimum, maximum] = field.integerRange
                if (value < BigInt(minimum) || value > BigInt(maximum)) {
                    throw new Error(`${id} must be between ${minimum} and ${maximum}`)
                }
            } else if (BigInt.asIntN(YAML_INTEGER_BITS, value) !== value) {
                throw new Error(`${id} exceeds the signed 64-bit range`)
            }
        }
        const alreadyDefault = draft === null && (latest?.source === 'default' || latest?.source === 'unset')
        const expectedValue = typeof value === 'bigint' ? String(value) : value
        const alreadySaved = latest?.source === 'yaml' && latest.value === expectedValue
        if (alreadyDefault || alreadySaved) {
            continue
        }
        const hiddenChanged =
            field.statusOnly &&
            baselineDoc &&
            !areMergeValuesEqual(baselineDoc.getIn(field.path), originalDocument.getIn(field.path))
        if (hiddenChanged || !areMergeValuesEqual(latest, before)) {
            throw new Error(`${id} changed on the server; reload configuration before editing it`)
        }
        // Null restores optional defaults while preserving the existing key's comments.
        if (
            (catalogSource || id === 'claude.cloak-cache-ttl') &&
            (value === null || (typeof value === 'string' && !value.trim()))
        ) {
            doc.deleteIn(field.path)
        } else {
            doc.setIn(field.path, value)
        }
    }
    setField('rmTrustedProxies', ['remote-management', 'trusted-proxies'], 'list')
    if (shouldWriteAtomicField('pluginStoreSources', ['plugins', 'store-sources'])) {
        preparePath(['plugins', 'store-sources'])
        syncStringListInDoc(doc, ['plugins', 'store-sources'], values.pluginStoreSources)
        deleteIfMapEmpty(doc, ['plugins'])
    }
    if (dirty('codexLiveMediaRelayICEServers')) {
        syncLiveICEServers(
            doc,
            nextValues.codexLiveMediaRelayICEServers,
            originalBaselineValues.codexLiveMediaRelayICEServers,
            baselineDoc
        )
    }
    for (const [field, contract] of Object.entries(VISUAL_INTEGER_FIELDS)) {
        const next = integerFieldValue(nextValues, field)
        if (next === integerFieldValue(originalBaselineValues, field)) {
            continue
        }
        preparePath(contract.path)
        setIntFromStringInDoc(doc, contract.path, next, contract.minimum, contract.maximum)
        for (let i = contract.path.length - 1; i > 0; i--) {
            deleteIfMapEmpty(doc, contract.path.slice(0, i))
        }
    }
    if (shouldWriteAtomicField('apiKeysText', ['api-keys'], [['api-keys'], ['auth', 'providers', 'config-api-key']])) {
        const apiKeys = parseApiKeysInputText(values.apiKeysText)
        const entries = buildApiKeyEntries(apiKeys, apiKeysStorage)

        if (apiKeysStorage.source === 'auth-provider') {
            const providerPath = ['auth', 'providers', 'config-api-key']
            if (providerPath.some((_, index) => isAlias(doc.getIn(providerPath.slice(0, index + 1), true)))) {
                throw new SharedConfigYamlValueError()
            }
            ensureMapInDoc(doc, ['auth'])
            ensureMapInDoc(doc, ['auth', 'providers'])
            ensureMapInDoc(doc, ['auth', 'providers', 'config-api-key'])
            const listPath = [...providerPath, apiKeysStorage.providerListKey ?? 'api-key-entries']
            const providerKeys = new Set(
                (apiKeysStorage.providerEntries ?? apiKeysStorage.originalEntries).map(extractApiKeyValue)
            )
            const legacyKeys = new Set(apiKeysStorage.legacyEntries.map(extractApiKeyValue))
            const providerEntries = entries.filter(entry => {
                const key = extractApiKeyValue(entry)
                return providerKeys.has(key) || !legacyKeys.has(key)
            })
            syncApiKeyEntries(doc, listPath, providerEntries, currentApiKeys.providerEntries ?? [])
            if (apiKeysStorage.syncLegacy) {
                const rootKeys = apiKeys.filter(key => legacyKeys.has(key) || !providerKeys.has(key))
                syncApiKeyEntries(
                    doc,
                    ['api-keys'],
                    buildApiKeyEntries(rootKeys, {
                        ...apiKeysStorage,
                        originalEntries: apiKeysStorage.legacyEntries,
                        entryMode: apiKeysStorage.legacyEntries.some(asRecord) ? 'object' : 'string',
                    }),
                    currentApiKeys.legacyEntries
                )
            }
        } else {
            syncApiKeyEntries(doc, ['api-keys'], entries, currentApiKeys.legacyEntries)
        }
    }

    if (shouldWriteAtomicField('apiKeyRules', ['api-key-rules'])) {
        syncApiKeyRules(doc, currentValues.apiKeyRules, values.apiKeyRules)
    }
    if (shouldWriteAtomicField('pluginStoreAuth', ['plugins', 'store-auth'])) {
        const prior = new Map(originalBaselineValues.pluginStoreAuth.map(rule => [rule.id, rule]))
        if (values.pluginStoreAuth.some(rule => isPluginStoreAuthMatchMissing(rule, prior.get(rule.id)))) {
            throw new Error('plugins.store-auth: Match URL prefix is required')
        }
        preparePath(['plugins', 'store-auth'])
        syncPluginStoreAuthRules(doc, currentValues.pluginStoreAuth, values.pluginStoreAuth)
    }
    if (shouldWriteAtomicField('corsAllowedOrigins', ['cors-allowed-origins'])) {
        setStringListInDoc(doc, ['cors-allowed-origins'], values.corsAllowedOrigins.split(','))
    }
    if (
        shouldWriteAtomicField(
            'providerConfigText',
            ['provider settings'],
            providerConfigKeys.map(key => [key])
        )
    ) {
        setProviderConfigTextInDoc(doc, values.providerConfigText)
    }
    for (const [field, section] of Object.entries(PAYLOAD_FIELDS)) {
        const key = field as keyof typeof PAYLOAD_FIELDS
        if (dirty(key)) {
            const comparable = (rules: EditablePayloadRule[]) =>
                rules.map(rule => serializePayloadRule(rule, section, 'compare'))
            const conditionsReordered = nextValues[key].some(rule => {
                const prior = originalBaselineValues[key].find(entry => entry.id === rule.id)
                return rule.models.some(model => {
                    const previous = prior?.models.find(entry => entry.id === model.id)
                    return (['match', 'notMatch'] as const).some(property => {
                        const before = previous?.[property] ?? []
                        const after = model[property] ?? []
                        const retained = before
                            .filter(entry => after.some(next => next.id === entry.id))
                            .map(entry => entry.id)
                        const reordered = after
                            .filter(entry => before.some(next => next.id === entry.id))
                            .map(entry => entry.id)
                        return !areStringArraysEqual(retained, reordered)
                    })
                })
            })
            if (
                !conditionsReordered &&
                areMergeValuesEqual(comparable(currentValues[key]), comparable(nextValues[key]))
            ) {
                continue
            }
            syncPayloadRules(
                doc,
                section,
                currentValues[key],
                originalBaselineValues[key],
                nextValues[key],
                baselineDoc
            )
        }
    }
    if (dirty('payloadReplaceRules')) {
        syncPayloadReplaceRules(
            doc,
            currentValues.payloadReplaceRules,
            originalBaselineValues.payloadReplaceRules,
            nextValues.payloadReplaceRules
        )
    }
    if (sharedValuesBefore.size) {
        for (const [alias, value] of readSharedYamlValues(doc)) {
            if (sharedValuesBefore.has(alias) && sharedValuesBefore.get(alias) !== value) {
                throw new SharedConfigYamlValueError()
            }
        }
    }
    keepOAuthErrorRuleScalars(doc, doc.get(OAUTH_ERROR_RULES_KEY, true))
    keepOAuthErrorRuleScalars(doc, doc.get('oauth-model-alias', true))
    const { active, suffix } = splitConfigYamlStream(currentYaml)
    const source = active.replace(/\r\n?|\n/g, '\n')
    let rendered =
        (active.startsWith('\uFEFF') ? '\uFEFF' : '') +
        preservePayloadConditionScalarText(doc, doc.toString({ indent: 2, lineWidth: 120, minContentWidth: 0 }))
    const renderedDocument = parseConfigDocument(rendered)
    const leafChanges: Array<{ from: number; to: number; insert: string }> = []
    const collectScalarChanges = (original: unknown, current: unknown, output: unknown): boolean => {
        if (original == null || current == null) {
            return original === current
        }
        if (isAlias(original) || isAlias(current)) {
            return isAlias(original) && isAlias(current) && original.source === current.source
        }
        if (
            !isNode(original) ||
            !original.range ||
            !isNode(current) ||
            !current.range ||
            !isNode(output) ||
            !output.range ||
            original.range[0] !== current.range[0] ||
            original.range[2] !== current.range[2] ||
            original.comment !== current.comment ||
            original.commentBefore !== current.commentBefore ||
            original.spaceBefore !== current.spaceBefore ||
            original.anchor !== current.anchor ||
            original.tag !== current.tag
        ) {
            return false
        }
        if (isScalar(original) && isScalar(current) && isScalar(output)) {
            if (original.type !== current.type || original.format !== current.format) {
                return false
            }
            if (!areMergeValuesEqual(original.value, current.value)) {
                const insert = rendered.slice(output.range[0], output.range[1])
                if (/[\r\n]/.test(insert) || /[\r\n]/.test(active.slice(original.range[0], original.range[1]))) {
                    return false
                }
                leafChanges.push({
                    from: active.slice(0, original.range[0]).replace(/\r\n?|\n/g, '\n').length,
                    to: active.slice(0, original.range[1]).replace(/\r\n?|\n/g, '\n').length,
                    insert,
                })
            }
            return true
        }
        if (isMap(original) && isMap(current) && isMap(output)) {
            return (
                original.flow === current.flow &&
                original.items.length === current.items.length &&
                current.items.length === output.items.length &&
                original.items.every(
                    (pair, index) =>
                        yamlNodeSnapshot(originalDocument, pair.key) ===
                            yamlNodeSnapshot(doc, current.items[index].key) &&
                        collectScalarChanges(pair.value, current.items[index].value, output.items[index].value)
                )
            )
        }
        if (isSeq(original) && isSeq(current) && isSeq(output)) {
            return (
                original.flow === current.flow &&
                original.items.length === current.items.length &&
                current.items.length === output.items.length &&
                original.items.every((item, index) =>
                    collectScalarChanges(item, current.items[index], output.items[index])
                )
            )
        }
        return false
    }
    if (collectScalarChanges(originalDocument.contents, doc.contents, renderedDocument.contents)) {
        return joinConfigYamlStream(applyConfigSourceChanges(active, ChangeSet.of(leafChanges, source.length)), suffix)
    }
    if (isMap(originalDocument.contents) && isMap(renderedDocument.contents)) {
        const preserved = []
        for (const { key, value } of originalDocument.contents.items) {
            if (
                !isScalar(key) ||
                typeof key.value !== 'string' ||
                !key.range ||
                !isNode(value) ||
                !value.range ||
                yamlNodeSnapshot(originalDocument, value) !== yamlNodeSnapshot(doc, doc.get(key.value, true))
            ) {
                continue
            }
            const pair = renderedDocument.contents.items.find(
                item => isScalar(item.key) && item.key.value === key.value
            )
            if (!isNode(pair?.key) || !pair.key.range || !isNode(pair.value) || !pair.value.range) {
                continue
            }
            const from = pair.key.range[0]
            const to = pair.value.range[2]
            let insert = active.slice(key.range[0], value.range[2]).replace(/\r\n?|\n/g, '\n')
            if (to < rendered.length && rendered[to - 1] === '\n' && !insert.endsWith('\n')) {
                insert += '\n'
            }
            preserved.push({ from, to, insert })
        }
        rendered = applyConfigSourceChanges(rendered, ChangeSet.of(preserved, rendered.length))
    }
    if (active && !/[\r\n]$/.test(active)) {
        rendered = rendered.replace(/\n$/, '')
    }
    const changes = ChangeSet.of(
        diff(source, rendered).map(({ fromA, toA, fromB, toB }) => ({
            from: fromA,
            to: toA,
            insert: rendered.slice(fromB, toB),
        })),
        source.length
    )
    return joinConfigYamlStream(applyConfigSourceChanges(active, changes), suffix)
}

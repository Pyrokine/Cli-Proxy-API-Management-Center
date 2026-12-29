import type {
    PayloadParamValueType,
    VisualConfigValidationErrorCode,
    VisualConfigValidationErrors,
    VisualConfigValues,
} from '@/types/visualConfig'
import { DEFAULT_VISUAL_VALUES } from '@/types/visualConfig'
import { parseGoDuration, parsePositiveGoDuration } from '@/utils/apiKeyPolicy'
import { isRecord } from '@/utils/helpers'
import { getOAuthErrorRuleIssues, OAuthErrorRulesDraftError } from '@/utils/oauthErrorRules'
import { getOAuthModelAliasError } from '@/utils/oauthModelAlias'
import { MINUTE_MS, SECOND_MS } from '@/utils/time/durations'
import { useCallback, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import {
    type ApiKeysStorageMetadata,
    areVisualConfigValuesEqual,
    decodeVisualConfigYaml,
    DEFAULT_API_KEYS_STORAGE_METADATA,
    encodeVisualConfigYaml,
    hasInvalidPayloadReplacementChanges,
    hasPayloadParamValidationErrors,
    integerFieldValue,
    isPluginStoreAuthMatchMissing,
    parseVisualConfigInteger,
    SharedConfigYamlValueError,
    updateApiKeysStorageMetadata,
    VISUAL_INTEGER_FIELDS,
} from './visualConfigCodec'

export {
    getPayloadParamValidationError,
    hasImageArtifactCacheChanges,
    hasPayloadParamValidationErrors,
} from './visualConfigCodec'

function deepClone<T>(value: T): T {
    if (typeof structuredClone === 'function') {
        return structuredClone(value)
    }
    if (Array.isArray(value)) {
        return value.map(deepClone) as T
    }
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, deepClone(child)])) as T
    }
    return value
}

const MAX_IPV4_OCTET = 255
const MIN_QUOTA_REFRESH_SECONDS = MINUTE_MS / SECOND_MS
const MIN_QUOTA_MAX_REFRESH_SECONDS = 5 * MIN_QUOTA_REFRESH_SECONDS
const DEFAULT_RELAY_MAX_SESSIONS = 32
const UDP_PORTS_PER_RELAY_SESSION = 2

function isLiteralIP(value: string): boolean {
    const ip = value.trim()
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) {
        return ip
            .split('.')
            .every(part => (part.length === 1 || !part.startsWith('0')) && Number(part) <= MAX_IPV4_OCTET)
    }
    if (!ip.includes(':') || !/^[\da-f:.]+$/i.test(ip)) {
        return false
    }
    try {
        return new URL(`https://[${ip}]/`).hostname.startsWith('[')
    } catch {
        return false
    }
}

function isValidIceServerUrl(value: string): boolean {
    const url = value.trim()
    const scheme = /^(?:stuns?|turns?):/i.exec(url)?.[0]
    if (!scheme || /\s|%(?![\da-f]{2})/i.test(url)) {
        return false
    }
    try {
        return new URL(url).protocol === scheme.toLowerCase()
    } catch {
        return false
    }
}

function validateQuotaRefresh(values: VisualConfigValues, errors: VisualConfigValidationErrors) {
    const defaultInterval = 600
    const defaultMaxInterval = 1800
    let interval = defaultInterval
    try {
        interval = parseVisualConfigInteger(values.quotaRefreshInterval) ?? defaultInterval
        errors.quotaRefreshInterval =
            values.quotaRefreshEnabled && interval < MIN_QUOTA_REFRESH_SECONDS
                ? 'quota_refresh_interval_range'
                : undefined
    } catch {
        errors.quotaRefreshInterval = 'non_negative_integer'
    }
    try {
        const maximum = parseVisualConfigInteger(values.quotaRefreshMaxInterval) ?? defaultMaxInterval
        const minimum = Math.max(MIN_QUOTA_MAX_REFRESH_SECONDS, interval)
        errors.quotaRefreshMaxInterval =
            values.quotaRefreshEnabled && maximum < minimum ? 'quota_refresh_max_interval_range' : undefined
    } catch {
        errors.quotaRefreshMaxInterval = 'non_negative_integer'
    }
}

function getOAuthExcludedModelsError(text: string): VisualConfigValidationErrorCode | undefined {
    if (!text.trim()) {
        return undefined
    }
    let value: unknown
    try {
        value = parseYaml(text)
    } catch {
        return 'oauth_exclusions_invalid'
    }
    if (value === null) {
        return undefined
    }
    if (typeof value !== 'object' || Array.isArray(value)) {
        return 'oauth_exclusions_invalid'
    }
    return Object.entries(value as Record<string, unknown>).some(
        ([channel, rules]) =>
            !channel.trim() || !Array.isArray(rules) || rules.some(rule => typeof rule !== 'string' || !rule.trim())
    )
        ? 'oauth_exclusions_invalid'
        : undefined
}

function checkOAuthSettings(rules: unknown[], baseline: unknown): VisualConfigValidationErrorCode | undefined {
    const oldRules = Array.isArray(baseline) ? baseline : []
    const unchanged = new Set(oldRules.map(row => stringifyYaml(row)))
    for (const rule of rules) {
        if (unchanged.has(stringifyYaml(rule))) {
            continue
        }
        if (!isRecord(rule)) {
            return 'oauth_rules_shape'
        }
        const hasName = typeof rule.name === 'string' && rule.name.trim()
        const validAlias = rule.alias === undefined || typeof rule.alias === 'string'
        if (!hasName || !validAlias) {
            return 'oauth_settings_invalid'
        }
        const maxContextLength = rule['max-context-length']
        if (
            maxContextLength !== undefined &&
            !Number.isSafeInteger(typeof maxContextLength === 'bigint' ? Number(maxContextLength) : maxContextLength)
        ) {
            return 'oauth_settings_integer'
        }
    }
    return undefined
}

function getOAuthSettingsError(text: string, baselineText?: string): VisualConfigValidationErrorCode | undefined {
    if (!text.trim()) {
        return undefined
    }
    let value: unknown
    let previous: unknown
    try {
        const options = { intAsBigInt: true, merge: true }
        value = parseYaml(text, options)
        previous = parseYaml(baselineText || '{}', options)
    } catch {
        return 'oauth_rules_shape'
    }
    if (value === null) {
        return undefined
    }
    if (!isRecord(value)) {
        return 'oauth_rules_shape'
    }
    const baseline = isRecord(previous) ? previous : {}
    const channels = new Set<string>()
    for (const [provider, rules] of Object.entries(value)) {
        const channel = provider.trim().toLowerCase()
        if (!channel || channels.has(channel) || !Array.isArray(rules)) {
            return 'oauth_rules_shape'
        }
        channels.add(channel)
        const error = checkOAuthSettings(rules, baseline[provider])
        if (error) {
            return error
        }
    }
    return undefined
}

function getIntegerFieldError(
    field: string,
    { minimum, maximum }: { minimum: number; maximum: number }
): VisualConfigValidationErrorCode {
    switch (field) {
        case 'port':
            return 'port_range'
        case 'redisUsageQueueRetentionSeconds':
            return 'integer_range_1_3600'
        case 'codexLiveMediaRelayUDPPortMin':
        case 'codexLiveMediaRelayUDPPortMax':
            return 'integer_range_0_65535'
        default:
            return minimum < 0 || maximum < Number.MAX_SAFE_INTEGER ? 'payload_invalid_number' : 'non_negative_integer'
    }
}

function validateRelay(values: VisualConfigValues, errors: VisualConfigValidationErrors) {
    const maxSessions = Number(values.codexLiveMediaRelayMaxSessions || 0)
    if (!errors.codexLiveMediaRelayMaxSessions && maxSessions < 0) {
        errors.codexLiveMediaRelayMaxSessions = 'non_negative_integer'
    }
    const publicIP = values.codexLiveMediaRelayPublicIP.trim()
    if (publicIP && !isLiteralIP(publicIP)) {
        errors.codexLiveMediaRelayPublicIP = 'invalid_ip'
    }
    if (!errors.codexLiveMediaRelayUDPPortMin && !errors.codexLiveMediaRelayUDPPortMax) {
        const min = Number(values.codexLiveMediaRelayUDPPortMin || 0)
        const max = Number(values.codexLiveMediaRelayUDPPortMax || 0)
        const requiredPorts = (maxSessions || DEFAULT_RELAY_MAX_SESSIONS) * UDP_PORTS_PER_RELAY_SESSION
        if ((min === 0) !== (max === 0) || min > max) {
            errors.codexLiveMediaRelayUDPPortMin = 'udp_port_pair'
            errors.codexLiveMediaRelayUDPPortMax = 'udp_port_pair'
        } else if (min > 0 && !errors.codexLiveMediaRelayMaxSessions && max - min + 1 < requiredPorts) {
            errors.codexLiveMediaRelayUDPPortMin = 'udp_port_capacity'
            errors.codexLiveMediaRelayUDPPortMax = 'udp_port_capacity'
        }
    }
    if (
        values.codexLiveMediaRelayICEServers.some(server => {
            const urls = server.urlsText
                .split(/\r?\n/)
                .map(url => url.trim())
                .filter(Boolean)
            return urls.length === 0 || urls.some(url => !isValidIceServerUrl(url))
        })
    ) {
        errors.codexLiveMediaRelayICEServers = 'invalid_ice_servers'
    }
}

function validateOAuth(
    values: VisualConfigValues,
    errors: VisualConfigValidationErrors,
    baseline?: VisualConfigValues
) {
    if (values.oauthModelAliasText !== baseline?.oauthModelAliasText) {
        errors.oauthModelAliasText = getOAuthModelAliasError(values.oauthModelAliasText)
    }
    if (values.oauthSettingsText !== baseline?.oauthSettingsText) {
        errors.oauthSettingsText = getOAuthSettingsError(values.oauthSettingsText, baseline?.oauthSettingsText)
    }
    if (values.oauthRequestScopedErrorsText !== baseline?.oauthRequestScopedErrorsText) {
        errors.oauthRequestScopedErrorsText = getOAuthErrorRuleIssues(
            values.oauthRequestScopedErrorsText,
            baseline?.oauthRequestScopedErrorsText
        )[0]?.code
    }
    if (values.oauthExcludedModelsText !== baseline?.oauthExcludedModelsText) {
        errors.oauthExcludedModelsText = getOAuthExcludedModelsError(values.oauthExcludedModelsText)
    }
}

function validateDurations(
    values: VisualConfigValues,
    errors: VisualConfigValidationErrors,
    baseline?: VisualConfigValues
) {
    const ttl = values.videoResultAuthCacheTTL.trim()
    const ttlChanged = values.videoResultAuthCacheTTL !== baseline?.videoResultAuthCacheTTL
    if (ttl && ttlChanged && parsePositiveGoDuration(ttl) === null) {
        errors.videoResultAuthCacheTTL = 'positive_duration'
    }
    const idleTimeout = values.antigravityConnectionPoolIdleTimeout.trim()
    const idleTimeoutChanged = idleTimeout !== baseline?.antigravityConnectionPoolIdleTimeout.trim()
    if (idleTimeout && idleTimeoutChanged && parseGoDuration(idleTimeout) === null) {
        errors.antigravityConnectionPoolIdleTimeout = 'invalid_duration'
    }
}

export function getVisualConfigValidationErrors(
    values: VisualConfigValues,
    baseline?: VisualConfigValues
): VisualConfigValidationErrors {
    const errors: VisualConfigValidationErrors = {}
    const quotaRefreshFields = ['quotaRefreshEnabled', 'quotaRefreshInterval', 'quotaRefreshMaxInterval'] as const
    const quotaRefreshChanged = !baseline || quotaRefreshFields.some(field => values[field] !== baseline[field])
    for (const [field, contract] of Object.entries(VISUAL_INTEGER_FIELDS)) {
        if (field === 'quotaRefreshInterval' || field === 'quotaRefreshMaxInterval') {
            continue
        }
        const value = integerFieldValue(values, field)
        if (baseline && value === integerFieldValue(baseline, field)) {
            continue
        }
        try {
            parseVisualConfigInteger(value, contract.minimum, contract.maximum)
        } catch {
            errors[field as keyof VisualConfigValidationErrors] = getIntegerFieldError(field, contract)
        }
    }
    validateOAuth(values, errors, baseline)
    if (quotaRefreshChanged) {
        validateQuotaRefresh(values, errors)
    }
    const pluginAuthBaseline = new Map(baseline?.pluginStoreAuth.map(rule => [rule.id, rule]))
    if (values.pluginStoreAuth.some(rule => isPluginStoreAuthMatchMissing(rule, pluginAuthBaseline.get(rule.id)))) {
        errors.pluginStoreAuth = 'store_auth_match_required'
    }
    if (hasInvalidPayloadReplacementChanges(values.payloadReplaceRules, baseline?.payloadReplaceRules)) {
        errors.payloadReplaceRules = 'payload_replace_invalid'
    }
    validateDurations(values, errors, baseline)
    if (values.codexLiveMediaRelayEnabled) {
        validateRelay(values, errors)
    }
    return errors
}

export function useVisualConfig() {
    const { t } = useTranslation()
    const [visualValues, setVisualValuesState] = useState<VisualConfigValues>({
        ...DEFAULT_VISUAL_VALUES,
    })
    const [baselineValues, setBaselineValues] = useState<VisualConfigValues>({
        ...DEFAULT_VISUAL_VALUES,
    })
    const [baselineYaml, setBaselineYaml] = useState('')
    const [apiKeysStorage, setApiKeysStorage] = useState<ApiKeysStorageMetadata>(DEFAULT_API_KEYS_STORAGE_METADATA)
    const apiKeysTextRef = useRef(DEFAULT_VISUAL_VALUES.apiKeysText)
    const [visualParseError, setVisualParseError] = useState<string | null>(null)

    const validationErrors = useMemo(
        () => getVisualConfigValidationErrors(visualValues, baselineValues),
        [visualValues, baselineValues]
    )
    const visualHasValidationErrors = useMemo(() => Object.values(validationErrors).some(Boolean), [validationErrors])
    const visualHasPayloadValidationErrors = useMemo(
        () =>
            (
                [
                    'payloadDefaultRules',
                    'payloadDefaultRawRules',
                    'payloadOverrideRules',
                    'payloadOverrideRawRules',
                    'payloadFilterRules',
                ] as const
            ).some(key =>
                hasPayloadParamValidationErrors(visualValues[key], baselineValues[key], key.endsWith('RawRules'))
            ),
        [visualValues, baselineValues]
    )
    const visualDirty = useMemo(
        () => !areVisualConfigValuesEqual(visualValues, baselineValues),
        [baselineValues, visualValues]
    )

    const loadVisualValuesFromYaml = useCallback((yamlContent: string, apiKeysSourceYaml: string = yamlContent) => {
        try {
            const decoded = decodeVisualConfigYaml(yamlContent, apiKeysSourceYaml)
            apiKeysTextRef.current = decoded.values.apiKeysText
            setVisualValuesState(decoded.values)
            setBaselineValues(deepClone(decoded.values))
            setBaselineYaml(yamlContent)
            setApiKeysStorage(decoded.apiKeysStorage)
            setVisualParseError(null)
            return { ok: true as const }
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : 'Invalid YAML'
            setVisualParseError(message)
            return { ok: false as const, error: message }
        }
    }, [])

    const applyVisualChangesToYaml = useCallback(
        (currentYaml: string): string => {
            try {
                return encodeVisualConfigYaml(currentYaml, visualValues, baselineValues, apiKeysStorage, baselineYaml)
            } catch (error: unknown) {
                if (error instanceof OAuthErrorRulesDraftError) {
                    const { key, channel, number } = error.issue
                    const reason = t(key)
                    let message = reason
                    if (channel !== undefined) {
                        message =
                            number === undefined
                                ? `${channel}: ${reason}`
                                : t('config_management.visual.validation.oauth_error_rules_row', {
                                      channel,
                                      number,
                                      reason,
                                  })
                    }
                    throw new Error(message, { cause: error })
                }
                if (error instanceof SharedConfigYamlValueError) {
                    throw new Error(
                        t('config_management.visual.validation.shared_yaml_value', { defaultValue: error.message }),
                        {
                            cause: error,
                        }
                    )
                }
                throw error
            }
        },
        [apiKeysStorage, baselineValues, baselineYaml, t, visualValues]
    )

    const setVisualValues = useCallback((newValues: Partial<VisualConfigValues>) => {
        if (newValues.apiKeysText !== undefined && newValues.apiKeysText !== apiKeysTextRef.current) {
            const previousText = apiKeysTextRef.current
            apiKeysTextRef.current = newValues.apiKeysText
            setApiKeysStorage(metadata => updateApiKeysStorageMetadata(metadata, previousText, newValues.apiKeysText!))
        }
        setVisualValuesState(prev => {
            const next: VisualConfigValues = { ...prev, ...newValues } as VisualConfigValues
            if (newValues.streaming) {
                next.streaming = { ...prev.streaming, ...newValues.streaming }
            }
            return next
        })
    }, [])

    return {
        visualValues,
        baselineValues,
        visualDirty,
        visualParseError,
        validationErrors,
        visualHasValidationErrors,
        visualHasPayloadValidationErrors,
        loadVisualValuesFromYaml,
        applyVisualChangesToYaml,
        setVisualValues,
    }
}

export const VISUAL_CONFIG_PROTOCOL_OPTIONS = [
    {
        value: '',
        labelKey: 'config_management.visual.payload_rules.provider_default',
        defaultLabel: 'Default',
    },
    {
        value: 'openai',
        labelKey: 'config_management.visual.payload_rules.provider_openai',
        defaultLabel: 'OpenAI',
    },
    {
        value: 'openai-response',
        labelKey: 'config_management.visual.payload_rules.provider_openai_response',
        defaultLabel: 'OpenAI Response',
    },
    {
        value: 'gemini',
        labelKey: 'config_management.visual.payload_rules.provider_gemini',
        defaultLabel: 'Gemini',
    },
    {
        value: 'claude',
        labelKey: 'config_management.visual.payload_rules.provider_claude',
        defaultLabel: 'Claude',
    },
    {
        value: 'codex',
        labelKey: 'config_management.visual.payload_rules.provider_codex',
        defaultLabel: 'Codex',
    },
    {
        value: 'antigravity',
        labelKey: 'config_management.visual.payload_rules.provider_antigravity',
        defaultLabel: 'Antigravity',
    },
] as const

export const VISUAL_CONFIG_PAYLOAD_VALUE_TYPE_OPTIONS = [
    {
        value: 'string',
        labelKey: 'config_management.visual.payload_rules.value_type_string',
        defaultLabel: 'String',
    },
    {
        value: 'number',
        labelKey: 'config_management.visual.payload_rules.value_type_number',
        defaultLabel: 'Number',
    },
    {
        value: 'boolean',
        labelKey: 'config_management.visual.payload_rules.value_type_boolean',
        defaultLabel: 'Boolean',
    },
    {
        value: 'json',
        labelKey: 'config_management.visual.payload_rules.value_type_json',
        defaultLabel: 'JSON',
    },
] as const satisfies ReadonlyArray<{
    value: PayloadParamValueType
    labelKey: string
    defaultLabel: string
}>

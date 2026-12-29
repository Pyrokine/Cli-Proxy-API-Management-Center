export type VisualConfigEditorMode = 'simple' | 'full'

export type PayloadParamValueType = 'string' | 'number' | 'boolean' | 'json'
export type PluginStoreAuthType = 'none' | 'bearer' | 'basic' | 'header' | 'github-token'
export type PluginStoreAuthApplyTo = 'registry' | 'metadata' | 'artifact'
export type PayloadParamValidationErrorCode =
    'payload_invalid_number' | 'payload_invalid_boolean' | 'payload_invalid_json' | 'payload_invalid_headers'

export type VisualConfigFieldPath =
    | 'port'
    | 'tlsHttpRedirectPort'
    | 'rmCheckInterval'
    | 'logsMaxTotalSizeMb'
    | 'imageArtifactCacheRetentionDays'
    | 'imageArtifactCacheMaxTotalSizeMb'
    | 'errorLogsMaxFiles'
    | 'redisUsageQueueRetentionSeconds'
    | 'authAutoRefreshWorkers'
    | 'usageRetentionDays'
    | 'usageRetentionMaxDbSizeMb'
    | 'usageRetentionWarningThresholdPct'
    | 'autoRefreshInterval'
    | 'modelRefreshInterval'
    | 'videoResultAuthCacheTTL'
    | 'antigravityConnectionPoolIdleTimeout'
    | 'antigravityConnectionPoolMaxIdleConnsPerHost'
    | 'codexLiveMediaRelayMaxSessions'
    | 'codexLiveMediaRelayPublicIP'
    | 'codexLiveMediaRelayUDPPortMin'
    | 'codexLiveMediaRelayUDPPortMax'
    | 'codexLiveMediaRelayICEServers'
    | 'quotaReservePercent'
    | 'requestRetry'
    | 'maxRetryCredentials'
    | 'maxRetryInterval'
    | 'quotaRefreshInterval'
    | 'quotaRefreshMaxInterval'
    | 'oauthModelAliasText'
    | 'oauthSettingsText'
    | 'oauthRequestScopedErrorsText'
    | 'oauthExcludedModelsText'
    | 'pluginStoreAuth'
    | 'payloadReplaceRules'
    | 'transientErrorCooldownSeconds'
    | 'streaming.keepaliveSeconds'
    | 'streaming.bootstrapRetries'
    | 'streaming.nonstreamKeepaliveInterval'

export type VisualConfigValidationErrorCode =
    | 'port_range'
    | 'non_negative_integer'
    | 'payload_invalid_number'
    | 'positive_duration'
    | 'invalid_duration'
    | 'invalid_ip'
    | 'integer_range_0_65535'
    | 'udp_port_pair'
    | 'udp_port_capacity'
    | 'invalid_ice_servers'
    | 'integer_range_1_3600'
    | 'quota_refresh_interval_range'
    | 'quota_refresh_max_interval_range'
    | 'oauth_alias_invalid'
    | 'oauth_alias_empty'
    | 'oauth_alias_self'
    | 'oauth_alias_conflict'
    | 'oauth_alias_cycle'
    | 'oauth_exclusions_invalid'
    | 'oauth_rules_shape'
    | 'oauth_settings_invalid'
    | 'oauth_settings_integer'
    | 'oauth_error_rules_invalid'
    | 'store_auth_match_required'
    | 'payload_replace_invalid'

export type VisualConfigValidationErrors = Partial<Record<VisualConfigFieldPath, VisualConfigValidationErrorCode>>

export type VisualConfigLogSizeInfo =
    { status: 'loading' } | { status: 'error' } | { status: 'ready'; totalBytes: number; fileCount: number }

export type VisualConfigUsageDbSizeInfo =
    | { status: 'loading' }
    | { status: 'error' }
    | {
          status: 'ready'
          sizeBytes: number
          maxSizeBytes?: number
          warningThresholdPct?: number
          warning?: boolean
          capped?: boolean
      }

export type VisualConfigImageArtifactCacheSizeInfo =
    { status: 'loading' } | { status: 'error' } | { status: 'ready'; totalBytes: number; fileCount: number }

export type VisualConfigRuntimeInfo = {
    logSize: VisualConfigLogSizeInfo
    usageDbSize: VisualConfigUsageDbSizeInfo
    imageArtifactCacheSize: VisualConfigImageArtifactCacheSizeInfo
}

export type PayloadParamEntry = {
    id: string
    sourceYaml?: string
    path: string
    valueType: PayloadParamValueType
    value: string
}

export type PayloadHeaderEntry = {
    id: string
    name: string
    value: string
}

export type PayloadModelEntry = {
    id: string
    sourceYaml?: string
    name: string
    protocol?: string
    provider?: string
    fromProtocol?: string
    headers?: PayloadHeaderEntry[]
    match?: PayloadParamEntry[]
    notMatch?: PayloadParamEntry[]
    exist?: string[]
    notExist?: string[]
    extra?: Record<string, unknown>
}

export const PAYLOAD_REPLACE_ROLES = ['system', 'developer', 'user'] as const

export type PayloadReplaceTarget =
    | { kind: 'role'; role: (typeof PAYLOAD_REPLACE_ROLES)[number]; all: boolean; positions: string }
    | { kind: 'paths'; paths: string[] }

export type PayloadReplacement = {
    id: string
    sourceYaml?: string
    regex: boolean
    source: string
    replacement: string
}

export type PayloadReplaceRule = {
    id: string
    sourceYaml?: string
    unsupported?: 'rule' | 'section'
    models: PayloadModelEntry[]
    target: PayloadReplaceTarget
    replacements: PayloadReplacement[]
}

export type PayloadRule = {
    id: string
    sourceYaml?: string
    models: PayloadModelEntry[]
    params: PayloadParamEntry[]
}

export type PayloadFilterRule = {
    id: string
    sourceYaml?: string
    models: PayloadModelEntry[]
    params: string[]
}

export interface StreamingConfig {
    keepaliveSeconds: string
    bootstrapRetries: string
    nonstreamKeepaliveInterval: string
}

export type ApiKeyPolicyLimit = {
    window: string
    requests: string
    tokens: string
    costMicro: string
}

export type ApiKeyModelRule = {
    blockedModels: string[]
    providers: string[]
    canonicalModels: string[]
    modelMappings: Record<string, string>
    policyProfile: string
    reservationTtl: string
    limits: ApiKeyPolicyLimit[]
}

export const EMPTY_API_KEY_MODEL_RULE: ApiKeyModelRule = {
    blockedModels: [],
    providers: [],
    canonicalModels: [],
    modelMappings: {},
    policyProfile: '',
    reservationTtl: '',
    limits: [],
}

export const isApiKeyModelRuleEmpty = (rule: ApiKeyModelRule): boolean => {
    const models = rule.blockedModels.length || rule.providers.length || rule.canonicalModels.length
    const policy = rule.policyProfile.trim() || rule.reservationTtl.trim() || rule.limits.length
    return !models && !policy && Object.keys(rule.modelMappings).length === 0
}

export type PluginStoreAuthRule = {
    id: string
    match: string
    applyTo: PluginStoreAuthApplyTo[]
    type: PluginStoreAuthType
    tokenEnv: string
    usernameEnv: string
    passwordEnv: string
    headerName: string
    headerValueEnv: string
    allowInsecure: boolean
}

export type CodexLiveICEServerDraft = {
    id: string
    urlsText: string
    username: string
    usernameConfigured: boolean
    usernameEdited: boolean
    credential: string
    credentialConfigured: boolean
    credentialEdited: boolean
}

export type YamlConfigFieldValue = boolean | string | string[]
export type YamlConfigPath = (string | number)[]

export type YamlConfigFieldState = {
    source: 'yaml' | 'inherited' | 'default' | 'unset' | 'unsupported' | 'legacy' | 'redacted' | 'fallback'
    value?: YamlConfigFieldValue
    effective?: YamlConfigFieldValue
    from?: string
    size?: number
    shared?: true
    instance?: { schemaId: string; path: YamlConfigPath }
}

export type YamlConfigFieldStates = Partial<Record<string, YamlConfigFieldState>>

export type YamlConfigFieldEdits = Record<string, string | boolean | null>

export type VisualConfigValues = {
    host: string
    port: string
    tlsEnable: boolean
    tlsCert: string
    tlsKey: string
    tlsHttpRedirectPort: string
    tlsRequireForAuth: boolean
    tlsTrustForwardedProto: boolean
    rmAllowRemote: boolean
    rmTrustedProxies: string[]
    rmSecretKey: string
    rmDisableControlPanel: boolean
    rmAutoUpdatePanel: boolean
    rmAutoUpdateCPA: boolean
    rmAutoCheckUpdate: boolean
    rmCheckInterval: string
    rmPanelRepo: string
    rmCpaRepo: string
    authDir: string
    usageDataDir: string
    usageStatisticsFile: string
    pluginsEnabled: boolean
    pluginsDir: string
    pluginStoreSources: string[]
    pluginStoreAuth: PluginStoreAuthRule[]
    pluginConfigsText: string
    apiKeysText: string
    apiKeyAliasesText: string
    apiKeyRules: Record<string, ApiKeyModelRule>
    debug: boolean
    commercialMode: boolean
    loggingToFile: boolean
    requestLog: boolean
    pprofEnable: boolean
    pprofAddr: string
    logsMaxTotalSizeMb: string
    imageArtifactCacheRetentionDays: string
    imageArtifactCacheMaxTotalSizeMb: string
    errorLogsMaxFiles: string
    redisUsageQueueRetentionSeconds: string
    usageStatisticsEnabled: boolean
    usageRetentionDays: string
    usageRetentionMaxDbSizeMb: string
    usageRetentionWarningThresholdPct: string
    autoRefreshInterval: string
    modelRefreshInterval: string
    proxyUrl: string
    forceModelPrefix: boolean
    enableGeminiCliEndpoint: boolean
    passthroughHeaders: boolean
    disableImageGeneration: '' | 'off' | 'all' | 'chat' | 'passthrough'
    gptImage2BaseModel: string
    videoResultAuthCacheTTL: string
    antigravityConnectionPoolEnabled: boolean
    antigravityConnectionPoolIdleTimeout: string
    antigravityConnectionPoolMaxIdleConnsPerHost: string
    codexLiveMediaRelayEnabled: boolean
    codexLiveMediaRelayMaxSessions: string
    codexLiveMediaRelayDisablePrivateRemoteIPs: boolean
    codexLiveMediaRelayPublicIP: string
    codexLiveMediaRelayUDPPortMin: string
    codexLiveMediaRelayUDPPortMax: string
    codexLiveMediaRelayICEServers: CodexLiveICEServerDraft[]
    authAutoRefreshWorkers: string
    quotaReservePercent: string
    requestRetry: string
    maxRetryCredentials: string
    maxRetryInterval: string
    quotaSwitchProject: boolean
    quotaSwitchPreviewModel: boolean
    quotaAntigravityCredits: boolean
    disableCooling: boolean
    saveCooldownStatus: boolean
    transientErrorCooldownSeconds: string
    quotaRefreshEnabled: boolean
    quotaRefreshInterval: string
    quotaRefreshMaxInterval: string
    routingStrategy: 'round-robin' | 'weighted-round-robin' | 'quota-aware' | 'fill-first'
    routingSessionAffinity: boolean
    routingSessionAffinitySubagents: boolean
    routingSessionAffinityRebindOnModels: string[]
    routingSessionAffinityTTL: string
    wsAuth: boolean
    antigravitySensitiveWords: string[]
    devinSensitiveWords: string[]
    allowQueryAuth: boolean
    corsAllowedOrigins: string
    providerConfigText: string
    oauthExcludedModelsText: string
    oauthModelAliasText: string
    clientCodexEnableApplyPatch: boolean
    oauthSettingsText: string
    oauthRequestScopedErrorsText: string
    codexIdentityConfuse: boolean
    codexOptimizeMultiAgentV2: boolean
    codexDisableCloaking: boolean
    codexOrphanDelegationCompatibility: boolean
    claudeDisableCloakMode: boolean
    claudeCodeDisableCloakingModelList: boolean
    claudeCodeGptNativeCompaction: boolean
    claudeModelLevelCooling: boolean
    xaiInjectXSearch: boolean
    yamlFields: YamlConfigFieldStates
    yamlFieldEdits: YamlConfigFieldEdits
    payloadDefaultRules: PayloadRule[]
    payloadDefaultRawRules: PayloadRule[]
    payloadOverrideRules: PayloadRule[]
    payloadOverrideRawRules: PayloadRule[]
    payloadReplaceRules: PayloadReplaceRule[]
    payloadFilterRules: PayloadFilterRule[]
    streaming: StreamingConfig
}

export const makeClientId = () => {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
        return globalThis.crypto.randomUUID()
    }
    return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

export const DEFAULT_VISUAL_VALUES: VisualConfigValues = {
    host: '',
    port: '',
    tlsEnable: false,
    tlsCert: '',
    tlsKey: '',
    tlsHttpRedirectPort: '',
    tlsRequireForAuth: false,
    tlsTrustForwardedProto: false,
    rmAllowRemote: false,
    rmTrustedProxies: [],
    rmSecretKey: '',
    rmDisableControlPanel: false,
    rmAutoUpdatePanel: true,
    rmAutoUpdateCPA: false,
    rmAutoCheckUpdate: false,
    rmCheckInterval: '',
    rmPanelRepo: '',
    rmCpaRepo: '',
    authDir: '',
    usageDataDir: '',
    usageStatisticsFile: '',
    pluginsEnabled: false,
    pluginsDir: 'plugins',
    pluginStoreSources: [],
    pluginStoreAuth: [],
    pluginConfigsText: '',
    apiKeysText: '',
    apiKeyAliasesText: '',
    apiKeyRules: {},
    debug: false,
    commercialMode: false,
    loggingToFile: false,
    requestLog: false,
    pprofEnable: false,
    pprofAddr: '',
    logsMaxTotalSizeMb: '',
    imageArtifactCacheRetentionDays: '',
    imageArtifactCacheMaxTotalSizeMb: '',
    errorLogsMaxFiles: '',
    redisUsageQueueRetentionSeconds: '',
    usageStatisticsEnabled: false,
    usageRetentionDays: '',
    usageRetentionMaxDbSizeMb: '',
    usageRetentionWarningThresholdPct: '',
    autoRefreshInterval: '',
    modelRefreshInterval: '',
    proxyUrl: '',
    forceModelPrefix: false,
    enableGeminiCliEndpoint: false,
    passthroughHeaders: false,
    disableImageGeneration: 'off',
    gptImage2BaseModel: '',
    videoResultAuthCacheTTL: '',
    antigravityConnectionPoolEnabled: false,
    antigravityConnectionPoolIdleTimeout: '',
    antigravityConnectionPoolMaxIdleConnsPerHost: '',
    codexLiveMediaRelayEnabled: false,
    codexLiveMediaRelayMaxSessions: '',
    codexLiveMediaRelayDisablePrivateRemoteIPs: false,
    codexLiveMediaRelayPublicIP: '',
    codexLiveMediaRelayUDPPortMin: '',
    codexLiveMediaRelayUDPPortMax: '',
    codexLiveMediaRelayICEServers: [],
    authAutoRefreshWorkers: '',
    quotaReservePercent: '',
    requestRetry: '',
    maxRetryCredentials: '',
    maxRetryInterval: '',
    quotaSwitchProject: false,
    quotaSwitchPreviewModel: false,
    quotaAntigravityCredits: false,
    disableCooling: false,
    saveCooldownStatus: false,
    transientErrorCooldownSeconds: '',
    quotaRefreshEnabled: false,
    quotaRefreshInterval: '',
    quotaRefreshMaxInterval: '',
    routingStrategy: 'round-robin',
    routingSessionAffinity: false,
    routingSessionAffinitySubagents: true,
    routingSessionAffinityRebindOnModels: [],
    routingSessionAffinityTTL: '',
    wsAuth: true,
    antigravitySensitiveWords: [],
    devinSensitiveWords: [],
    allowQueryAuth: false,
    corsAllowedOrigins: '',
    providerConfigText: '',
    oauthExcludedModelsText: '',
    oauthModelAliasText: '',
    clientCodexEnableApplyPatch: false,
    oauthSettingsText: '',
    oauthRequestScopedErrorsText: '',
    codexIdentityConfuse: false,
    codexOptimizeMultiAgentV2: false,
    codexDisableCloaking: false,
    codexOrphanDelegationCompatibility: false,
    claudeDisableCloakMode: false,
    claudeCodeDisableCloakingModelList: false,
    claudeCodeGptNativeCompaction: false,
    claudeModelLevelCooling: false,
    xaiInjectXSearch: false,
    yamlFields: {},
    yamlFieldEdits: {},
    payloadDefaultRules: [],
    payloadDefaultRawRules: [],
    payloadOverrideRules: [],
    payloadOverrideRawRules: [],
    payloadReplaceRules: [],
    payloadFilterRules: [],
    streaming: {
        keepaliveSeconds: '',
        bootstrapRetries: '',
        nonstreamKeepaliveInterval: '',
    },
}

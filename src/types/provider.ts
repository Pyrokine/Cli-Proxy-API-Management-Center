/**
 * AI 提供商相关类型
 * 基于原项目 src/modules/ai-providers.js
 */

export interface ModelThinking {
    min?: number
    max?: number
    zeroAllowed?: boolean
    dynamicAllowed?: boolean
    levels?: string[]

    [key: string]: unknown
}

export type OpenAIAPIFormat = 'chat' | 'responses'

export interface ModelAlias {
    name: string
    alias?: string
    priority?: number
    testModel?: string
    maxContextLength?: number
    thinking?: ModelThinking
    displayName?: string
    forceMapping?: boolean
    isCompat?: boolean
    supportConfigurationUpdate?: boolean
    apiFormat?: OpenAIAPIFormat
    useMaxCompletionTokens?: boolean
    image?: boolean
    inputModalities?: string[]
    outputModalities?: string[]

    [key: string]: unknown
}

export interface ApiKeyEntry {
    disabled?: boolean
    apiKey: string
    aliasRef?: string
    proxyUrl?: string
    headers?: Record<string, string>
    authIndex?: string
    weight?: number
    // Keep imported values available for repair, including malformed server data.
    connectionPool?: unknown
}

export interface CloakConfig {
    additionalFields?: Record<string, unknown>
    cacheUserId?: boolean | null
    mode?: string
    strictMode?: boolean
    sensitiveWords?: string[]
}

export interface CredentialOverrides {
    disableCooling?: boolean
    requestRetry?: number
}

export interface RequestScopedErrorRule {
    status?: number
    match?: string[]
    matchRegex?: string[]
    action?: string
}

export interface GeminiKeyConfig extends CredentialOverrides {
    requestScopedErrors?: RequestScopedErrorRule[]
    connectionPool?: unknown
    apiKey: string
    aliasRef?: string
    entryRef?: string
    authIndex?: string
    priority?: number
    weight?: number
    prefix?: string
    baseUrl?: string
    proxyUrl?: string
    models?: ModelAlias[]
    headers?: Record<string, string>
    excludedModels?: string[]
}

export interface ProviderKeyConfig extends CredentialOverrides {
    requestScopedErrors?: RequestScopedErrorRule[]
    connectionPool?: unknown
    apiKey: string
    aliasRef?: string
    entryRef?: string
    authIndex?: string
    priority?: number
    weight?: number
    prefix?: string
    baseUrl?: string
    websockets?: boolean
    httpToWebsockets?: boolean
    alphaSearch?: boolean
    interactions?: boolean
    openAPI?: boolean
    openAPILocation?: string
    disableCodexCloaking?: boolean
    rebuildMidSystemMessage?: boolean
    nativeToolSearch?: boolean | null
    proxyUrl?: string
    headers?: Record<string, string>
    models?: ModelAlias[]
    excludedModels?: string[]
    cloak?: CloakConfig
    fingerprintProfile?: string
}

export interface OpenAIProviderConfig extends CredentialOverrides {
    requestScopedErrors?: RequestScopedErrorRule[]
    name: string
    prefix?: string
    baseUrl: string
    apiKeyEntries: ApiKeyEntry[]
    connectionPool?: unknown
    headers?: Record<string, string>
    models?: ModelAlias[]
    priority?: number
    testModel?: string
    disabled?: boolean
    apiFormat?: OpenAIAPIFormat
    supportPromptCacheKey?: boolean
    authIndex?: string

    [key: string]: unknown
}

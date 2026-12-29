import type { ModelEntry } from '@/components/ui/modelInputListUtils'
import type {
    ApiKeyEntry,
    CredentialOverrides,
    GeminiKeyConfig,
    ProviderKeyConfig,
    RequestScopedErrorRule,
} from '@/types'
import type { OpenAIAPIFormat } from '@/types/provider'
import type { HeaderEntry } from '@/utils/headers'

export type { ModelEntry } from '@/components/ui/modelInputListUtils'

export interface OpenAIFormState extends CredentialOverrides {
    requestScopedErrors?: RequestScopedErrorRule[]
    name: string
    priority?: number
    prefix: string
    baseUrl: string
    headers: HeaderEntry[]
    authIndex?: string
    modelEntries: ModelEntry[]
    apiKeyEntries: (ApiKeyEntry & { originalProxyUrl?: string })[]
    connectionPool?: unknown
    disabled?: boolean
    apiFormat?: OpenAIAPIFormat
    supportPromptCacheKey?: boolean
}

export type GeminiFormState = Omit<GeminiKeyConfig, 'headers' | 'models'> & {
    originalProxyUrl?: string
    headers: HeaderEntry[]
    modelEntries: ModelEntry[]
    excludedText: string
}

export type ProviderFormState = Omit<ProviderKeyConfig, 'headers'> & {
    originalProxyUrl?: string
    originalNativeToolSearch?: boolean | null
    headers: HeaderEntry[]
    modelEntries: ModelEntry[]
    excludedText: string
}

export type VertexFormState = ProviderFormState

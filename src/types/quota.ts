/**
 * Quota management types.
 */

export type QuotaFreshness = 'fresh' | 'stale' | 'partial' | 'outdated'

export const ANTIGRAVITY_VERIFICATION_URL = 'https://accounts.google.com/signin/continue'

export interface AntigravityVerification {
    authIndex: string
    url?: typeof ANTIGRAVITY_VERIFICATION_URL
}

export interface QuotaObservation {
    at: string
    break?: boolean
    windows: Record<string, { remaining: number; reset_at_ms?: number }>
}

export interface QuotaCacheMetadata {
    history?: QuotaObservation[]
    queryIssue?: 'rate_limited' | 'access_denied' | 'unauthorized'
    missingGeminiWindows?: string[]
    fileName: string
    type: string
    backendGeneration: number
    backendStateRevision: number
    status: string
    freshness: QuotaFreshness
    source?: string
    observedAt?: string | null
    fetchedAt?: string | null
    lastSuccessAt?: string | null
    lastError?: string
    lastErrorAt?: string | null
    antigravityVerification?: AntigravityVerification
    retryAt?: string | null
    successfulEmpty: boolean
    lastRefreshAt?: string | null
    nextRefreshAt?: string | null
}

// Claude API payload types
export interface ClaudeExtraUsage {
    is_enabled: boolean | null
    monthly_limit: number | null
    used_credits: number | null
    utilization: number | null
    currency?: string
    spendLimitReached?: boolean
}

export interface ClaudeUsageLimit {
    kind?: string | null
    percent?: number | string | null
    resets_at?: string | null
    is_active?: boolean | null
    scope?: {
        model?: {
            display_name?: string | null
        } | null
    } | null
}

export interface ClaudeQuotaWindow {
    id: string
    label: string
    labelKey?: string
    usedPercent: number | null
    resetLabel: string
    resetAtMs?: number | null
    periodHours?: number | null
    dollarAmounts?: { remaining: number | null; used: number | null; limit: number | null }
}

export interface ClaudeResetGrant {
    id: string
    label: string
    resetsTotal: number
    resetsLeft: number
    startsAt: string | null
    endsAt: string | null
    paused: boolean
    usableNow: boolean
}

export type ClaudeResetGrants =
    | { state: 'missing' | 'invalid' }
    | {
          state: 'present'
          eligible: boolean
          grants: ClaudeResetGrant[]
          weeklyResetsAt: string | null
          cooldownUntil: string | null
      }

export interface ClaudeQuotaState {
    status: 'idle' | 'loading' | 'success' | 'error'
    windows: ClaudeQuotaWindow[]
    extraUsage?: ClaudeExtraUsage | null
    resetGrants?: ClaudeResetGrants
    planType?: string | null
    error?: string
    errorStatus?: number
}

// Quota state types
export interface AntigravityQuotaGroup {
    description?: string
    weeklyRestricted?: boolean
    id: string
    label: string
    windowLabel?: { period?: 'five_hour' | 'daily' | 'weekly' | 'monthly'; prefix?: string; window?: string }
    models: string[]
    remainingFraction: number
    resetTime?: string
    resetAtMs?: number | null
    periodHours?: number | null
}

export interface AntigravityQuotaState {
    status: 'idle' | 'loading' | 'success' | 'error'
    groups: AntigravityQuotaGroup[]
    serverTimeOffsetMs?: number | null
    planType?: string | null
    tierName?: string | null
    tierId?: string | null
    premium?: boolean | null
    error?: string
    errorStatus?: number
}

export interface GeminiCliQuotaBucketState {
    id: string
    label: string
    remainingFraction: number | null
    remainingAmount: number | null
    resetTime: string | undefined
    resetAtMs?: number | null
    tokenType: string | null
    modelIds?: string[]
}

export interface GeminiCliQuotaState {
    status: 'idle' | 'loading' | 'success' | 'error'
    buckets: GeminiCliQuotaBucketState[]
    tierLabel?: string | null
    tierId?: string | null
    creditBalance?: number | null
    error?: string
    errorStatus?: number
}

export interface CodexQuotaWindow {
    id: string
    label: string
    labelKey?: string
    labelParams?: Record<string, string | number>
    usedPercent: number | null
    resetLabel: string
    resetAtMs?: number | null
    periodHours?: number | null
}

export type CodexResetCreditCountSource = 'usage' | 'details'

export interface CodexResetCreditCountEvidence {
    source: CodexResetCreditCountSource
    field: 'snake_case' | 'camelCase'
    value: number
}

export type CodexResetCreditCountState =
    | { state: 'known'; value: number; evidence: CodexResetCreditCountEvidence[] }
    | { state: 'missing'; sources: CodexResetCreditCountSource[] }
    | { state: 'invalid'; sources: CodexResetCreditCountSource[] }
    | { state: 'conflict'; evidence: CodexResetCreditCountEvidence[] }

export type CodexResetCreditExpiryState = 'valid' | 'missing' | 'invalid' | 'expired'
export type CodexResetCreditDetailsState = 'present' | 'empty' | 'missing' | 'invalid' | 'error'

export interface CodexRateLimitResetCredit {
    id: string
    providerId?: string
    status: string
    grantedAt: string
    expiresAt: string | null
    expiryState: CodexResetCreditExpiryState
}

export interface CodexQuotaState {
    status: 'idle' | 'loading' | 'success' | 'error'
    windows: CodexQuotaWindow[]
    planType?: string | null
    subscriptionActiveUntil?: string | number | null
    subscriptionError?: string
    creditBalance?: string | null
    creditsUnlimited?: boolean
    rateLimitResetCreditsAvailableCount?: CodexResetCreditCountState
    rateLimitResetCreditsApplicableAvailableCount?: CodexResetCreditCountState
    rateLimitResetCredits?: CodexRateLimitResetCredit[]
    rateLimitResetCreditDetailsState?: CodexResetCreditDetailsState
    rateLimitResetCreditsError?: string
    error?: string
    errorStatus?: number
}

export interface GoogleUltraQuotaState {
    status: 'success'
    remainingPercentage: number
    resetAtMs: number | null
}

export interface CopilotQuotaState {
    status: 'success'
    percentRemaining: number | null
    remaining: number | null
    entitlement: number | null
    unlimited: boolean | null
}

export interface DevinQuotaWindow {
    id: 'daily' | 'weekly'
    remainingPercent: number | null
    resetAtMs: number | null
    periodHours: number
}

export interface DevinQuotaState {
    status: 'idle' | 'loading' | 'success' | 'error'
    windows: DevinQuotaWindow[]
    planType?: string | null
    planStart?: string | null
    planEnd?: string | null
    error?: string
    errorStatus?: number
}

export interface KimiQuotaRow {
    id: string
    label?: string
    labelKey?: string
    labelParams?: Record<string, string | number>
    used: number
    limit: number
    resetHint?: string
    resetAtMs?: number | null
    periodHours?: number | null
}

export interface KimiQuotaState {
    status: 'idle' | 'loading' | 'success' | 'error'
    rows: KimiQuotaRow[]
    error?: string
    errorStatus?: number
}

export interface MetaQuotaState {
    status: 'success'
    planName: string | null
    isSubscriptionActive: boolean | null
}

export type XaiBillingPeriodType = 'weekly' | 'monthly' | 'unknown'
export type XaiAmountUnit = 'credits' | 'currency_minor' | 'currency_major' | 'unknown'

export interface XaiProductUsageSummary {
    product: string
    usagePercent: number | null
}

export interface XaiQuotaAuxiliaryError {
    source: string
    code: string
    status?: number | null
}

export interface XaiBillingSummary {
    periodType: XaiBillingPeriodType
    usagePercent: number | null
    periodStart?: string | null
    periodEnd?: string | null
    resetAtMs?: number | null
    periodHours?: number | null
    productUsage: XaiProductUsageSummary[]
    used: number | null
    includedUsed: number | null
    monthlyLimit: number | null
    remaining: number | null
    onDemandEnabled: boolean | null
    onDemandCap: number | null
    onDemandUsed: number | null
    onDemandUsedPercent: number | null
    usedPercent: number | null
    prepaidBalance: number | null
    billingPeriodStart?: string | null
    billingPeriodEnd?: string | null
    amountUnit: XaiAmountUnit
    currency: string | null
    source: string | null
    valueSource: Record<string, string>
    auxiliaryErrors: XaiQuotaAuxiliaryError[]
}

export interface XaiQuotaState {
    status: 'idle' | 'loading' | 'success' | 'error'
    billing: XaiBillingSummary | null
    planType?: string | null
    planCode?: string | null
    planName?: string | null
    planTier?: string | null
    error?: string
    errorStatus?: number
}

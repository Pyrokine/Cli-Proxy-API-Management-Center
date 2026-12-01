/**
 * Bridge between QuotaStore and CredentialCard — reads cached quota data
 * for a given auth file and converts it to QuotaItem[] for display.
 */

import type {QuotaItem} from '@/components/credentials/CredentialCard'
import i18n from '@/i18n'
import {useQuotaStore} from '@/stores/useQuotaStore'
import type {
    AntigravityQuotaState,
    AntigravityVerification,
    ClaudeQuotaState,
    ClaudeResetGrants,
    CodexQuotaState,
    CodexRateLimitResetCredit,
    CodexResetCreditCountState,
    CodexResetCreditDetailsState,
    CopilotQuotaState,
    DevinQuotaState,
    GeminiCliQuotaState,
    KimiQuotaState,
    QuotaCacheMetadata,
    QuotaFreshness,
    XaiAmountUnit,
    XaiQuotaState,
} from '@/types'
import {quotaCredentialKey} from '@/utils/quota/credentialKey'
import {formatQuotaResetTime} from '@/utils/quota/formatters'
import {resolveResetMs} from '@/utils/quota/resetInstants'
import {useMemo} from 'react'

function fromAntigravity(state: AntigravityQuotaState): QuotaItem[] {
    if (state.status !== 'success') {
        return []
    }
    return state.groups.map((g) => {
        const labels = g.windowLabel
        let prefix   = labels?.prefix
        switch (prefix?.toLowerCase().replace(/\s+/g, ' ')) {
            case 'gemini models':
                prefix = i18n.t('antigravity_quota.group_gemini_models')
                break
            case 'claude and gpt models':
                prefix = i18n.t('antigravity_quota.group_claude_gpt_models')
                break
        }
        return {
            id: g.id,
            model: labels ?
                   [prefix, labels.period ? i18n.t(`credentials.quota_window_${labels.period}`) : labels.window]
                       .filter(Boolean).join(' · ') :
                   g.label,
            detail: g.weeklyRestricted ? [g.description, i18n.t('antigravity_quota.weekly_group_exhausted')]
                .filter(Boolean).join(' · ') : g.description,
            percent: Math.round(g.remainingFraction * 100),
            resetLabel: g.resetTime ? formatQuotaResetTime(g.resetTime) : undefined,
            resetAtMs: g.resetAtMs,
            periodHours: g.periodHours,
            liveCountdown: true,
            serverTimeOffsetMs: state.serverTimeOffsetMs,
        }
    })
}

function fromUsedQuotaWindows(
    state: Pick<ClaudeQuotaState, 'status' | 'windows' | 'extraUsage'> | Pick<CodexQuotaState, 'status' | 'windows'>,
): QuotaItem[] {
    if (state.status !== 'success') {
        return []
    }
    const items: QuotaItem[] = state.windows
                                    .filter((window) => window.usedPercent !== null || 'dollarAmounts' in window)
                                    .map((window) => {
                                        const amounts = 'dollarAmounts' in window ? window.dollarAmounts : undefined
                                        const money   = new Intl.NumberFormat(
                                            i18n.language,
                                            { style: 'currency', currency: 'USD' },
                                        )
                                        const detail  = amounts ? [
                                            amounts.remaining !== null ?
                                            i18n.t(
                                                'claude_quota.dollar_balance_remaining',
                                                { amount: money.format(amounts.remaining) },
                                            ) : '',
                                            amounts.used !== null || amounts.limit !== null ?
                                            i18n.t('claude_quota.usage_spent_limit', {
                                                spent: amounts.used === null ? '–' : money.format(amounts.used),
                                                limit: amounts.limit === null ? '–' : money.format(amounts.limit),
                                            }) :
                                            '',
                                        ].filter(Boolean).join(' · ') : undefined
                                        return {
                                            id: window.id,
                                            model: 'labelKey' in window && window.labelKey ?
                                                   i18n.t(window.labelKey) :
                                                   window.label,
                                            percent: amounts || window.usedPercent === null ?
                                                     null :
                                                     Math.max(0, 100 - window.usedPercent),
                                            detail,
                                            resetLabel: window.resetLabel || undefined,
                                            resetAtMs: window.resetAtMs,
                                            periodHours: window.periodHours,
                                        }
                                    })
    if ('extraUsage' in state && state.extraUsage) {
        const extra   = state.extraUsage
        const money   = new Intl.NumberFormat(i18n.language, { style: 'currency', currency: extra.currency ?? 'USD' })
        const divisor = 10 ** (money.resolvedOptions().maximumFractionDigits ?? 2)
        const detail  = [
            i18n.t(extra.is_enabled === true ? 'common.enabled' : extra.is_enabled === false ? 'common.disabled' :
                                                                  'claude_quota.plan_unknown'),
            extra.used_credits !== null || extra.monthly_limit !== null ? i18n.t('claude_quota.usage_spent_limit', {
                spent: extra.used_credits === null ? '–' : money.format(extra.used_credits / divisor),
                limit: extra.monthly_limit === null ? '–' : money.format(extra.monthly_limit / divisor),
            }) : '',
            extra.spendLimitReached ? i18n.t('claude_quota.extra_usage_spend_limit_reached') : '',
        ].filter(Boolean).join(' · ')
        items.push({
                       id: 'extra-usage',
                       model: i18n.t('claude_quota.extra_usage_label'),
                       percent: extra.is_enabled && extra.utilization !== null ?
                                Math.max(0, Math.min(100, 100 - extra.utilization)) : null,
                       detail,
                       showReset: false,
                   })
    }
    return items
}

function fromCopilot(state: CopilotQuotaState, language: string): QuotaItem[] {
    const format  = new Intl.NumberFormat(language)
    const unknown = i18n.t('copilot_quota.unknown')
    return [
        {
            id: 'copilot-premium',
            model: i18n.t('copilot_quota.premium'),
            percent: state.unlimited === true ? null : state.percentRemaining,
            detail: state.unlimited === true ? i18n.t('copilot_quota.unlimited') :
                    state.remaining === null && state.entitlement === null ?
                    state.percentRemaining === null ? unknown : undefined :
                    `${state.remaining === null ? unknown : format.format(state.remaining)} / ${
                        state.entitlement === null ? unknown : format.format(state.entitlement)}`,
            showReset: false,
        },
    ]
}

export function buildDevinQuotaItems(state: DevinQuotaState): QuotaItem[] {
    if (state.status !== 'success') {
        return []
    }
    return state.windows.flatMap((window) => {
        if (window.remainingPercent === null) {
            return []
        }
        return [
            {
                id: `devin-${window.id}`,
                model: i18n.t(`devin_quota.${window.id}_limit`, {
                    defaultValue: window.id === 'daily' ? 'Daily limit' : 'Weekly limit',
                }),
                percent: Math.round(window.remainingPercent),
                resetAtMs: window.resetAtMs,
                periodHours: window.periodHours,
            },
        ]
    })
}

function fromGeminiCli(state: GeminiCliQuotaState): QuotaItem[] {
    if (state.status !== 'success') {
        return []
    }
    return state.buckets
                .filter((b) => b.remainingFraction !== null)
                .map((b) => ({
                    id: b.id,
                    model: b.label,
                    percent: Math.round((b.remainingFraction ?? 0) * 100),
                    resetLabel: b.resetTime ? formatQuotaResetTime(b.resetTime) : undefined,
                    resetAtMs: b.resetAtMs,
                }))
}

function fromKimi(state: KimiQuotaState): QuotaItem[] {
    if (state.status !== 'success') {
        return []
    }
    return state.rows
                .filter((r) => r.limit > 0)
                .map((r) => ({
                    id: r.id,
                    model: r.labelKey ? i18n.t(r.labelKey, r.labelParams ?? {}) : (r.label ?? r.id),
                    percent: Math.round(Math.max(0, ((r.limit - r.used) / r.limit) * 100)),
                    resetLabel: r.resetAtMs == null ? r.resetHint || undefined : undefined,
                    resetAtMs: r.resetAtMs,
                    periodHours: r.periodHours,
                }))
}

function formatXaiAmount(
    value: number | null | undefined,
    amountUnit: XaiAmountUnit,
    currency: string | null
): string | null {
    if (value == null || amountUnit === 'unknown' || (amountUnit !== 'credits' && !currency)) {
        return null
    }
    const amount = amountUnit === 'currency_minor' ? value / 100 : value
    if ((amountUnit === 'currency_minor' || amountUnit === 'currency_major') && currency) {
        try {
            return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amount)
        } catch {
            return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(amount)} ${currency}`
        }
    }
    const formatted = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(amount)
    return amountUnit === 'credits'
        ? i18n.t('xai_quota.amount_credits', { amount: formatted, defaultValue: '{{amount}} credits' })
        : formatted
}

export function buildXaiQuotaItems(state: XaiQuotaState): QuotaItem[] {
    if (state.status !== 'success' || !state.billing) {
        return []
    }

    const items: QuotaItem[] = []
    if (state.billing.periodType === 'weekly') {
        const weeklyUsed = state.billing.usagePercent === null ? null : Math.max(0, state.billing.usagePercent)
        const weeklyRemaining = weeklyUsed === null ? null : Math.max(0, 100 - weeklyUsed)
        if (weeklyRemaining !== null || state.billing.periodEnd || state.billing.productUsage.length > 0) {
            items.push({
                id: 'xai-weekly',
                model: i18n.t('xai_quota.weekly_limit', { defaultValue: 'Weekly limit' }),
                percent: weeklyRemaining === null ? null : Math.round(weeklyRemaining),
                detail:
                    weeklyUsed === null
                        ? i18n.t('xai_quota.usage_unavailable', { defaultValue: 'Usage unavailable' })
                        : i18n.t('xai_quota.used_percent', {
                              percent: Math.round(weeklyUsed),
                              defaultValue: '{{percent}}% used',
                          }),
                resetLabel: state.billing.periodEnd ? formatQuotaResetTime(state.billing.periodEnd) : undefined,
                resetAtMs: state.billing.resetAtMs ?? resolveResetMs([state.billing.periodEnd]),
                periodHours: state.billing.periodHours,
            })
        }
    }
    for (const [index, usage] of state.billing.productUsage.entries()) {
        const used = usage.usagePercent
        items.push({
            id: `xai-product-${index}-${usage.product}`,
            model: i18n.t('xai_quota.product_usage', {
                product: usage.product,
                defaultValue: 'Shared usage · {{product}}',
            }),
            // Product figures are observations, not independent remaining balances.
            percent: null,
            showReset: false,
            detail:
                used === null
                    ? i18n.t('xai_quota.usage_unavailable', { defaultValue: 'Usage unavailable' })
                    : i18n.t('xai_quota.used_percent', {
                          percent: Math.round(Math.max(0, Math.min(100, used))),
                          defaultValue: '{{percent}}% used',
                      }),
        })
    }

    const { usedPercent, monthlyLimit, used, billingPeriodEnd } = state.billing
    const hasMonthlyData = [usedPercent, monthlyLimit, used].some(value => value !== null) || Boolean(billingPeriodEnd)
    const limit = formatXaiAmount(state.billing.monthlyLimit, state.billing.amountUnit, state.billing.currency)
    const remaining = formatXaiAmount(state.billing.remaining, state.billing.amountUnit, state.billing.currency)
    const monthlyBalance = remaining !== null && limit !== null ? `${remaining} / ${limit}` : undefined
    const monthlyItem: QuotaItem = {
        id: 'xai-monthly-credits',
        model:
            state.billing.amountUnit === 'credits'
                ? i18n.t('xai_quota.monthly_credits')
                : i18n.t('xai_quota.monthly_usage'),
        percent: state.billing.usedPercent === null ? null : Math.round(Math.max(0, 100 - state.billing.usedPercent)),
        detail: usedPercent === null ? i18n.t('xai_quota.usage_unavailable') : monthlyBalance,
        resetLabel: state.billing.billingPeriodEnd ? formatQuotaResetTime(state.billing.billingPeriodEnd) : undefined,
        resetAtMs: resolveResetMs([state.billing.billingPeriodEnd]),
    }
    const monthlyItems =
        hasMonthlyData && !(monthlyLimit === 0 && used === 0 && items.some(item => item.id === 'xai-weekly'))
            ? [monthlyItem]
            : []

    if (state.billing.onDemandEnabled === false || state.billing.onDemandCap === 0) {
        monthlyItem.detail =
            [monthlyItem.detail, i18n.t('xai_quota.pay_as_you_go_disabled', { defaultValue: 'Pay-as-you-go disabled' })]
                .filter(Boolean)
                .join(' · ') || undefined
        return [...items, ...monthlyItems]
    }
    if (
        state.billing.onDemandCap === null ||
        state.billing.onDemandCap <= 0 ||
        state.billing.onDemandUsedPercent === null
    ) {
        return [...items, ...monthlyItems]
    }

    const onDemandCap = formatXaiAmount(state.billing.onDemandCap, state.billing.amountUnit, state.billing.currency)
    const onDemandRemaining = formatXaiAmount(
        state.billing.onDemandUsed === null
            ? null
            : Math.max(0, state.billing.onDemandCap - state.billing.onDemandUsed),
        state.billing.amountUnit,
        state.billing.currency
    )

    return [
        ...items,
        {
            id: 'xai-pay-as-you-go',
            model: i18n.t('xai_quota.pay_as_you_go_label', { defaultValue: 'Pay as you go' }),
            percent: Math.round(Math.max(0, 100 - state.billing.onDemandUsedPercent)),
            detail:
                onDemandRemaining !== null && onDemandCap !== null
                    ? `${onDemandRemaining} / ${onDemandCap}`
                    : undefined,
        },
        ...monthlyItems,
    ]
}

export function quotaErrorForDisplay(metadata: QuotaCacheMetadata | undefined): string | undefined {
    return metadata?.freshness === 'fresh' ? undefined : metadata?.lastError
}

export function antigravityVerificationForDisplay(
    metadata: QuotaCacheMetadata | undefined,
    authIndex: string | number | null | undefined,
): AntigravityVerification | undefined {
    const verification = metadata?.antigravityVerification
    return verification?.authIndex === String(authIndex ?? '').trim() ? verification : undefined
}

interface CredentialQuotaResult {
    items?: QuotaItem[]
    lastError?: string
    antigravityVerification?: AntigravityVerification
    loading?: boolean
    freshness?: QuotaFreshness
    observedAt?: string | null
    successfulEmpty?: boolean
    planType?: string | null
    prepaidBalance?: string | null
    metaSubscriptionActive?: boolean | null
    premium?: boolean | null
    subscriptionActiveUntil?: string | number | null
    subscriptionError?: string
    creditBalance?: string | null
    creditsUnlimited?: boolean
    claudeResetGrants?: ClaudeResetGrants
    manualResetCount?: CodexResetCreditCountState
    applicableManualResetCount?: CodexResetCreditCountState
    resetCreditExpiries?: CodexRateLimitResetCredit[]
    resetCreditDetailsState?: CodexResetCreditDetailsState
    resetCreditExpiriesError?: string
}

/**
 * Returns quota state for a given provider and auth file name by checking all quota stores.
 * Includes items on success, error message on failure, and loading flag.
 */
export function useCredentialQuota(
    provider: string | undefined,
    fileName: string,
    authIndex?: string | number | null,
): CredentialQuotaResult {
    const key         = quotaCredentialKey(provider, fileName, authIndex)
    const metadata    = useQuotaStore((s) => s.quotaMetadata[key])
    const antigravity = useQuotaStore((s) => s.antigravityQuota[key])
    const claude      = useQuotaStore((s) => s.claudeQuota[key])
    const codex       = useQuotaStore((s) => s.codexQuota[key])
    const copilot     = useQuotaStore((s) => s.copilotQuota[key])
    const devin       = useQuotaStore((s) => s.devinQuota[key])
    const geminiCli   = useQuotaStore((s) => s.geminiCliQuota[key])
    const kimi        = useQuotaStore((s) => s.kimiQuota[key])
    const meta        = useQuotaStore((s) => s.metaQuota[key])
    const xai         = useQuotaStore((s) => s.xaiQuota[key])

    const language = i18n.language
    return useMemo(() => {
        const states                        = [antigravity, claude, codex, copilot, devin, geminiCli, kimi, meta, xai]
        const active                        = states.find((state) => state != null)
        const result: CredentialQuotaResult = {
            lastError: quotaErrorForDisplay(metadata),
            antigravityVerification: antigravityVerificationForDisplay(metadata, authIndex),
            loading: metadata?.status === 'loading' || (!metadata && active?.status === 'loading'),
            freshness: metadata?.freshness,
            observedAt: metadata?.observedAt,
            successfulEmpty: metadata?.successfulEmpty,
        }

        if (!metadata && active?.status === 'error') {
            result.lastError = active.error || 'Unknown error'
        }
        if (antigravity?.status === 'success') {
            return {
                ...result,
                items: fromAntigravity(antigravity),
                planType: antigravity.planType,
                premium: antigravity.premium,
            }
        }
        if (claude?.status === 'success') {
            return {
                ...result,
                items: fromUsedQuotaWindows(claude),
                planType: claude.planType,
                claudeResetGrants: claude.resetGrants,
            }
        }
        if (codex?.status === 'success') {
            return {
                ...result,
                items: fromUsedQuotaWindows(codex),
                planType: codex.planType,
                subscriptionActiveUntil: codex.subscriptionActiveUntil,
                subscriptionError: codex.subscriptionError,
                creditBalance: codex.creditBalance,
                creditsUnlimited: codex.creditsUnlimited,
                manualResetCount: codex.rateLimitResetCreditsAvailableCount,
                applicableManualResetCount: codex.rateLimitResetCreditsApplicableAvailableCount,
                resetCreditExpiries: codex.rateLimitResetCredits,
                resetCreditDetailsState: codex.rateLimitResetCreditDetailsState,
                resetCreditExpiriesError: codex.rateLimitResetCreditsError,
            }
        }
        if (copilot?.status === 'success') {
            return { ...result, items: fromCopilot(copilot, language) }
        }
        if (devin?.status === 'success') {
            return {
                ...result,
                items: buildDevinQuotaItems(devin),
                planType: devin.planType,
                subscriptionActiveUntil: devin.planEnd,
            }
        }
        if (geminiCli?.status === 'success') {
            return { ...result, items: fromGeminiCli(geminiCli), planType: geminiCli.tierLabel }
        }
        if (kimi?.status === 'success') {
            return { ...result, items: fromKimi(kimi) }
        }
        if (meta?.status === 'success') {
            return {
                ...result,
                planType: meta.isSubscriptionActive === false ? null : meta.planName,
                metaSubscriptionActive: meta.isSubscriptionActive,
            }
        }
        if (xai?.status === 'success') {
            const billing = xai.billing
            return {
                ...result,
                items: buildXaiQuotaItems(xai),
                planType: xai.planType,
                prepaidBalance: billing && billing.prepaidBalance !== null && billing.prepaidBalance > 0 ?
                                formatXaiAmount(billing.prepaidBalance, billing.amountUnit, billing.currency) :
                                null,
            }
        }

        return metadata || active ? result : {}
    }, [metadata, antigravity, authIndex, claude, codex, copilot, devin, geminiCli, kimi, language, meta, xai])
}

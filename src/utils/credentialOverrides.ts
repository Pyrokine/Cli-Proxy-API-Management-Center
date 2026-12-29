import type { RequestScopedErrorRule } from '@/types'

export const getCredentialRetryValidationKey = (value: number | undefined) =>
    value !== undefined && !Number.isSafeInteger(value) ? 'auth_files.request_retry_invalid' : undefined

export const REQUEST_SCOPED_ERROR_ACTIONS = ['stop', 'stop-and-cooldown', 'continue', 'continue-and-cooldown'] as const

type ErrorRuleOrigin = {
    rule?: RequestScopedErrorRule
    match?: boolean[]
    matchRegex?: boolean[]
}

const errorRuleOrigins = new WeakMap<RequestScopedErrorRule, ErrorRuleOrigin>()

export const readRequestScopedErrorRule = (rule: RequestScopedErrorRule): RequestScopedErrorRule => {
    errorRuleOrigins.set(rule, {
        rule,
        match: rule.match?.map(value => value.length === 0),
        matchRegex: rule.matchRegex?.map(value => value.length === 0),
    })
    return rule
}

export const updateRequestScopedErrorRule = (
    rule: RequestScopedErrorRule,
    patch: Partial<RequestScopedErrorRule>,
    conditionIndices?: number[]
): RequestScopedErrorRule => {
    const origin = errorRuleOrigins.get(rule) ?? {}
    const updated = { ...rule, ...patch }
    const nextOrigin = { ...origin }
    for (const field of ['match', 'matchRegex'] as const) {
        if (patch[field] !== undefined) {
            nextOrigin[field] = patch[field]?.map(
                (_, index) => origin[field]?.[conditionIndices?.[index] ?? index] ?? false
            )
        }
    }
    errorRuleOrigins.set(updated, nextOrigin)
    return updated
}

function validErrorPatterns(rule: RequestScopedErrorRule, previous?: RequestScopedErrorRule, origin?: ErrorRuleOrigin) {
    const fields = ['match', 'matchRegex'] as const
    const hasPattern = fields.some(field => rule[field]?.some(value => value.length > 0))
    const unchanged =
        previous && fields.every(field => JSON.stringify(rule[field] ?? []) === JSON.stringify(previous[field] ?? []))
    if (!hasPattern && !unchanged) {
        return false
    }
    return fields.every(field =>
        (rule[field] ?? []).every((value, index) => {
            if (value.length) {
                return true
            }
            return previous && (origin ? origin[field]?.[index] : previous[field]?.[index] === '')
        })
    )
}

export const getRequestScopedErrorsValidationKey = (
    rules?: RequestScopedErrorRule[],
    original?: RequestScopedErrorRule[]
): string | undefined => {
    if (!rules) {
        return undefined
    }
    for (const [index, rule] of rules.entries()) {
        const origin = errorRuleOrigins.get(rule)
        const baseline = original ?? (origin?.rule ? [origin.rule] : undefined)
        if (baseline?.some(previous => JSON.stringify(previous) === JSON.stringify(rule))) {
            continue
        }
        const previous = origin
            ? baseline?.find(entry => origin.rule && JSON.stringify(entry) === JSON.stringify(origin.rule))
            : original?.[index]
        if (!Number.isSafeInteger(rule.status) || (rule.status ?? 0) <= 0) {
            return 'ai_providers.error_rules_invalid_status'
        }
        const normalizedAction = typeof rule.action === 'string' ? rule.action.trim().toLowerCase() : ''
        if (!REQUEST_SCOPED_ERROR_ACTIONS.some(action => action === normalizedAction)) {
            return 'ai_providers.error_rules_invalid_action'
        }
        if (!validErrorPatterns(rule, previous, origin)) {
            return 'ai_providers.error_rules_invalid_match'
        }
    }
    return undefined
}

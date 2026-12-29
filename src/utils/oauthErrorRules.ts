import type { RequestScopedErrorRule } from '@/types'
import {
    isAlias,
    isMap,
    isNode,
    isScalar,
    isSeq,
    parseDocument,
    type Scalar,
    stringify,
    visit,
    type YAMLMap,
} from 'yaml'
import { getRequestScopedErrorsValidationKey } from './credentialOverrides'

export const OAUTH_ERROR_RULES_KEY = 'oauth-request-scoped-errors'
const CONDITION_KEYS = [
    ['match', 'match'],
    ['match-regexr', 'matchRegex'],
] as const
const VALIDATION = 'config_management.visual.validation'
type YamlDocument = ReturnType<typeof parseDocument>

type OAuthErrorRuleRow = { node: YAMLMap; rule: RequestScopedErrorRule }
type OAuthErrorRuleGroup = { node: unknown; rows?: OAuthErrorRuleRow[]; unsupportedRow?: number }

export type OAuthErrorRuleIssue = {
    code: 'oauth_rules_shape' | 'oauth_error_rules_invalid'
    key: string
    channel?: string
    number?: number
}

// Go reads match scalars as strings. Keep their spelling without changing the types of shared anchors.
export function keepOAuthErrorRuleScalars(doc: YamlDocument, root: unknown) {
    const literals = new Set<Scalar>()
    const visited = new Set<unknown>()
    const collect = (node: unknown) => {
        if (!isNode(node) || visited.has(node)) {
            return
        }
        visited.add(node)
        visit(node, {
            Alias: (_, alias) => {
                collect(alias.resolve(doc))
            },
            Scalar: (_, scalar) => {
                if (scalar.type === 'PLAIN' && scalar.source && typeof scalar.value !== 'string') {
                    literals.add(scalar)
                }
            },
        })
    }
    collect(root)
    if (!literals.size) {
        return
    }
    doc.schema.tags = doc.schema.tags.map(tag => {
        const write = tag.stringify
        if (!write) {
            return tag
        }
        return {
            ...tag,
            stringify: (node, ...args) => (isScalar(node) && literals.has(node) ? node.source! : write(node, ...args)),
        }
    })
}

function parseRules(text: string) {
    const doc = parseDocument(text, { intAsBigInt: true })
    keepOAuthErrorRuleScalars(doc, doc.contents)
    return doc
}

function readTerms(list: unknown): string[] | undefined {
    if (!isSeq(list) || list.tag) {
        return undefined
    }
    const terms: string[] = []
    for (const term of list.items) {
        if (!isScalar(term) || term.tag || term.value === null) {
            return
        }
        terms.push(typeof term.value === 'string' ? term.value : (term.source ?? String(term.value)))
    }
    return terms
}

function ruleStatus(status: unknown): number | undefined {
    if (!isScalar(status) || status.tag) {
        return undefined
    }
    if (typeof status.value === 'number') {
        return status.value
    }
    if (typeof status.value !== 'bigint' || /^[+-]?0[0-7]+$/.test(status.source ?? '')) {
        return undefined
    }
    const value = Number(status.value)
    return Number.isSafeInteger(value) ? value : undefined
}

function readRule(node: unknown): OAuthErrorRuleRow | undefined {
    if (!isMap(node) || node.tag || node.items.some(({ key }) => !isScalar(key) || key.value === '<<')) {
        return
    }
    let shared = false
    visit(node, {
        Node: (_, child) => {
            if (isAlias(child) || child.anchor) {
                shared = true
                return visit.BREAK
            }
            return undefined
        },
    })
    if (shared) {
        return
    }

    const rule: RequestScopedErrorRule = {}
    const status = node.get('status', true)
    if (status !== undefined) {
        const value = ruleStatus(status)
        if (value === undefined) {
            return
        }
        rule.status = value
    }
    const action = node.get('action', true)
    if (action !== undefined) {
        if (!isScalar(action) || action.tag || typeof action.value !== 'string') {
            return
        }
        rule.action = action.value
    }
    for (const [key, field] of CONDITION_KEYS) {
        const list = node.get(key, true)
        if (list !== undefined) {
            const terms = readTerms(list)
            if (!terms) {
                return
            }
            rule[field] = terms
        }
    }
    return { node, rule }
}

export function readOAuthErrorRuleGroups(doc: YamlDocument): Map<string, OAuthErrorRuleGroup> | undefined {
    const root = doc.contents
    if (doc.errors.length || isAlias(root)) {
        return
    }
    if (root?.anchor || root?.tag) {
        return
    }
    const groups = new Map<string, OAuthErrorRuleGroup>()
    if (!root || (isScalar(root) && root.value === null)) {
        return groups
    }
    if (!isMap(root)) {
        return
    }
    const channels = new Set<string>()
    for (const { key, value } of root.items) {
        if (!isScalar(key) || typeof key.value !== 'string') {
            return
        }
        if (key.anchor || key.tag || key.value === '<<') {
            return
        }
        const channel = key.value.trim().toLowerCase()
        if (!channel || channels.has(channel)) {
            return
        }
        channels.add(channel)
        const group: OAuthErrorRuleGroup = { node: value }
        groups.set(key.value, group)
        if (isSeq(value) && !value.anchor && !value.tag) {
            const rows = value.items.map(readRule)
            const invalid = rows.indexOf(undefined)
            if (invalid === -1) {
                group.rows = rows as OAuthErrorRuleRow[]
            } else {
                group.unsupportedRow = invalid + 1
            }
        }
    }
    return groups
}

function ruleProblem(rule: RequestScopedErrorRule, original?: RequestScopedErrorRule) {
    const match = [...(rule.match ?? []), ...(rule.matchRegex ?? [])]
    const missing =
        !match.some(term => term.trim()) ||
        CONDITION_KEYS.some(([, field]) =>
            rule[field]?.some((term, i) => !term.trim() && original?.[field]?.[i] !== term)
        )
    const key = getRequestScopedErrorsValidationKey([rule], original ? [original] : undefined)
    return key === 'ai_providers.error_rules_invalid_match' || (!key && missing)
        ? `${VALIDATION}.oauth_error_rules_match`
        : key
}

export function getOAuthErrorRuleIssues(text: string, baseline?: string): OAuthErrorRuleIssue[] {
    if (text === baseline) {
        return []
    }
    const before = parseRules(baseline ?? '')
    const after = parseRules(text)
    const previous = readOAuthErrorRuleGroups(before)
    const current = readOAuthErrorRuleGroups(after)
    const shape: OAuthErrorRuleIssue = { code: 'oauth_rules_shape', key: `${VALIDATION}.oauth_rules_shape` }
    if (!current || !previous) {
        return [shape]
    }
    const issues: OAuthErrorRuleIssue[] = []
    const signature = (node: unknown, doc: YamlDocument) =>
        stringify(node, { schema: doc.schema, verifyAliasOrder: false })
    for (const channel of new Set([...current.keys(), ...previous.keys()])) {
        const oldGroup = previous.get(channel)
        const group = current.get(channel)
        const sourceOnly = [oldGroup, group].some(entry => entry && !entry.rows)
        if (sourceOnly) {
            if (signature(oldGroup?.node, before) !== signature(group?.node, after)) {
                issues.push({
                    ...shape,
                    key: `${VALIDATION}.oauth_error_rules_source_only`,
                    channel,
                    number: group?.unsupportedRow ?? oldGroup?.unsupportedRow,
                })
            }
            continue
        }
        const oldRows = oldGroup?.rows ?? []
        const unmatched = oldRows.map(({ node }) => signature(node, before))
        const changed = (group?.rows ?? []).flatMap((row, index) => {
            const prior = unmatched.indexOf(signature(row.node, after))
            if (prior < 0) {
                return [{ rule: row.rule, number: index + 1 }]
            }
            unmatched[prior] = ''
            return []
        })
        const originals = oldRows.filter((_, index) => unmatched[index] !== '')
        for (const [index, { rule, number }] of changed.entries()) {
            // Consume identical rows before assigning the remaining source positions within this group.
            const original = originals.length === changed.length ? originals[index]?.rule : undefined
            const problem = ruleProblem(rule, original)
            if (problem) {
                issues.push({ code: 'oauth_error_rules_invalid', key: problem, channel, number })
            }
        }
    }
    return issues
}

export class OAuthErrorRulesDraftError extends Error {
    constructor(readonly issue: OAuthErrorRuleIssue) {
        super([OAUTH_ERROR_RULES_KEY, issue.channel, issue.number].filter(value => value !== undefined).join(': '))
    }
}

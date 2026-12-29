import type { VisualConfigValidationErrorCode } from '@/types/visualConfig'
import { isRecord } from '@/utils/helpers'
import type { TFunction } from 'i18next'
import { parse as parseYaml } from 'yaml'

type AliasField = 'name' | 'alias' | 'display-name' | 'fork' | 'force-mapping'

type OAuthAliasIssue = {
    key: VisualConfigValidationErrorCode
    channel?: string
    row?: number
    fields?: AliasField[]
}

const modelKey = (name: string) =>
    name
        .trim()
        .replace(/^models\//, '')
        .trim()
        .toLowerCase()

export function formatOAuthModelAliasIssue(t: TFunction, issue: OAuthAliasIssue): string {
    const reason = t(`config_management.visual.validation.${issue.key}`)
    if (issue.channel === undefined) {
        return reason
    }
    return issue.row === undefined
        ? `${issue.channel}: ${reason}`
        : t('config_management.visual.validation.oauth_error_rules_row', {
              channel: issue.channel,
              number: issue.row,
              reason,
          })
}

export function getOAuthModelAliasError(text: string): VisualConfigValidationErrorCode | undefined {
    if (!text.trim()) {
        return undefined
    }
    let value: unknown
    try {
        value = parseYaml(text, { merge: true })
    } catch {
        return 'oauth_alias_invalid'
    }
    return getOAuthModelAliasIssues(value)[0]?.key
}

function checkAliasCycles(
    edges: Map<string, { name: string; row: number }>,
    channel: string,
    issues: OAuthAliasIssue[]
) {
    const resolved = new Set<string>()
    for (const alias of edges.keys()) {
        const path = new Set<string>()
        let current = alias
        for (let edge = edges.get(current); edge && !resolved.has(current); edge = edges.get(current)) {
            if (path.has(current)) {
                const start = current
                do {
                    const member = edges.get(current)!
                    issues.push({ key: 'oauth_alias_cycle', channel, row: member.row, fields: ['name', 'alias'] })
                    current = member.name
                } while (current !== start)
                break
            }
            path.add(current)
            current = edge.name
        }
        path.forEach(node => resolved.add(node))
    }
}

export function getOAuthModelAliasIssues(value: unknown): OAuthAliasIssue[] {
    if (value === null) {
        return []
    }
    if (!isRecord(value)) {
        return [{ key: 'oauth_alias_invalid' }]
    }
    const issues: OAuthAliasIssue[] = []
    const channels = new Set<string>()
    for (const [channel, rows] of Object.entries(value)) {
        const channelKey = channel.trim().toLowerCase()
        if (!channelKey || channels.has(channelKey) || !Array.isArray(rows)) {
            issues.push({ key: 'oauth_alias_invalid', channel })
            continue
        }
        channels.add(channelKey)
        const edges = new Map<string, { name: string; row: number }>()
        rows.forEach((entry: unknown, index) => {
            const row = index + 1
            if (!isRecord(entry)) {
                issues.push({ key: 'oauth_alias_invalid', channel, row })
                return
            }
            const item = entry
            const name = typeof item.name === 'string' ? modelKey(item.name) : ''
            const alias = typeof item.alias === 'string' ? modelKey(item.alias) : ''
            const fields = (['name', 'alias'] as const).filter(field => !(field === 'name' ? name : alias))
            if (fields.length) {
                issues.push({ key: 'oauth_alias_empty', channel, row, fields })
                return
            }
            const invalidFields = (['fork', 'force-mapping', 'display-name'] as const).filter(
                field =>
                    item[field] !== undefined &&
                    typeof item[field] !== (field === 'display-name' ? 'string' : 'boolean')
            )
            if (invalidFields.length) {
                issues.push({ key: 'oauth_alias_invalid', channel, row, fields: invalidFields })
                return
            }
            if (name === alias || edges.has(alias)) {
                issues.push({
                    key: name === alias ? 'oauth_alias_self' : 'oauth_alias_conflict',
                    channel,
                    row,
                    fields: ['alias'],
                })
                return
            }
            edges.set(alias, { name, row })
        })
        checkAliasCycles(edges, channel, issues)
    }
    return issues
}

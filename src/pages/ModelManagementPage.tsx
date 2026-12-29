import { type DataStatusValue } from '@/components/common/DataStatusCard'
import { Sheet, type SheetColumn } from '@/components/common/Sheet'
import { RoutingPreview } from '@/components/config/RoutingPreview'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Select } from '@/components/ui/Select'
import { ToggleSwitch } from '@/components/ui/ToggleSwitch'
import { CostRecalculationCard } from '@/components/usage/CostRecalculationCard'
import { CostRecalculationReview } from '@/components/usage/CostRecalculationReview'
import { SpeedObservations } from '@/components/usage/SpeedObservations'
import { apiClient } from '@/services/api/client'
import {
    type CostReview,
    type ModelBillingPrice,
    type ModelCatalogApplyDecision,
    type ModelCatalogDefaultUpdateChange,
    type ModelCatalogDefaultUpdatePreview,
    type ModelCatalogMeta,
    type ModelCatalogPatchRequest,
    type ModelCatalogPrice,
    type ModelCatalogResponse,
    type ModelCatalogRow,
    type ModelCatalogSpeedRate,
    modelsApi,
} from '@/services/api/models'
import { REQUEST_SPEEDS } from '@/services/api/usage'
import { useAuthStore, useNotificationStore } from '@/stores'
import type { ApiError } from '@/types'
import {
    buildModelTree,
    getCatalogModelGrouping,
    getModelMetadata,
    modelLeaves,
    type ModelTreeNode,
} from '@/utils/modelTree'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'
import {
    type DefaultChoice,
    defaultDecisions,
    hasDefinitionChange,
    matchesUpdate,
    selectMissingPrices,
    type UpdateFilter,
} from './modelMaintenance'
import styles from './ModelManagementPage.module.scss'
import {
    parsePriceRules,
    priceBoundary,
    type PriceRulesDraft,
    priceRulesSignature,
    priceRulesToInputs,
    withPriceRules,
} from './modelPriceRules'
import { ModelPriceRulesEditor } from './ModelPriceRulesEditor'

type ModelRow = {
    revision?: string
    selected: boolean
    runtimeIDs: string[]
    billingPrices: ModelBillingPrice[]
    eligibleKeys: number
    blockedKeys: number
    excludedCredentials: number
    id: string
    model: string
    displayName: string
    provider: string
    displayProvider: string
    channel: string
    generation: string
    family: string
    enabled: boolean
    runtimeReady: boolean
    notReadyReason: string
    speed: string
    speedOptions: string[]
    aliases: string[]
    price: ModelCatalogPrice | null
    userCreated: boolean
    runtimeAvailable: boolean
    runtimeOnly: boolean
    runtimeProviders: string[]
    runtimeAvailableProviders: string[]
    runtimeConfiguredClients: number
    runtimeAvailableClients: number
    runtimeQuotaCooldown: number
    runtimeSuspended: number
    runtimeAmbiguousAliases: string[]
    catalogGroup: string
}

type ModelTreeTableRow = {
    id: string
    key: string
    kind: ModelTreeNode['kind']
    label: string
    provider: string
    depth: number
    leafCount: number
    row?: ModelRow
    children?: ModelTreeTableRow[]
}

type EditDraft = {
    revision?: string
    billingOnly: boolean
    originalModel: string
    model: string
    displayName: string
    provider: string
    channel: string
    group: string
    aliases: string[]
    prompt: string
    completion: string
    cacheRead: string
    cacheWrite: string
    cacheWrite5m: string
    cacheWrite1h: string
    cacheWrite30m: string
    cacheWrite12h: string
    priceRules: PriceRulesDraft
    speedRates: SpeedRateDraft[]
    originalPrice: ModelCatalogPrice | null
    enabled: boolean
    original: Pick<EditDraft, 'provider' | 'channel' | 'group' | 'displayName' | 'enabled'>
    userCreated: boolean
    runtimeAvailable: boolean
    runtimeOnly: boolean
}

type AddDraft = {
    model: string
    displayName: string
    provider: string
    channel: string
    group: string
    aliasesText: string
    prompt: string
    completion: string
    cacheRead: string
    cacheWrite: string
    cacheWrite5m: string
    cacheWrite1h: string
    cacheWrite30m: string
    cacheWrite12h: string
    priceRules: PriceRulesDraft
    speedRates: SpeedRateDraft[]
}

type SpeedRateBucket = keyof NonNullable<ModelCatalogSpeedRate['multipliers']>
type SpeedRateDraft = Omit<ModelCatalogSpeedRate, 'multiplier' | 'multipliers'> & {
    multiplier: string
    multipliers: Partial<Record<SpeedRateBucket, string>>
}

const PRICE_SHORT_LABELS: Partial<Record<SpeedRateBucket, string>> = {
    prompt: '输入',
    completion: '输出',
    cache_read: '读缓存',
    cache_write: '写缓存',
}

const SPEED_RATE_BUCKETS = [
    ['prompt', 'prompt_price'],
    ['completion', 'completion_price'],
    ['cache_read', 'cache_read_price'],
    ['cache_write', 'cache_write_price'],
    ['cache_write_5m', 'cache_write_5m_price'],
    ['cache_write_1h', 'cache_write_1h_price'],
    ['cache_write_30m', 'cache_write_30m_price'],
    ['cache_write_12h', 'cache_write_12h_price'],
] as const

type OptionalPriceParseResult = { ok: true; price: ModelCatalogPrice | null } | { ok: false }

const BUILTIN_GROUP_OPTIONS = [
    'GPT-6',
    'GPT-5.6',
    'GPT-5.5',
    'GPT Image',
    'Claude 5',
    'Claude 4.7',
    'Gemini 3.7',
    'Gemini 3.5',
    'DeepSeek V4',
    'GLM 5',
    'GLM 4',
    'Grok 4.7',
    'Grok 4.6',
    'Kimi K3',
    'Kimi K2.5',
    'MiniMax M3',
    'MiniMax M2.7',
    'MiniMax M2.5',
    'Qwen 3',
    'Other',
]

function modelKey(model: string): string {
    return model.trim().toLowerCase()
}

function uniqueSorted(models: Iterable<string>): string[] {
    const seen = new Set<string>()
    const out: string[] = []
    for (const model of models) {
        const trimmed = model.trim()
        const key = modelKey(trimmed)
        if (trimmed && !seen.has(key)) {
            seen.add(key)
            out.push(trimmed)
        }
    }
    return out.sort((left, right) => left.localeCompare(right))
}

function priceInput(value: number | undefined): string {
    return typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
}

function priceToInputs(price: ModelCatalogPrice | null) {
    return {
        prompt: priceInput(price?.prompt),
        completion: priceInput(price?.completion),
        cacheRead: priceInput(price?.cache_read ?? price?.cache),
        cacheWrite: priceInput(price?.cache_write),
        cacheWrite5m: priceInput(price?.cache_write_5m),
        cacheWrite1h: priceInput(price?.cache_write_1h),
        cacheWrite30m: priceInput(price?.cache_write_30m),
        cacheWrite12h: priceInput(price?.cache_write_12h),
    }
}

function parseOptionalPrice(
    draft: ReturnType<typeof priceToInputs>,
    original: ModelCatalogPrice | null = null
): OptionalPriceParseResult {
    const fields = [
        ['prompt', 'prompt'],
        ['completion', 'completion'],
        ['cacheRead', 'cache_read'],
        ['cacheWrite', 'cache_write'],
        ['cacheWrite5m', 'cache_write_5m'],
        ['cacheWrite1h', 'cache_write_1h'],
        ['cacheWrite30m', 'cache_write_30m'],
        ['cacheWrite12h', 'cache_write_12h'],
    ] as const
    const inputs = fields.map(([key, field]) => ({ key, field, input: draft[key].trim() }))
    if (original) {
        const originalInputs = priceToInputs(original)
        if (inputs.every(({ key, input }) => input === originalInputs[key])) {
            return { ok: true, price: original }
        }
    }
    if (inputs.every(({ input }) => input === '')) {
        return { ok: true, price: null }
    }

    const price: ModelCatalogPrice = original
        ? { ...original }
        : { status: 'complete', auto_apply: true, currency: 'USD' }
    delete price.cache
    for (const { field, input } of inputs) {
        if (input === '') {
            delete price[field]
            continue
        }
        const value = Number(input)
        if (!Number.isFinite(value) || value < 0) {
            return { ok: false }
        }
        price[field] = value
    }
    if (price.cache_read !== undefined) {
        price.cache = price.cache_read
    }
    return { ok: true, price }
}

function speedRatesToInputs(rules: ModelCatalogSpeedRate[] = []): SpeedRateDraft[] {
    return rules.map(rule => ({
        ...rule,
        multiplier: String(rule.multiplier),
        multipliers: Object.fromEntries(
            Object.entries(rule.multipliers ?? {}).map(([key, value]) => [key, String(value)])
        ),
    }))
}

function speedRatesSignature(rules: ModelCatalogSpeedRate[] = []): string {
    const boundary = (value: string | undefined, until: boolean) => {
        const text = value?.trim() || ''
        const parsed = priceBoundary(text, until)
        return parsed === null ? `invalid:${text}` : (parsed?.toString() ?? '')
    }
    return JSON.stringify(
        rules
            .map(rule =>
                JSON.stringify([
                    rule.speed.trim().toLowerCase(),
                    rule.provider?.trim() || '',
                    rule.multiplier,
                    SPEED_RATE_BUCKETS.map(([bucket]) => rule.multipliers?.[bucket] ?? null),
                    boundary(rule.effective_from, false),
                    boundary(rule.effective_until, true),
                    rule.source?.trim() || '',
                ])
            )
            .sort()
    )
}

function parseSpeedRates(rules: SpeedRateDraft[]): ModelCatalogSpeedRate[] | null {
    const result: ModelCatalogSpeedRate[] = []
    for (const rule of rules) {
        const multiplier = Number(rule.multiplier)
        const effectiveFrom = rule.effective_from?.trim() || ''
        const effectiveUntil = rule.effective_until?.trim() || ''
        const from = priceBoundary(effectiveFrom, false)
        const until = priceBoundary(effectiveUntil, true)
        const validSpeed = REQUEST_SPEEDS.some(speed => speed !== 'unknown' && speed === rule.speed)
        const validMultiplier = Number.isFinite(multiplier) && multiplier > 0
        const invalidRange =
            from === null || until === null || (from !== undefined && until !== undefined && from >= until)
        if (!validSpeed || !validMultiplier || invalidRange) {
            return null
        }
        const multipliers: NonNullable<ModelCatalogSpeedRate['multipliers']> = {}
        for (const [bucket] of SPEED_RATE_BUCKETS) {
            const input = rule.multipliers[bucket]?.trim()
            if (input) {
                const value = Number(input)
                if (!Number.isFinite(value) || value < 0) {
                    return null
                }
                multipliers[bucket] = value
            }
        }
        result.push({
            ...rule,
            multiplier,
            provider: rule.provider?.trim() || undefined,
            multipliers: Object.keys(multipliers).length > 0 ? multipliers : undefined,
            effective_from: effectiveFrom || undefined,
            effective_until: effectiveUntil || undefined,
            source: rule.source?.trim() || undefined,
        })
    }
    return result
}

function SpeedRateEditor({
    rules,
    onChange,
    disabled,
    t,
}: {
    rules: SpeedRateDraft[]
    onChange: (rules: SpeedRateDraft[]) => void
    disabled: boolean
    t: ReturnType<typeof useTranslation>['t']
}) {
    const update = (index: number, patch: Partial<SpeedRateDraft>) => {
        onChange(rules.map((rule, position) => (position === index ? { ...rule, ...patch } : rule)))
    }
    return (
        <section className={styles.speedRateEditor}>
            <h3>{t('model_management.speed_rates')}</h3>
            <p className={styles.muted}>{t('model_management.speed_rates_hint')}</p>
            {rules.map((rule, index) => (
                <fieldset className={styles.speedRateRule} key={index} disabled={disabled}>
                    <legend>{t('model_management.speed_rate_rule', { number: index + 1 })}</legend>
                    <div className={styles.formGrid}>
                        <div>
                            <span className={styles.muted}>{t('model_management.speed_rate_speed')}</span>
                            <Select
                                value={rule.speed}
                                options={REQUEST_SPEEDS.filter(speed => speed !== 'unknown').map(speed => ({
                                    value: speed,
                                    label: t(`usage_stats.request_events_speed_${speed}`),
                                }))}
                                ariaLabel={t('model_management.speed_rate_speed')}
                                disabled={disabled}
                                onChange={speed => update(index, { speed: speed as ModelCatalogSpeedRate['speed'] })}
                            />
                        </div>
                        <Input
                            label={t('model_management.speed_rate_multiplier')}
                            value={rule.multiplier}
                            type="number"
                            min="0"
                            step="any"
                            onChange={event => update(index, { multiplier: event.target.value })}
                        />
                        <Input
                            label={t('model_management.speed_rate_provider')}
                            value={rule.provider ?? ''}
                            placeholder={t('model_management.speed_rate_provider_placeholder')}
                            onChange={event => update(index, { provider: event.target.value })}
                        />
                        <Input
                            label={t('model_management.speed_rate_from')}
                            value={rule.effective_from ?? ''}
                            placeholder={t('model_management.speed_rate_date_placeholder')}
                            onChange={event => update(index, { effective_from: event.target.value })}
                        />
                        <Input
                            label={t('model_management.speed_rate_until')}
                            value={rule.effective_until ?? ''}
                            placeholder={t('model_management.speed_rate_date_placeholder')}
                            onChange={event => update(index, { effective_until: event.target.value })}
                        />
                        <Input
                            label={t('model_management.speed_rate_source')}
                            value={rule.source ?? ''}
                            onChange={event => update(index, { source: event.target.value })}
                        />
                    </div>
                    <details>
                        <summary>{t('model_management.speed_rate_bucket_multipliers')}</summary>
                        <div className={styles.formGrid}>
                            {SPEED_RATE_BUCKETS.map(([bucket, label]) => (
                                <Input
                                    key={bucket}
                                    label={t(`model_management.${label}`)}
                                    value={rule.multipliers[bucket] ?? ''}
                                    type="number"
                                    min="0"
                                    step="any"
                                    placeholder={t('model_management.speed_rate_inherit_multiplier')}
                                    onChange={event =>
                                        update(index, {
                                            multipliers: { ...rule.multipliers, [bucket]: event.target.value },
                                        })
                                    }
                                />
                            ))}
                        </div>
                    </details>
                    <Button
                        variant="ghost"
                        size="sm"
                        disabled={disabled}
                        onClick={() => onChange(rules.filter((_, position) => position !== index))}
                    >
                        {t('model_management.speed_rate_remove')}
                    </Button>
                </fieldset>
            ))}
            <Button
                variant="secondary"
                size="sm"
                disabled={disabled}
                onClick={() => onChange([...rules, { speed: 'fast', multiplier: '', multipliers: {} }])}
            >
                {t('model_management.speed_rate_add')}
            </Button>
        </section>
    )
}

function parseAliases(value: string): string[] {
    return uniqueSorted(value.split(/[\n,]/g).map(alias => alias.trim().replace(/^models\//i, '')))
}

function catalogGroupLabel(row: ModelCatalogRow): string {
    return String(row.group || '').trim()
}

function priceSourceLabel(price: ModelCatalogPrice, t: ReturnType<typeof useTranslation>['t']): string {
    if (!price.source) {
        return ''
    }
    try {
        return new URL(price.source).hostname.replace(/^www\./, '')
    } catch {
        return t('model_management.price_source', { defaultValue: '来源' })
    }
}

function priceTooltip(price: ModelCatalogPrice, t: ReturnType<typeof useTranslation>['t']): string {
    const parts: string[] = []
    if (price.status === 'unpriced') {
        parts.push(t('model_management.price_status_unpriced'))
    }
    for (const [bucket, value, fallback] of [
        ['prompt', price.prompt],
        ['completion', price.completion],
        ['cache_read', price.cache_read ?? price.cache],
        ['cache_write', price.cache_write],
        ['cache_write_5m', price.cache_write_5m],
        ['cache_write_1h', price.cache_write_1h],
        ['cache_write_30m', price.cache_write_30m, '30 分钟缓存写入'],
        ['cache_write_12h', price.cache_write_12h, '12 小时缓存写入'],
    ] as const) {
        if (typeof value === 'number') {
            const key = `model_management.${bucket}_price`
            const label = fallback ? t(key, { defaultValue: fallback }) : t(key)
            parts.push(`${label}: $${value.toFixed(4)}`)
        }
    }
    for (const rule of price.speed_rates ?? []) {
        parts.push(
            [
                t(`usage_stats.request_events_speed_${rule.speed}`),
                `×${rule.multiplier}`,
                rule.provider || t('model_management.speed_rate_provider_all'),
                [rule.effective_from, rule.effective_until].filter(Boolean).join(' → '),
                ...Object.entries(rule.multipliers ?? {}).map(([bucket, multiplier]) => `${bucket} ×${multiplier}`),
                rule.source,
            ]
                .filter(Boolean)
                .join(' · ')
        )
    }
    if (price.region) {
        parts.push(`${t('model_management.price_region')}: ${price.region}`)
    }
    if (price.service_tier) {
        parts.push(`${t('model_management.price_service_tier')}: ${price.service_tier}`)
    }
    if (price.checked_at) {
        parts.push(`${t('model_management.price_checked_at')}: ${price.checked_at}`)
    }
    if (price.unpriced_reason) {
        parts.push(price.unpriced_reason)
    }
    parts.push(...(price.limitations ?? []))
    if (price.source) {
        parts.push(price.source)
    }
    return parts.join('\n')
}

function runtimeSummary(row: ModelRow, t: ReturnType<typeof useTranslation>['t']): string {
    const parts: string[] = []
    if (row.runtimeAmbiguousAliases.length > 0) {
        parts.push(
            t('model_management.runtime_alias_ambiguous', {
                defaultValue: '部分凭证无法按别名归属：{{aliases}}',
                aliases: row.runtimeAmbiguousAliases.join(', '),
            })
        )
    }
    if (row.runtimeConfiguredClients === 0) {
        return parts[0] ?? t('model_management.runtime_clients_none', { defaultValue: '无运行时凭证' })
    }
    parts.unshift(
        t('model_management.runtime_clients_summary', {
            defaultValue: '{{available}} / {{configured}} 个运行时凭证可用',
            available: row.runtimeAvailableClients,
            configured: row.runtimeConfiguredClients,
        })
    )
    if (row.runtimeQuotaCooldown > 0) {
        parts.push(
            t('model_management.runtime_quota_cooldown', {
                defaultValue: '{{count}} 个额度冷却',
                count: row.runtimeQuotaCooldown,
            })
        )
    }
    if (row.runtimeSuspended > 0) {
        parts.push(
            t('model_management.runtime_suspended', {
                defaultValue: '{{count}} 个已暂停',
                count: row.runtimeSuspended,
            })
        )
    }
    const providers = row.runtimeAvailableProviders.length > 0 ? row.runtimeAvailableProviders : row.runtimeProviders
    if (providers.length > 0) {
        parts.push(providers.join(', '))
    }
    return parts.join(' · ')
}

function buildTreeTableRows(
    nodes: ModelTreeNode[],
    rowsByModel: Map<string, ModelRow>,
    depth = 0
): ModelTreeTableRow[] {
    return nodes.map(node => {
        const children = node.children ? buildTreeTableRows(node.children, rowsByModel, depth + 1) : undefined
        const row = node.kind === 'model' ? rowsByModel.get(node.id) : undefined
        return {
            id: node.id,
            key: `${node.kind}:${node.id}`,
            kind: node.kind,
            label: node.label,
            provider: node.provider,
            depth,
            leafCount: node.kind === 'model' ? 1 : modelLeaves(node).length,
            row,
            children,
        }
    })
}

function flattenTreeTableRows(rows: ModelTreeTableRow[], collapsed: Set<string>): ModelTreeTableRow[] {
    return rows.flatMap(row => {
        if (!row.children?.length || collapsed.has(row.key)) {
            return [row]
        }
        return [row, ...flattenTreeTableRows(row.children, collapsed)]
    })
}

function getModelTreePageContext(rows: readonly ModelTreeTableRow[], start: number): ModelTreeTableRow[] {
    const context: ModelTreeTableRow[] = []
    let depth = rows[start]?.depth ?? 0
    for (let index = start - 1; index >= 0 && depth > 0; index--) {
        const row = rows[index]
        if (row.depth < depth) {
            context.unshift(row)
            depth = row.depth
        }
    }
    return context
}

function filterTreeTableRows(rows: ModelTreeTableRow[], keyword: string, unpricedOnly = false): ModelTreeTableRow[] {
    const query = keyword.trim().toLowerCase()
    if (!query && !unpricedOnly) {
        return rows
    }
    const matchesRow = (row: ModelTreeTableRow) =>
        [
            row.label,
            row.provider,
            row.row?.model ?? '',
            row.row?.displayName ?? '',
            row.row?.generation ?? '',
            row.row?.family ?? '',
            row.row?.aliases.join(' ') ?? '',
            row.row?.runtimeIDs?.join(' ') ?? '',
            row.row?.billingPrices?.map(price => price.name).join(' ') ?? '',
        ].some(value => value.toLowerCase().includes(query))

    const visit = (row: ModelTreeTableRow): ModelTreeTableRow | null => {
        const children = row.children?.map(visit).filter((child): child is ModelTreeTableRow => child !== null)
        if (unpricedOnly) {
            const model = row.row
            if (!model && !children?.length) {
                return null
            }
            if (
                model?.price &&
                model.price.status !== 'unpriced' &&
                model.billingPrices.every(item => item.price && item.price.status !== 'unpriced')
            ) {
                return null
            }
        }
        if (matchesRow(row) || children?.length) {
            const leafCount = children ? children.reduce((count, child) => count + child.leafCount, 0) : row.leafCount
            return { ...row, children, leafCount }
        }
        return null
    }

    return rows.map(visit).filter((row): row is ModelTreeTableRow => row !== null)
}

function collectDefaultCollapsedRows(rows: ModelTreeTableRow[]): Set<string> {
    const keys = new Set<string>()
    const visit = (row: ModelTreeTableRow) => {
        if (row.children?.length && row.depth >= 1) {
            keys.add(row.key)
        }
        row.children?.forEach(visit)
    }
    rows.forEach(visit)
    return keys
}

function mergeCollapsedRows(
    defaultCollapsed: Set<string>,
    manualCollapsed: Set<string>,
    manualExpanded: Set<string>
): Set<string> {
    const keys = new Set([...defaultCollapsed, ...manualCollapsed])
    manualExpanded.forEach(key => keys.delete(key))
    return keys
}

function modelSubtitle(row: ModelRow): string {
    const family = row.family.toLowerCase() === row.generation.toLowerCase() ? '' : row.family
    const labels = [row.displayName === row.model ? '' : row.displayName, family]
        .map(label => label.trim())
        .filter(Boolean)
    return uniqueSorted(labels).join(' · ')
}

function notRequestableFallback(reason: string, t: (key: string) => string): string {
    const labels: Record<string, string> = {
        disabled: t('model_management.not_requestable_disabled'),
        credentials_excluded: t('model_management.not_requestable_credentials_excluded'),
        not_runtime: t('model_management.not_requestable_not_runtime'),
        quota_cooldown: t('model_management.not_requestable_quota_cooldown'),
        suspended: t('model_management.not_requestable_suspended'),
        runtime_unavailable: t('model_management.not_requestable_runtime_unavailable'),
        ambiguous_alias: t('model_management.not_requestable_ambiguous_alias'),
    }
    return labels[reason] ?? reason
}

function fieldFallback(field: string, t: (key: string) => string): string {
    const labels: Record<string, string> = {
        provider: t('model_management.field_provider'),
        channel: t('model_management.field_channel'),
        group: t('model_management.field_group'),
        display_name: t('model_management.field_display_name'),
        aliases: t('model_management.field_aliases'),
        price: t('model_management.field_price'),
    }
    return labels[field] ?? field
}

function stringifyValue(value: unknown): string {
    if (value === null || value === undefined || value === '') {
        return '—'
    }
    if (Array.isArray(value)) {
        return value.length > 0 ? value.join(', ') : '—'
    }
    if (typeof value === 'object') {
        return JSON.stringify(value, null, 2)
    }
    return String(value)
}

function secondaryActionForChange(change: ModelCatalogDefaultUpdateChange): ModelCatalogApplyDecision['action'] {
    return change.type === 'changed_default' || change.type === 'default_removed_upstream' ? 'keep_current' : 'skip'
}

export function ModelManagementPage() {
    const generation = useAuthStore(() => apiClient.getAuthGeneration())
    return <ModelManagement key={generation} generation={generation} />
}

function ModelManagement({ generation }: { generation: number }) {
    const navigate = useNavigate()
    const location = useLocation()
    const unpricedOnly = new URLSearchParams(location.search).get('unpriced') === '1'
    const [selected, setSelected] = useState(() => new Set<string>())
    const [priceReview, setPriceReview] = useState<ModelCatalogPatchRequest | null>(null)
    const [updateFilter, setUpdateFilter] = useState<UpdateFilter>('all')
    const [choices, setChoices] = useState(() => new Map<string, DefaultChoice>())
    const { t } = useTranslation()
    const { showNotification, showConfirmation } = useNotificationStore()

    const [catalogRows, setCatalogRows] = useState<ModelCatalogRow[]>([])
    const [catalogMeta, setCatalogMeta] = useState<ModelCatalogMeta | null>(null)
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState<string | null>(null)
    const [savingModel, setSavingModel] = useState<string | null>(null)
    const [expandedRows, setExpandedRows] = useState<Set<string>>(() => new Set())
    const [collapsedRows, setCollapsedRows] = useState<Set<string>>(() => new Set())
    const [searchValue, setSearchValue] = useState('')
    const [editDraft, setEditDraft] = useState<EditDraft | null>(null)
    const [addDraft, setAddDraft] = useState<AddDraft | null>(null)
    const updateEditDraft = (patch: Partial<EditDraft>) => {
        setEditDraft(previous => (previous ? { ...previous, ...patch } : previous))
    }
    const updateAddDraft = (patch: Partial<AddDraft>) => {
        setAddDraft(previous => (previous ? { ...previous, ...patch } : previous))
    }
    const [updatePreview, setUpdatePreview] = useState<ModelCatalogDefaultUpdatePreview | null>(null)
    const [updateError, setUpdateError] = useState<string | null>(null)
    const [skippedUpdateIds, setSkippedUpdateIds] = useState<Set<string>>(() => new Set())
    const [updateModalOpen, setUpdateModalOpen] = useState(false)
    const [updateLoading, setUpdateLoading] = useState(false)
    const [updateApplying, setUpdateApplying] = useState(false)
    const [updatePage, setUpdatePage] = useState(0)
    const [recalculationRefresh, setRecalculationRefresh] = useState(0)

    const applyCatalogResponse = useCallback((catalog: ModelCatalogResponse) => {
        setSelected(new Set())
        setCatalogRows(catalog.models ?? [])
        setCatalogMeta(catalog.meta)
    }, [])

    const loadAll = useCallback(async () => {
        setLoading(true)
        try {
            const catalog = await modelsApi.fetchModelCatalog()
            applyCatalogResponse(catalog)
            setError(null)
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : String(err ?? ''))
        } finally {
            setLoading(false)
        }
    }, [applyCatalogResponse])

    const loadDefaultUpdatePreview = useCallback(
        async (skipped?: ReadonlySet<string>) => {
            setUpdateLoading(true)
            setUpdatePreview(null)
            setUpdateError(null)
            try {
                const preview = await modelsApi.fetchDefaultUpdatePreview()
                if (!preview.revision?.trim()) {
                    setUpdateError(
                        t('model_management.default_update_revision_missing', {
                            defaultValue: '当前服务未提供预览版本，请更新服务后重试',
                        })
                    )
                    return
                }
                const changes = preview.changes ?? []
                setUpdatePreview({ ...preview, changes })
                const remaining = changes.filter(change => !skipped?.has(change.id)).length
                setUpdatePage(page => Math.min(page, Math.max(remaining - 1, 0)))
            } catch (err: unknown) {
                setUpdateError(err instanceof Error ? err.message : '')
            } finally {
                setUpdateLoading(false)
            }
        },
        [t]
    )

    const observePriceRecalculation = useCallback(() => {
        setRecalculationRefresh(value => value + 1)
        showNotification(t('usage_stats.recalculate_started'), 'success')
    }, [showNotification, t])

    useEffect(() => {
        let cancelled = false
        queueMicrotask(() => {
            if (!cancelled) {
                void loadAll()
            }
        })
        return () => {
            cancelled = true
        }
    }, [loadAll])

    const allModelNames = useMemo(() => uniqueSorted(catalogRows.map(row => row.name)), [catalogRows])

    const modelRows = useMemo<ModelRow[]>(
        () =>
            catalogRows
                .map(catalogRow => {
                    const model = catalogRow.name.trim()
                    const metadata = getModelMetadata(model)
                    const grouping = getCatalogModelGrouping(catalogRow)
                    const provider = catalogRow.provider?.trim() || metadata.provider
                    const channel = catalogRow.channel?.trim() || ''
                    const catalogGroup = catalogGroupLabel(catalogRow)
                    const runtimeReady = catalogRow.enabled && catalogRow.runtime_available
                    const reason = catalogRow.not_requestable_reason
                    let notReadyReason = ''
                    if (!catalogRow.enabled) {
                        notReadyReason = 'disabled'
                    } else if (!runtimeReady) {
                        notReadyReason = reason && reason !== 'access_restricted' ? reason : 'runtime_unavailable'
                    }
                    return {
                        id: catalogRow.id || `model:${modelKey(model)}`,
                        revision: catalogMeta?.revision,
                        selected: selected.has(model),
                        runtimeIDs: catalogRow.runtime_ids ?? [],
                        billingPrices: catalogRow.billing_prices ?? [],
                        eligibleKeys: catalogRow.api_key_eligible_count ?? 0,
                        blockedKeys: catalogRow.api_key_blocked_count ?? 0,
                        excludedCredentials: catalogRow.credential_excluded_count ?? 0,
                        model,
                        displayName: catalogRow.display_name?.trim() || model,
                        provider,
                        displayProvider: grouping.provider,
                        channel,
                        generation: grouping.group,
                        family: metadata.provider === grouping.provider ? metadata.family : grouping.group,
                        enabled: catalogRow.enabled,
                        runtimeReady,
                        notReadyReason,
                        speed: catalogRow.speed || 'inherit',
                        speedOptions: catalogRow.speed_options ?? [],
                        aliases: uniqueSorted(catalogRow.aliases ?? []),
                        price: catalogRow.price ?? null,
                        userCreated: catalogRow.user_created,
                        runtimeAvailable: catalogRow.runtime_available,
                        runtimeOnly: Boolean(catalogRow.runtime_only),
                        runtimeProviders: uniqueSorted(catalogRow.runtime_providers ?? []),
                        runtimeAvailableProviders: uniqueSorted(catalogRow.runtime_available_providers ?? []),
                        runtimeConfiguredClients: Number(catalogRow.runtime_configured_clients ?? 0),
                        runtimeAvailableClients: Number(catalogRow.runtime_available_clients ?? 0),
                        runtimeQuotaCooldown: Number(catalogRow.runtime_quota_cooldown_clients ?? 0),
                        runtimeSuspended: Number(catalogRow.runtime_suspended_clients ?? 0),
                        runtimeAmbiguousAliases: catalogRow.runtime_ambiguous_aliases ?? [],
                        catalogGroup,
                    }
                })
                .filter(row => row.model),
        [catalogRows, catalogMeta, selected]
    )

    const modelTree = useMemo(
        () =>
            buildModelTree(
                modelRows.map(row => ({
                    model: row.model,
                    provider: row.displayProvider,
                    group: row.generation,
                }))
            ),
        [modelRows]
    )
    const treeTableRows = useMemo(() => {
        const rowsByModel = new Map(modelRows.map(row => [row.model, row]))
        return buildTreeTableRows(modelTree, rowsByModel)
    }, [modelRows, modelTree])
    const defaultCollapsedRows = useMemo(() => collectDefaultCollapsedRows(treeTableRows), [treeTableRows])
    const effectiveCollapsedRows = useMemo(
        () => mergeCollapsedRows(defaultCollapsedRows, collapsedRows, expandedRows),
        [collapsedRows, defaultCollapsedRows, expandedRows]
    )
    const isTreeSearchActive = unpricedOnly || searchValue.trim().length > 0
    const filteredTreeTableRows = useMemo(
        () => filterTreeTableRows(treeTableRows, searchValue, unpricedOnly),
        [searchValue, treeTableRows, unpricedOnly]
    )
    const visibleTreeTableRows = useMemo(
        () => flattenTreeTableRows(filteredTreeTableRows, isTreeSearchActive ? new Set() : effectiveCollapsedRows),
        [effectiveCollapsedRows, filteredTreeTableRows, isTreeSearchActive]
    )

    const filteredNames = useMemo(
        () =>
            flattenTreeTableRows(filteredTreeTableRows, new Set()).flatMap(item => (item.row ? [item.row.model] : [])),
        [filteredTreeTableRows]
    )
    const selectedRows = modelRows.filter(row => row.selected)
    const runtimeReadyCount = modelRows.filter(row => row.runtimeReady).length
    const enabledCount = modelRows.filter(row => row.enabled).length
    const disabledCount = modelRows.length - enabledCount
    const userCreatedCount = modelRows.filter(row => row.userCreated).length
    const groupOptions = useMemo(
        () =>
            uniqueSorted([
                ...BUILTIN_GROUP_OPTIONS,
                ...modelRows.flatMap(row => [row.catalogGroup, row.generation, row.family]),
            ]),
        [modelRows]
    )

    const handleSetModelEnabled = useCallback(
        async (row: ModelRow, enabled: boolean) => {
            setSavingModel(row.model)
            try {
                const catalog = await modelsApi.patchModelCatalogModel({ name: row.model, enabled })
                applyCatalogResponse(catalog)
                showNotification(
                    enabled
                        ? t('model_management.enable_success', { defaultValue: '模型已启用' })
                        : t('model_management.disable_success', { defaultValue: '模型已禁用' }),
                    'success'
                )
            } catch (err: unknown) {
                const message = err instanceof Error ? err.message : ''
                showNotification(`${t('notification.update_failed')}${message ? `: ${message}` : ''}`, 'error')
            } finally {
                setSavingModel(null)
            }
        },
        [applyCatalogResponse, showNotification, t]
    )

    const handleSetModelSpeed = useCallback(
        async (row: ModelRow, speed: string) => {
            setSavingModel(row.model)
            try {
                const catalog = await modelsApi.patchModelCatalogModel({ name: row.model, speed })
                applyCatalogResponse(catalog)
                showNotification(t('model_management.speed_saved'), 'success')
            } catch (err: unknown) {
                const message = err instanceof Error ? err.message : ''
                showNotification(`${t('notification.update_failed')}${message ? `: ${message}` : ''}`, 'error')
            } finally {
                setSavingModel(null)
            }
        },
        [applyCatalogResponse, showNotification, t]
    )

    const openEditModal = useCallback((row: ModelRow, billing?: ModelBillingPrice) => {
        const price = billing ? (billing.price ?? null) : row.price
        const original = {
            displayName: row.displayName === row.model ? '' : row.displayName,
            provider: row.provider,
            channel: row.channel,
            group: row.catalogGroup,
            enabled: row.enabled,
        }
        setEditDraft({
            ...original,
            ...priceToInputs(price),
            original,
            originalModel: row.model,
            revision: row.revision,
            billingOnly: Boolean(billing),
            model: billing?.name ?? row.model,
            aliases: row.aliases,
            originalPrice: price,
            speedRates: speedRatesToInputs(price?.speed_rates),
            priceRules: priceRulesToInputs(price, !price),
            userCreated: row.userCreated,
            runtimeAvailable: row.runtimeAvailable,
            runtimeOnly: row.runtimeOnly,
        })
    }, [])

    const saveEdit = useCallback(
        async (mode: 'future' | 'review' | 'legacy' = 'legacy', review?: CostReview) => {
            if (!editDraft) {
                return
            }
            const parsedPrice = parseOptionalPrice(editDraft, editDraft.originalPrice)
            if (!parsedPrice.ok) {
                showNotification(
                    t('model_management.price_invalid', { defaultValue: '价格必须是大于等于 0 的数字' }),
                    'error'
                )
                return
            }
            const speedRates = parseSpeedRates(editDraft.speedRates)
            if (!speedRates) {
                showNotification(t('model_management.speed_rates_invalid'), 'error')
                return
            }
            const parsedRules = parsePriceRules(editDraft.priceRules)
            if (!parsedRules.ok) {
                showNotification(t(`model_management.${parsedRules.section}_invalid`), 'error')
                return
            }
            const price = withPriceRules(parsedPrice.price, parsedRules.price, editDraft.originalPrice)
            if (!price && speedRates.length > 0) {
                showNotification(t('model_management.speed_rates_require_price'), 'error')
                return
            }
            const priceRulesChanged =
                Boolean(price) !== Boolean(editDraft.originalPrice) ||
                priceRulesSignature(price) !== priceRulesSignature(editDraft.originalPrice)
            const speedRatesChanged =
                speedRatesSignature(speedRates) !== speedRatesSignature(editDraft.originalPrice?.speed_rates)
            const request: ModelCatalogPatchRequest = {
                name: editDraft.billingOnly ? editDraft.model : editDraft.originalModel,
            }
            const onlyPrice = mode === 'future' || editDraft.billingOnly
            const { original, runtimeOnly } = editDraft
            const provider = editDraft.provider.trim()
            const channel = editDraft.channel.trim().toLowerCase()
            const group = editDraft.group.trim()
            const displayName = editDraft.displayName.trim()
            if (!onlyPrice) {
                if (runtimeOnly || provider !== original.provider) {
                    request.provider = provider
                }
                if (runtimeOnly || channel !== original.channel) {
                    request.channel = channel
                }
                if (runtimeOnly || group !== original.group) {
                    request.group = group
                }
                if (runtimeOnly || displayName !== original.displayName) {
                    request.display_name = displayName
                }
                if (editDraft.enabled !== original.enabled) {
                    request.enabled = editDraft.enabled
                }
            }
            if (priceRulesChanged || speedRatesChanged) {
                if (price) {
                    request.price = { ...price, speed_rates: speedRates }
                    const rates = [price.conditional_rates, price.charge_rates, price.modality_rates]
                    const hasPrice =
                        Object.values(priceToInputs(price)).some(Boolean) || rates.some(rule => rule?.length)
                    if (price.status === 'unpriced' && priceRulesChanged && hasPrice) {
                        request.price = {
                            ...request.price,
                            status: 'complete',
                            auto_apply: true,
                            source: undefined,
                            checked_at: undefined,
                            unpriced_reason: undefined,
                            limitations: undefined,
                        }
                    }
                } else {
                    request.clear_price = true
                }
            }
            if (Object.keys(request).length === 1) {
                if (onlyPrice) {
                    showNotification(t('prices_tools.no_price_change'), 'info')
                } else {
                    setEditDraft(null)
                }
                return
            }
            if (editDraft.revision) {
                request.revision = editDraft.revision
            }
            if (request.price || request.clear_price) {
                if (mode !== 'legacy' || onlyPrice) {
                    request.recalculate_costs = false
                }
                if (mode === 'review' && !review) {
                    setPriceReview(request)
                    return
                }
            }
            const showSaveFailure = (message: string) => {
                showNotification(`${t('notification.update_failed')}${message ? `: ${message}` : ''}`, 'error')
            }
            setSavingModel(editDraft.originalModel)
            try {
                const catalog = await modelsApi.patchModelCatalogModel(request)
                const savedRow = catalog.models.find(row => modelKey(row.name) === modelKey(editDraft.originalModel))
                const savedPrice = editDraft.billingOnly
                    ? savedRow?.billing_prices?.find(item => modelKey(item.name) === modelKey(request.name))?.price
                    : savedRow?.price
                if (
                    speedRatesChanged &&
                    speedRatesSignature(savedPrice?.speed_rates) !== speedRatesSignature(speedRates)
                ) {
                    showSaveFailure(t('model_management.speed_rates_not_saved'))
                    return
                }
                const rulesMismatch =
                    priceRulesChanged && priceRulesSignature(savedPrice) !== priceRulesSignature(price)
                const incomplete =
                    editDraft.originalPrice?.status === 'unpriced' &&
                    request.price?.status === 'complete' &&
                    savedPrice?.status !== 'complete'
                const autoApplyMismatch =
                    request.price?.auto_apply !== undefined &&
                    (savedPrice?.auto_apply ?? false) !== request.price.auto_apply
                const priceMismatch = rulesMismatch || incomplete || autoApplyMismatch
                if (priceMismatch || (request.clear_price && savedPrice)) {
                    showSaveFailure(
                        t('model_management.price_rules_not_saved', {
                            defaultValue: '服务器返回的价格规则与本次保存内容不一致，请刷新后核对',
                        })
                    )
                    return
                }
                applyCatalogResponse(catalog)
                setEditDraft(null)
                if (onlyPrice && catalog.recalculation_pending) {
                    setRecalculationRefresh(value => value + 1)
                    showNotification(t('prices_tools.unexpected_history'), 'warning')
                    return
                }
                if (review && review.preview.changed_events > 0) {
                    const savedOnly = (message: string) =>
                        showNotification(`${t('prices_tools.saved_only')}: ${message}`, 'error')
                    if (
                        generation !== apiClient.getAuthGeneration() ||
                        !catalog.meta.revision ||
                        catalog.recalculation_pending
                    ) {
                        savedOnly(t('prices_tools.stale'))
                        return
                    }
                    try {
                        await modelsApi.confirmCosts({ ...review, catalog_revision: catalog.meta.revision })
                        observePriceRecalculation()
                    } catch (err: unknown) {
                        savedOnly(err instanceof Error ? err.message : String(err))
                    }
                    return
                }
                showNotification(
                    onlyPrice
                        ? t('prices_tools.saved_future')
                        : t('model_management.save_success', { defaultValue: '模型配置已保存' }),
                    'success'
                )
                if (catalog.recalculation_pending) {
                    observePriceRecalculation()
                }
            } catch (err: unknown) {
                const message = err instanceof Error ? err.message : ''
                showSaveFailure((err as ApiError)?.status === 412 ? t('prices_tools.stale') : message)
            } finally {
                if (review) {
                    setPriceReview(null)
                }
                setSavingModel(null)
            }
        },
        [applyCatalogResponse, editDraft, generation, observePriceRecalculation, showNotification, t]
    )

    const handleAddModel = useCallback(async () => {
        if (!addDraft) {
            return
        }
        const model = addDraft.model
            .trim()
            .replace(/^models\//i, '')
            .trim()
        if (!model) {
            showNotification(t('model_management.model_name_required', { defaultValue: '模型名不能为空' }), 'error')
            return
        }
        if (allModelNames.some(item => modelKey(item) === modelKey(model))) {
            showNotification(t('model_management.model_exists', { defaultValue: '模型已存在' }), 'error')
            return
        }
        const channel = addDraft.channel.trim().toLowerCase()
        const aliases = parseAliases(addDraft.aliasesText)
        const invalidChannel =
            !channel || /\s/.test(channel) || ['other', 'gemini', 'openai-compatibility'].includes(channel)
        if (aliases.length > 0 && invalidChannel) {
            showNotification(
                t('model_management.alias_channel_required', {
                    defaultValue: '填写支持 OAuth 别名的接入类型，例如 codex 或 claude',
                }),
                'error'
            )
            return
        }
        const parsedPrice = parseOptionalPrice(addDraft)
        if (!parsedPrice.ok) {
            showNotification(
                t('model_management.price_invalid', { defaultValue: '价格必须是大于等于 0 的数字' }),
                'error'
            )
            return
        }
        const speedRates = parseSpeedRates(addDraft.speedRates)
        if (!speedRates) {
            showNotification(t('model_management.speed_rates_invalid'), 'error')
            return
        }
        const parsedRules = parsePriceRules(addDraft.priceRules)
        if (!parsedRules.ok) {
            showNotification(t(`model_management.${parsedRules.section}_invalid`), 'error')
            return
        }
        const price = withPriceRules(parsedPrice.price, parsedRules.price)
        if (!price && speedRates.length > 0) {
            showNotification(t('model_management.speed_rates_require_price'), 'error')
            return
        }
        const showSaveFailure = (message: string) => {
            showNotification(`${t('notification.update_failed')}${message ? `: ${message}` : ''}`, 'error')
        }
        setSavingModel(model)
        try {
            const catalog = await modelsApi.patchModelCatalogModel({
                name: model,
                provider: addDraft.provider.trim(),
                channel,
                group: addDraft.group.trim(),
                display_name: addDraft.displayName.trim(),
                enabled: false,
                ...(aliases.length ? { aliases, alias_channel: channel } : {}),
                ...(price
                    ? {
                          recalculate_costs: false,
                          price: {
                              ...price,
                              speed_rates: speedRates,
                          },
                      }
                    : {}),
            })
            const saved = catalog.models.find(row => modelKey(row.name) === modelKey(model))
            const savedPrice = saved?.price
            if (
                speedRates.length > 0 &&
                speedRatesSignature(savedPrice?.speed_rates) !== speedRatesSignature(speedRates)
            ) {
                showSaveFailure(t('model_management.speed_rates_not_saved'))
                return
            }
            if (priceRulesSignature(price) !== priceRulesSignature(savedPrice)) {
                showSaveFailure(
                    t('model_management.price_rules_not_saved', {
                        defaultValue: '服务器返回的价格规则与本次保存内容不一致，请刷新后核对',
                    })
                )
                return
            }
            if (aliases.some(alias => !saved?.aliases?.some(stored => modelKey(stored) === modelKey(alias)))) {
                showSaveFailure(
                    t('model_management.aliases_not_saved', {
                        defaultValue: '服务器返回的别名缺少本次所填内容，请刷新后核对',
                    })
                )
                return
            }
            applyCatalogResponse(catalog)
            setAddDraft(null)
            showNotification(t('model_management.add_success', { defaultValue: '模型已添加' }), 'success')
            if (catalog.recalculation_pending) {
                observePriceRecalculation()
            }
        } catch (err: unknown) {
            showSaveFailure(err instanceof Error ? err.message : '')
        } finally {
            setSavingModel(null)
        }
    }, [addDraft, allModelNames, applyCatalogResponse, observePriceRecalculation, showNotification, t])

    const deleteModel = useCallback(
        (row: ModelRow) => {
            showConfirmation({
                title: row.userCreated
                    ? t('model_management.delete_title', { defaultValue: '删除用户添加模型' })
                    : t('model_management.delete_default_title', { defaultValue: '删除默认模型' }),
                message: row.userCreated
                    ? t('model_management.delete_message', {
                          defaultValue: '删除后会同时移除该模型的价格和别名',
                          model: row.model,
                      })
                    : t('model_management.delete_default_message', {
                          defaultValue:
                              '删除后会从 models.json 移除该默认模型，并记录为已删除默认项；后续可在默认更新弹窗中恢复',
                          model: row.model,
                      }),
                variant: 'danger',
                confirmText: t('common.delete'),
                cancelText: t('common.cancel'),
                onConfirm: async () => {
                    setSavingModel(row.model)
                    try {
                        const catalog = await modelsApi.deleteModelCatalogModel(row.model)
                        applyCatalogResponse(catalog)
                        showNotification(
                            t('model_management.delete_success', { defaultValue: '模型已删除' }),
                            'success'
                        )
                    } catch (err: unknown) {
                        const message = err instanceof Error ? err.message : ''
                        showNotification(`${t('notification.update_failed')}${message ? `: ${message}` : ''}`, 'error')
                    } finally {
                        setSavingModel(null)
                    }
                },
            })
        },
        [applyCatalogResponse, showConfirmation, showNotification, t]
    )

    const reviewEnabled = (enabled: boolean) => {
        const targets = selectedRows.filter(row => row.enabled !== enabled)
        const revision = catalogMeta?.impact_revision
        if (!revision || !targets.length) {
            return
        }
        showConfirmation({
            title: enabled ? t('prices_tools.enable') : t('prices_tools.disable'),
            message: (
                <div className={styles.reviewList}>
                    <strong>{t('prices_tools.global_scope', { count: targets.length })}</strong>
                    {targets.map(row => (
                        <div key={row.id}>
                            <strong>{row.model}</strong> ·{' '}
                            {row.runtimeProviders.join(', ') || row.channel || t('common.not_set')}
                            <div>
                                {t('prices_tools.impact', {
                                    keys: row.eligibleKeys,
                                    blocked: row.blockedKeys,
                                    excluded: row.excludedCredentials,
                                })}
                            </div>
                            {row.runtimeOnly && <span>{t('prices_tools.persist_model')}</span>}
                        </div>
                    ))}
                </div>
            ),
            variant: enabled ? 'primary' : 'danger',
            confirmText: enabled ? t('prices_tools.enable') : t('prices_tools.disable'),
            onConfirm: async () => {
                if (generation !== apiClient.getAuthGeneration()) {
                    return
                }
                setSavingModel(targets[0].model)
                try {
                    const catalog = await modelsApi.setModelsEnabled(
                        targets.map(row => row.model),
                        enabled,
                        revision
                    )
                    if (generation !== apiClient.getAuthGeneration()) {
                        return
                    }
                    applyCatalogResponse(catalog)
                    if (
                        !targets.every(item =>
                            catalog.models.some(row => item.id === row.id && row.enabled === enabled)
                        )
                    ) {
                        showNotification(t('prices_tools.stale'), 'error')
                        return
                    }
                    showNotification(t('prices_tools.updated', { count: targets.length }), 'success')
                } catch (err: unknown) {
                    if ((err as ApiError)?.status === 412) {
                        showNotification(t('prices_tools.stale'), 'error')
                        await loadAll()
                    } else {
                        showNotification(
                            `${t('notification.update_failed')}: ${err instanceof Error ? err.message : String(err)}`,
                            'error'
                        )
                    }
                } finally {
                    setSavingModel(null)
                }
            },
        })
    }

    const openDefaultUpdateModal = useCallback(() => {
        setChoices(new Map())
        setUpdateFilter('all')
        setUpdateModalOpen(true)
        setSkippedUpdateIds(new Set())
        setUpdatePage(0)
        void loadDefaultUpdatePreview()
    }, [loadDefaultUpdatePreview])

    const updateChanges = useMemo(
        () =>
            updatePreview?.changes.filter(
                change => !skippedUpdateIds.has(change.id) && matchesUpdate(change, updateFilter)
            ) ?? [],
        [skippedUpdateIds, updateFilter, updatePreview]
    )

    const applyDefaultUpdate = useCallback(
        async (
            change: ModelCatalogDefaultUpdateChange,
            action: ModelCatalogApplyDecision['action'],
            batch?: ModelCatalogApplyDecision[]
        ) => {
            if (!updatePreview?.revision || updateApplying) {
                return
            }
            setUpdateApplying(true)
            try {
                const response = batch
                    ? await modelsApi.applyDefaultUpdate(batch, updatePreview.revision, false)
                    : await modelsApi.applyDefaultUpdate([{ name: change.name, action }], updatePreview.revision)
                if (action === 'keep_current' || action === 'skip') {
                    setSkippedUpdateIds(previous => new Set([...previous, change.id]))
                    setUpdatePage(page => Math.min(page, Math.max(updateChanges.length - 2, 0)))
                    showNotification(
                        t('model_management.default_update_skipped', { defaultValue: '已保留当前配置' }),
                        'success'
                    )
                } else {
                    applyCatalogResponse(response.catalog)
                    showNotification(
                        t('model_management.default_update_applied', { defaultValue: '默认模型更新已应用' }),
                        'success'
                    )
                    if (response.catalog.recalculation_pending) {
                        observePriceRecalculation()
                    }
                    setChoices(new Map())
                    setUpdatePage(0)
                    await loadDefaultUpdatePreview(skippedUpdateIds)
                }
            } catch (err: unknown) {
                if ((err as ApiError)?.status === 412) {
                    setUpdatePreview(null)
                    setUpdateError(
                        t('model_management.default_update_conflict', {
                            defaultValue: '模型目录已变更，请重新读取预览',
                        })
                    )
                } else {
                    const message = err instanceof Error ? err.message : ''
                    showNotification(`${t('notification.update_failed')}${message ? `: ${message}` : ''}`, 'error')
                }
            } finally {
                setUpdateApplying(false)
            }
        },
        [
            applyCatalogResponse,
            loadDefaultUpdatePreview,
            observePriceRecalculation,
            showNotification,
            skippedUpdateIds,
            t,
            updateApplying,
            updateChanges.length,
            updatePreview,
        ]
    )

    const decisions = defaultDecisions(updatePreview?.changes ?? [], choices)
    const reviewDefaults = () => {
        const first = updatePreview?.changes.find(change => change.name === decisions[0]?.name)
        if (!first || !updatePreview?.selective) {
            return
        }
        const actionLabels: Partial<Record<ModelCatalogApplyDecision['action'], string>> = {
            use_price: 'prices_tools.use_price',
            use_definition: 'prices_tools.use_definition',
            remove_definition: 'prices_tools.retire',
            remove_default: 'prices_tools.retire_price',
        }
        showConfirmation({
            title: t('prices_tools.review_defaults', { count: decisions.length }),
            message: (
                <div className={styles.reviewList}>
                    <strong>{t('prices_tools.future_hint')}</strong>
                    {decisions.map(({ name, action }) => (
                        <div key={name}>
                            <strong>{name}</strong> · {t(actionLabels[action] ?? 'prices_tools.use_both')}
                        </div>
                    ))}
                </div>
            ),
            confirmText: t('model_management.default_update_use_default'),
            onConfirm: async () => {
                if (apiClient.getAuthGeneration() === generation) {
                    await applyDefaultUpdate(first, decisions[0].action, decisions)
                }
            },
        })
    }

    const initialLoading = loading && !catalogMeta
    const refreshing = Boolean(savingModel) || (loading && catalogMeta !== null)
    let status: DataStatusValue
    if (initialLoading) {
        status = 'loading'
    } else if (error !== null && !catalogMeta) {
        status = 'error'
    } else {
        status = modelRows.length === 0 ? 'empty' : 'ready'
    }
    const treeStatus: DataStatusValue = status === 'ready' && visibleTreeTableRows.length === 0 ? 'empty' : status
    const treeEmptyText =
        isTreeSearchActive && modelRows.length > 0
            ? t('model_management.search_empty', { defaultValue: '没有匹配的模型' })
            : t('model_management.empty')
    const treeEmptyHint =
        isTreeSearchActive && modelRows.length > 0
            ? t('model_management.search_empty_hint', { defaultValue: '当前筛选没有命中，清空搜索可查看全部模型' })
            : undefined

    const toggleTreeRow = useCallback(
        (item: ModelTreeTableRow) => {
            const currentlyCollapsed = effectiveCollapsedRows.has(item.key)
            setCollapsedRows(prev => {
                const next = new Set(prev)
                if (currentlyCollapsed) {
                    next.delete(item.key)
                } else {
                    next.add(item.key)
                }
                return next
            })
            setExpandedRows(prev => {
                const next = new Set(prev)
                if (currentlyCollapsed) {
                    next.add(item.key)
                } else {
                    next.delete(item.key)
                }
                return next
            })
        },
        [effectiveCollapsedRows]
    )

    const modelColumns = useMemo<SheetColumn<ModelTreeTableRow>[]>(
        () => [
            {
                key: 'model',
                header: t('model_management.model_tree', { defaultValue: '模型树' }),
                cell: () => null,
            },
            {
                key: 'enabled',
                header: t('model_management.enable_toggle', { defaultValue: '启用开关' }),
                headerClassName: styles.centerCell,
                cell: () => null,
            },
            {
                key: 'requestable',
                header: t('model_management.requestable', { defaultValue: '运行就绪' }),
                headerClassName: styles.centerCell,
                cell: () => null,
            },
            {
                key: 'speed',
                header: t('model_management.speed'),
                headerClassName: styles.centerCell,
                cell: () => null,
            },
            {
                key: 'alias',
                header: t('model_management.alias', { defaultValue: '别名' }),
                headerClassName: styles.centerCell,
                cell: () => null,
            },
            {
                key: 'price',
                header: t('model_management.price', { defaultValue: '价格' }),
                headerClassName: styles.centerCell,
                cell: () => null,
            },
            {
                key: 'actions',
                header: t('common.action', { defaultValue: '操作' }),
                headerClassName: styles.centerCell,
                cell: () => null,
            },
        ],
        [t]
    )

    const renderModelTreeRow = useCallback(
        (item: ModelTreeTableRow) => {
            const row = item.row
            if (!row) {
                const expandable = Boolean(item.children?.length)
                const expanded = isTreeSearchActive || !effectiveCollapsedRows.has(item.key)
                const levelClass = item.depth === 0 ? styles.providerRow : styles.groupLevelRow
                const rowClassName = `${styles.groupRow} ${levelClass}`
                return (
                    <tr className={rowClassName} onClick={expandable ? () => toggleTreeRow(item) : undefined}>
                        <td colSpan={modelColumns.length}>
                            <div className={styles.groupRowInner} style={{ paddingLeft: item.depth * 14 }}>
                                <button
                                    type="button"
                                    className={styles.matrixExpand}
                                    aria-expanded={expandable ? expanded : undefined}
                                    disabled={!expandable}
                                    onClick={event => {
                                        event.stopPropagation()
                                        toggleTreeRow(item)
                                    }}
                                >
                                    {expandable && (expanded ? '▾' : '▸')}
                                </button>
                                <div className={styles.groupTitleCell}>
                                    <span className={styles.groupName}>{item.label}</span>
                                    <span className={styles.groupMeta}>
                                        {item.kind === 'provider'
                                            ? t('model_management.provider_group_hint', { defaultValue: '供应商' })
                                            : t('model_management.model_group_hint', { defaultValue: '模型分组' })}
                                    </span>
                                </div>
                                <span className={styles.countBadge}>
                                    {t('model_management.group_models_count', {
                                        defaultValue: '{{count}} 个模型',
                                        count: item.leafCount,
                                    })}
                                </span>
                            </div>
                        </td>
                    </tr>
                )
            }
            const firstAlias = row.aliases[0]
            const runtimeLabel = runtimeSummary(row, t)
            const notReadyLabel = row.notReadyReason
                ? t(`model_management.not_requestable_${row.notReadyReason}`, {
                      defaultValue: notRequestableFallback(row.notReadyReason, t),
                  })
                : ''
            const notReadyStatus =
                row.notReadyReason === 'ambiguous_alias'
                    ? t('model_management.requestable_unknown', { defaultValue: '待确认' })
                    : t('common.no')
            const ruleCount =
                (row.price?.conditional_rates?.length ?? 0) +
                (row.price?.modality_rates?.length ?? 0) +
                (row.price?.charge_rates?.length ?? 0)
            const priceSource = row.price ? priceSourceLabel(row.price, t) : ''
            const priceDetails = row.price ? priceTooltip(row.price, t) : ''
            return (
                <tr className={styles.modelRow}>
                    <td>
                        <div className={styles.treeCell} style={{ paddingLeft: item.depth * 14 }}>
                            {row.revision ? (
                                <input
                                    type="checkbox"
                                    checked={row.selected}
                                    disabled={Boolean(savingModel)}
                                    aria-label={t('prices_tools.select', { model: row.model })}
                                    onChange={() =>
                                        setSelected(previous => {
                                            const next = new Set(previous)
                                            if (next.has(row.model)) {
                                                next.delete(row.model)
                                            } else {
                                                next.add(row.model)
                                            }
                                            return next
                                        })
                                    }
                                />
                            ) : (
                                <span className={styles.matrixExpandSpacer} />
                            )}
                            <div className={styles.modelCell}>
                                <span className={styles.modelNameRow}>
                                    <span className={styles.modelName}>{row.model}</span>
                                    {row.userCreated ? (
                                        <span className={styles.userCreatedPill}>
                                            {t('model_management.status_user_created', { defaultValue: '用户新增' })}
                                        </span>
                                    ) : null}
                                    {row.runtimeOnly ? (
                                        <span className={styles.runtimeOnlyPill}>
                                            {t('model_management.status_runtime_only', { defaultValue: '运行时发现' })}
                                        </span>
                                    ) : null}
                                </span>
                                <span className={styles.modelMeta}>{modelSubtitle(row)}</span>
                                {row.runtimeIDs?.length > 0 && (
                                    <span className={styles.modelMeta}>
                                        {t('prices_tools.public_id')}: {row.runtimeIDs.join(', ')}
                                    </span>
                                )}
                                {row.billingPrices?.map(item => (
                                    <button
                                        type="button"
                                        className={styles.billingPrice}
                                        key={item.name}
                                        disabled={Boolean(savingModel)}
                                        onClick={() => openEditModal(row, item)}
                                    >
                                        {t('prices_tools.billing_id')}: {item.name} ·{' '}
                                        {!item.price || item.price.status === 'unpriced'
                                            ? t('model_management.price_status_unpriced')
                                            : t('common.edit')}
                                    </button>
                                ))}
                                <span className={styles.runtimeMeta} title={runtimeLabel}>
                                    {runtimeLabel}
                                </span>
                            </div>
                        </div>
                    </td>
                    <td className={styles.centerCell}>
                        <div className={styles.centerContent}>
                            <div className={styles.switchCell}>
                                <ToggleSwitch
                                    checked={row.enabled}
                                    disabled={Boolean(savingModel)}
                                    ariaLabel={t('model_management.enable_toggle', { defaultValue: '启用开关' })}
                                    onChange={value => handleSetModelEnabled(row, value)}
                                />
                            </div>
                        </div>
                    </td>
                    <td className={styles.centerCell}>
                        <div className={styles.centerContent}>
                            <div className={styles.requestableCell} title={notReadyLabel || undefined}>
                                <span
                                    className={`${styles.requestableBadge} ${
                                        row.runtimeReady ? styles.requestableYes : styles.requestableNo
                                    }`}
                                >
                                    {row.runtimeReady ? t('common.yes') : notReadyStatus}
                                </span>
                                {notReadyLabel ? (
                                    <span className={styles.requestableReason}>{notReadyLabel}</span>
                                ) : null}
                            </div>
                        </div>
                    </td>
                    <td className={styles.centerCell}>
                        <div className={styles.centerContent}>
                            {row.speedOptions.length > 0 ? (
                                <div className={styles.speedControl} title={t('model_management.speed_hint')}>
                                    <Select
                                        value={row.speed}
                                        options={row.speedOptions.map(value => ({
                                            value,
                                            label: t(`model_management.speed_${value}`),
                                        }))}
                                        ariaLabel={`${row.model} ${t('model_management.speed')}`}
                                        disabled={Boolean(savingModel)}
                                        onChange={value => handleSetModelSpeed(row, value)}
                                    />
                                    <span className={styles.muted}>
                                        {row.channel}
                                        {row.speed === 'ultrafast' && ' · Responses'}
                                    </span>
                                    <SpeedObservations model={row.model} />
                                </div>
                            ) : (
                                <span className={styles.muted}>
                                    {t('model_management.speed_unavailable')}
                                    {row.channel && ` · ${row.channel}`}
                                </span>
                            )}
                        </div>
                    </td>
                    <td className={styles.centerCell}>
                        <div className={styles.centerContent}>
                            {firstAlias ? (
                                <div className={styles.aliasCell} title={row.aliases.join('\n')}>
                                    <span>{firstAlias}</span>
                                    {row.aliases.length > 1 && (
                                        <span className={styles.aliasMore}>+{row.aliases.length - 1}</span>
                                    )}
                                </div>
                            ) : (
                                <span className={styles.muted}>{t('common.not_set')}</span>
                            )}
                        </div>
                    </td>
                    <td className={styles.centerCell}>
                        <div className={styles.centerContent}>
                            {row.price ? (
                                <div className={styles.priceCell} title={priceDetails}>
                                    {row.price.status === 'unpriced' && (
                                        <span className={`${styles.priceStatus} ${styles.priceStatusUnpriced}`}>
                                            {t('model_management.price_status_unpriced')}
                                        </span>
                                    )}
                                    {SPEED_RATE_BUCKETS.map(([bucket, label]) => {
                                        const value =
                                            row.price?.[bucket] ??
                                            (bucket === 'cache_read' ? row.price?.cache : undefined)
                                        if (typeof value !== 'number') {
                                            return null
                                        }
                                        return (
                                            <span className={styles.priceItem} key={bucket}>
                                                <span>
                                                    {t(`model_management.${label}_short`, {
                                                        defaultValue: PRICE_SHORT_LABELS[bucket],
                                                    })}
                                                </span>
                                                <strong>${value.toFixed(4)}</strong>
                                            </span>
                                        )
                                    })}
                                    {ruleCount > 0 && (
                                        <span className={styles.muted}>
                                            {t('model_management.price_rules_count', {
                                                defaultValue: '{{count}} 条条件或附加费用规则',
                                                count: ruleCount,
                                            })}
                                        </span>
                                    )}
                                    {row.price.speed_rates && row.price.speed_rates.length > 0 && (
                                        <span className={styles.muted}>
                                            {t('model_management.speed_rates_count', {
                                                count: row.price.speed_rates.length,
                                            })}
                                        </span>
                                    )}
                                    {row.price.source && (
                                        <a
                                            className={styles.priceSource}
                                            href={row.price.source}
                                            target="_blank"
                                            rel="noreferrer"
                                            title={row.price.source}
                                        >
                                            {priceSource || t('model_management.price_source')}
                                        </a>
                                    )}
                                </div>
                            ) : (
                                <span className={styles.unconfigured}>
                                    {t('model_management.price_unconfigured', { defaultValue: '未配置价格' })}
                                </span>
                            )}
                        </div>
                    </td>
                    <td className={styles.centerCell}>
                        <div className={styles.centerContent}>
                            <div className={styles.rowActions}>
                                <RoutingPreview model={row.model} disabled={Boolean(savingModel)} />
                                <Button
                                    variant="secondary"
                                    size="xs"
                                    onClick={() => openEditModal(row)}
                                    disabled={Boolean(savingModel)}
                                >
                                    {t('common.edit')}
                                </Button>
                                {!row.runtimeOnly && (
                                    <Button
                                        variant="danger"
                                        size="xs"
                                        onClick={() => deleteModel(row)}
                                        disabled={Boolean(savingModel)}
                                    >
                                        {t('common.delete')}
                                    </Button>
                                )}
                            </div>
                        </div>
                    </td>
                </tr>
            )
        },
        [
            deleteModel,
            handleSetModelSpeed,
            effectiveCollapsedRows,
            handleSetModelEnabled,
            isTreeSearchActive,
            modelColumns.length,
            openEditModal,
            savingModel,
            t,
            toggleTreeRow,
        ]
    )

    const currentUpdateChange = updateChanges[updatePage] ?? null
    const currentChoice = currentUpdateChange ? choices.get(currentUpdateChange.id) : undefined
    const changeChoice = (field: keyof DefaultChoice, checked: boolean) => {
        if (!currentUpdateChange) {
            return
        }
        setChoices(previous =>
            new Map(previous).set(currentUpdateChange.id, {
                definition: false,
                price: false,
                ...previous.get(currentUpdateChange.id),
                [field]: checked,
            })
        )
    }
    const definitionEdited =
        editDraft &&
        (['provider', 'channel', 'group', 'displayName', 'enabled'] as const).some(
            field => editDraft[field] !== editDraft.original[field]
        )
    const showModelChange =
        currentUpdateChange?.type !== 'changed_default' &&
        (currentUpdateChange?.current || currentUpdateChange?.default)
    const modelChange = showModelChange
        ? { model: { current: currentUpdateChange.current, default: currentUpdateChange.default } }
        : undefined
    const updateFields = { ...modelChange, ...currentUpdateChange?.fields }

    const renderUpdate = () => {
        if (updateLoading) {
            return (
                <div className={styles.inlineHint} role="status">
                    {t('common.loading')}
                </div>
            )
        }
        if (updateError !== null) {
            return (
                <div className={styles.recoveryWarning} role="alert">
                    <strong>
                        {t('model_management.default_update_preview_failed', {
                            defaultValue: '无法读取默认更新预览',
                        })}
                    </strong>
                    {updateError && <span>{updateError}</span>}
                    <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                            setChoices(new Map())
                            setUpdatePage(0)
                            setSkippedUpdateIds(new Set())
                            return loadDefaultUpdatePreview()
                        }}
                    >
                        {t('common.retry')}
                    </Button>
                </div>
            )
        }
        if (currentUpdateChange) {
            const retiring = currentUpdateChange.type === 'default_removed_upstream'
            return (
                <div className={styles.updateCard}>
                    <div className={styles.updateHeader}>
                        <h3>{currentUpdateChange.name}</h3>
                        <span className={styles.countBadge}>
                            {t('model_management.default_update_page', {
                                defaultValue: '{{current}} / {{total}}',
                                current: updatePage + 1,
                                total: updateChanges.length,
                            })}
                        </span>
                    </div>
                    <div className={styles.bulkTools}>
                        <span>{t(`prices_tools.${currentUpdateChange.type}`)}</span>
                        {currentUpdateChange.custom && <strong>{t('prices_tools.custom')}</strong>}
                        {currentUpdateChange.unpriced && <strong>{t('model_management.price_status_unpriced')}</strong>}
                        {updatePreview?.selective && hasDefinitionChange(currentUpdateChange) && (
                            <label>
                                <input
                                    type="checkbox"
                                    disabled={updateApplying}
                                    checked={currentChoice?.definition ?? false}
                                    onChange={event => changeChoice('definition', event.target.checked)}
                                />
                                {retiring ? t('prices_tools.retire') : t('prices_tools.use_definition')}
                            </label>
                        )}
                        {updatePreview?.selective && Boolean(currentUpdateChange.fields?.price?.default) && (
                            <label>
                                <input
                                    type="checkbox"
                                    disabled={updateApplying}
                                    checked={currentChoice?.price ?? false}
                                    onChange={event => changeChoice('price', event.target.checked)}
                                />
                                {t('prices_tools.use_price')}
                            </label>
                        )}
                    </div>
                    <div className={styles.fieldChanges}>
                        <div className={styles.fieldChangeHeader}>
                            <span>{t('model_management.field_property', { defaultValue: '配置项' })}</span>
                            <span>{t('model_management.current_value', { defaultValue: '当前' })}</span>
                            <span>{t('model_management.default_value', { defaultValue: '默认' })}</span>
                        </div>
                        {Object.entries(updateFields).map(([field, change]) => (
                            <div className={styles.fieldChange} key={field}>
                                <span className={styles.fieldName}>
                                    {field === 'model'
                                        ? t('model_management.model', { defaultValue: '模型' })
                                        : fieldFallback(field, t)}
                                </span>
                                <pre>{stringifyValue(change.current)}</pre>
                                <pre>{stringifyValue(change.default)}</pre>
                            </div>
                        ))}
                    </div>
                    <div className={styles.updateDecisionBar}>
                        <Button
                            variant="secondary"
                            onClick={() => {
                                setChoices(previous => {
                                    const next = new Map(previous)
                                    next.delete(currentUpdateChange.id)
                                    return next
                                })
                                return applyDefaultUpdate(
                                    currentUpdateChange,
                                    secondaryActionForChange(currentUpdateChange)
                                )
                            }}
                            loading={updateApplying}
                        >
                            {t('model_management.default_update_keep')}
                        </Button>
                        {!updatePreview?.selective && (
                            <Button
                                variant="primary"
                                className={styles.updatePrimaryAction}
                                onClick={() =>
                                    showConfirmation({
                                        title: currentUpdateChange.name,
                                        message: t('prices_tools.legacy'),
                                        onConfirm: () =>
                                            applyDefaultUpdate(
                                                currentUpdateChange,
                                                retiring ? 'remove_default' : 'use_default'
                                            ),
                                    })
                                }
                                loading={updateApplying}
                            >
                                {retiring
                                    ? t('model_management.default_update_remove')
                                    : t('model_management.default_update_use_default')}
                            </Button>
                        )}
                    </div>
                </div>
            )
        }
        if (updateFilter !== 'all') {
            return <div className={styles.inlineHint}>{t('model_management.search_empty')}</div>
        }
        if (skippedUpdateIds.size > 0) {
            return (
                <div className={styles.inlineHint} role="status">
                    {t('model_management.default_update_reviewed', {
                        defaultValue: '本次查看的默认更新已处理完毕',
                    })}
                </div>
            )
        }
        return (
            <div className={styles.inlineHint}>
                <strong>{t('model_management.default_update_empty', { defaultValue: '没有默认模型更新' })}</strong>
                <span>
                    {t('model_management.default_update_empty_hint', {
                        defaultValue: '当前 models.json 已经覆盖最新默认基线',
                    })}
                </span>
            </div>
        )
    }

    return (
        <div className={styles.page}>
            <div className={styles.header}>
                <div>
                    <h1>{t('model_management.title')}</h1>
                    <p>{t('model_management.subtitle')}</p>
                </div>
                <div className={styles.headerActions}>
                    <Button variant="secondary" onClick={() => navigate('/models/oauth-aliases')}>
                        {t('config_management.oauth_aliases_title')}
                    </Button>
                    <Button variant="secondary" onClick={loadAll} loading={loading}>
                        {t('common.refresh')}
                    </Button>
                    <Button variant="secondary" onClick={openDefaultUpdateModal} loading={updateLoading}>
                        {t('model_management.default_update_button', { defaultValue: '检查默认更新' })}
                    </Button>
                    <Button
                        variant="primary"
                        onClick={() =>
                            setAddDraft({
                                model: '',
                                displayName: '',
                                provider: '',
                                channel: '',
                                group: '',
                                aliasesText: '',
                                prompt: '',
                                completion: '',
                                cacheRead: '',
                                cacheWrite: '',
                                cacheWrite5m: '',
                                cacheWrite1h: '',
                                cacheWrite30m: '',
                                cacheWrite12h: '',
                                priceRules: priceRulesToInputs(null, true),
                                speedRates: [],
                            })
                        }
                    >
                        {t('model_management.add_model')}
                    </Button>
                </div>
            </div>

            <CostRecalculationCard refreshKey={recalculationRefresh} />

            {catalogMeta?.recovered_from_previous && (
                <div className={styles.recoveryWarning} role="status">
                    <strong>{t('model_management.recovery_warning_title')}</strong>
                    <span>{t('model_management.recovery_warning_detail')}</span>
                    {catalogMeta.current_error ? (
                        <code>
                            {t('model_management.recovery_warning_error')}: {catalogMeta.current_error}
                        </code>
                    ) : null}
                </div>
            )}

            <div className={styles.statsGrid}>
                <Card
                    className={styles.statCard}
                    title={t('model_management.provider_count', { defaultValue: '供应商' })}
                >
                    <strong>{modelTree.length}</strong>
                    <span>{t('model_management.provider_count_hint', { defaultValue: '按模型所属供应商分组' })}</span>
                </Card>
                <Card
                    className={styles.statCard}
                    title={t('model_management.requestable_models', { defaultValue: '运行就绪模型' })}
                >
                    <strong>{runtimeReadyCount}</strong>
                    <span>
                        {t('model_management.requestable_summary', {
                            defaultValue: '已启用且有可用凭证；实际访问以调用方的 API Key 和可选凭证为准',
                        })}
                    </span>
                    <span>
                        {t('model_management.enabled_summary', {
                            defaultValue: '{{enabled}} 个启用，{{disabled}} 个停用',
                            enabled: enabledCount,
                            disabled: disabledCount,
                        })}
                    </span>
                </Card>
                <Card
                    className={styles.statCard}
                    title={t('model_management.total_models', { defaultValue: '模型总数' })}
                >
                    <strong>{modelRows.length}</strong>
                    <span>
                        {t('model_management.total_models_hint', {
                            defaultValue: '合并 models.json 与运行时发现的模型',
                        })}
                    </span>
                    <span>
                        {t('model_management.user_created_summary', {
                            defaultValue: '{{count}} 个用户新增',
                            count: userCreatedCount,
                        })}
                    </span>
                </Card>
            </div>

            <details className={styles.callGuideDisclosure}>
                <summary>
                    <span>{t('model_management.image_call_title')}</span>
                    <code>POST /v1/images/generations</code>
                    <code>POST /v1/images/edits</code>
                </summary>
                <div className={styles.callGuideContent}>
                    <div>
                        <span className={styles.callGuideLabel}>{t('model_management.image_call_endpoint_label')}</span>
                        <span className={styles.callGuideText}>{t('model_management.image_call_endpoint_desc')}</span>
                    </div>
                    <div>
                        <span className={styles.callGuideLabel}>{t('model_management.image_call_token_label')}</span>
                        <span className={styles.callGuideText}>{t('model_management.image_call_token_desc')}</span>
                    </div>
                    <div>
                        <span className={styles.callGuideLabel}>{t('model_management.image_call_config_label')}</span>
                        <span className={styles.callGuideText}>{t('model_management.image_call_config_desc')}</span>
                    </div>
                </div>
            </details>

            <Card
                className={styles.modelMatrixCard}
                title={t('model_management.model_table_title', { defaultValue: '模型与价格记录' })}
            >
                {error !== null && catalogMeta && (
                    <div className={styles.recoveryWarning} role="alert">
                        <strong>
                            {t('model_management.refresh_failed_stale', {
                                defaultValue: '刷新失败，仍显示上次读取的模型目录',
                            })}
                        </strong>
                        {error && <span>{error}</span>}
                        <Button variant="secondary" size="sm" loading={loading} onClick={loadAll}>
                            {t('common.retry')}
                        </Button>
                    </div>
                )}
                <Sheet
                    rows={visibleTreeTableRows}
                    pagination
                    defaultPageSize={25}
                    getPageContext={getModelTreePageContext}
                    pageScope={`${unpricedOnly}:${searchValue.trim().toLowerCase()}`}
                    columns={modelColumns}
                    rowKey={item => item.key}
                    status={treeStatus}
                    errorMessage={error ?? undefined}
                    onRetry={loadAll}
                    emptyText={treeEmptyText}
                    emptyHint={treeEmptyHint}
                    skeletonRowCount={8}
                    summaryContent={
                        <div className={styles.treeSummary}>
                            <span className={styles.treeMeta}>
                                {t('model_management.matrix_summary', {
                                    defaultValue:
                                        '{{providers}} 个供应商 · {{total}} 个模型 · ' +
                                        '{{requestable}} 个运行就绪 · {{enabled}} 个启用',
                                    providers: modelTree.length,
                                    total: modelRows.length,
                                    requestable: runtimeReadyCount,
                                    enabled: enabledCount,
                                })}
                            </span>
                            <span className={styles.sourceHelp}>
                                {t('model_management.source_help', {
                                    defaultValue:
                                        '目录包含已保存和运行时发现的模型，价格只用于计费；' +
                                        '实际访问以调用方的 API Key 和可选凭证为准',
                                })}
                            </span>
                        </div>
                    }
                    toolbarContent={
                        <div className={styles.bulkTools}>
                            <div className={styles.matrixSearch}>
                                <Input
                                    value={searchValue}
                                    onChange={event => setSearchValue(event.target.value)}
                                    placeholder={t('model_management.search_placeholder')}
                                />
                            </div>
                            <label>
                                <input
                                    type="checkbox"
                                    checked={unpricedOnly}
                                    onChange={event => {
                                        const query = new URLSearchParams(location.search)
                                        if (event.target.checked) {
                                            query.set('unpriced', '1')
                                        } else {
                                            query.delete('unpriced')
                                        }
                                        void navigate({ search: query.toString() }, { replace: true })
                                    }}
                                />{' '}
                                {t('prices_tools.unpriced')}
                            </label>
                            {catalogMeta?.impact_revision && (
                                <>
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        disabled={!filteredNames.length || refreshing}
                                        onClick={() =>
                                            setSelected(previous => new Set([...previous, ...filteredNames]))
                                        }
                                    >
                                        {t('prices_tools.select_all', { count: filteredNames.length })}
                                    </Button>
                                    {selectedRows.length > 0 && (
                                        <>
                                            <span role="status">
                                                {t('prices_tools.selected', { count: selectedRows.length })}
                                            </span>
                                            <Button
                                                variant="secondary"
                                                size="sm"
                                                disabled={refreshing || selectedRows.every(row => row.enabled)}
                                                onClick={() => reviewEnabled(true)}
                                            >
                                                {t('prices_tools.enable')}
                                            </Button>
                                            <Button
                                                variant="danger"
                                                size="sm"
                                                disabled={refreshing || selectedRows.every(row => !row.enabled)}
                                                onClick={() => reviewEnabled(false)}
                                            >
                                                {t('prices_tools.disable')}
                                            </Button>
                                            <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
                                                {t('prices_tools.clear')}
                                            </Button>
                                        </>
                                    )}
                                </>
                            )}
                        </div>
                    }
                    tableWrapClassName={styles.modelMatrixWrap}
                    tableClassName={styles.modelMatrix}
                    refreshing={refreshing}
                    refreshingText={t('common.loading')}
                    colGroup={
                        <colgroup>
                            <col />
                            <col className={styles.enabledCol} />
                            <col className={styles.requestableCol} />
                            <col className={styles.speedCol} />
                            <col className={styles.aliasCol} />
                            <col className={styles.priceCol} />
                            <col className={styles.actionsCol} />
                        </colgroup>
                    }
                    renderRow={renderModelTreeRow}
                />
            </Card>

            <Modal
                open={editDraft !== null}
                title={editDraft?.originalModel ?? ''}
                onClose={() => setEditDraft(null)}
                closeDisabled={Boolean(savingModel)}
                width={720}
                footer={
                    <div className={styles.modalActions}>
                        <Button variant="secondary" onClick={() => setEditDraft(null)} disabled={Boolean(savingModel)}>
                            {t('common.cancel')}
                        </Button>
                        <Button
                            variant="secondary"
                            disabled={Boolean(definitionEdited) || Boolean(savingModel)}
                            onClick={() => saveEdit('future')}
                        >
                            {t('prices_tools.future')}
                        </Button>
                        <Button
                            variant="primary"
                            onClick={() => {
                                if (editDraft?.revision) {
                                    return saveEdit('review')
                                }
                                showConfirmation({
                                    title: t('prices_tools.review_title'),
                                    message: t('prices_tools.legacy'),
                                    onConfirm: () => saveEdit('legacy'),
                                })
                            }}
                            loading={Boolean(savingModel)}
                        >
                            {editDraft?.billingOnly ? t('prices_tools.preview') : t('prices_tools.save_review')}
                        </Button>
                    </div>
                }
            >
                {editDraft && (
                    <div className={styles.modalBody}>
                        <Input
                            label={editDraft.billingOnly ? t('prices_tools.billing_id') : t('model_management.model')}
                            value={editDraft.model}
                            disabled
                            onChange={() => {}}
                        />
                        <span className={styles.muted}>{t('prices_tools.future_hint')}</span>
                        {editDraft.originalPrice?.status === 'unpriced' && (
                            <div className={styles.inlineHint}>
                                <strong>{t('model_management.price_status_unpriced')}</strong>
                                {editDraft.originalPrice.unpriced_reason}
                                <span>{t('prices_tools.custom_price')}</span>
                            </div>
                        )}
                        {definitionEdited && (
                            <span className={styles.muted}>{t('prices_tools.definition_edited')}</span>
                        )}
                        {!editDraft.billingOnly && (
                            <div className={styles.formGrid}>
                                <Input
                                    label={t('model_management.display_name', { defaultValue: '页面显示名' })}
                                    value={editDraft.displayName}
                                    placeholder={editDraft.model}
                                    onChange={event => updateEditDraft({ displayName: event.target.value })}
                                />
                                <Input
                                    label={t('model_management.provider', { defaultValue: '供应商' })}
                                    value={editDraft.provider}
                                    onChange={event => updateEditDraft({ provider: event.target.value })}
                                />
                                <Input
                                    label={t('model_management.channel', { defaultValue: '接入类型' })}
                                    value={editDraft.channel}
                                    onChange={event => updateEditDraft({ channel: event.target.value })}
                                />
                                <Input
                                    label={t('model_management.model_group', { defaultValue: '模型分组' })}
                                    value={editDraft.group}
                                    list="model-management-group-options"
                                    onChange={event => updateEditDraft({ group: event.target.value })}
                                />
                            </div>
                        )}
                        <div className={styles.formGrid}>
                            <Input
                                label={`${t('model_management.prompt_price')} ($/1M)`}
                                value={editDraft.prompt}
                                type="number"
                                step="0.0001"
                                placeholder={t('model_management.price_empty_placeholder')}
                                onChange={event => updateEditDraft({ prompt: event.target.value })}
                            />
                            <Input
                                label={`${t('model_management.completion_price')} ($/1M)`}
                                value={editDraft.completion}
                                type="number"
                                step="0.0001"
                                placeholder={t('model_management.price_empty_placeholder')}
                                onChange={event => updateEditDraft({ completion: event.target.value })}
                            />
                            <Input
                                label={`${t('model_management.cache_read_price')} ($/1M)`}
                                value={editDraft.cacheRead}
                                type="number"
                                step="0.0001"
                                placeholder={t('model_management.price_empty_placeholder')}
                                onChange={event => updateEditDraft({ cacheRead: event.target.value })}
                            />
                            <Input
                                label={`${t('model_management.cache_write_price')} ($/1M)`}
                                value={editDraft.cacheWrite}
                                type="number"
                                step="0.0001"
                                placeholder={t('model_management.price_empty_placeholder')}
                                onChange={event => updateEditDraft({ cacheWrite: event.target.value })}
                            />
                            <Input
                                label={`${t('model_management.cache_write_5m_price')} ($/1M)`}
                                value={editDraft.cacheWrite5m}
                                type="number"
                                step="0.0001"
                                placeholder={t('model_management.price_empty_placeholder')}
                                onChange={event => updateEditDraft({ cacheWrite5m: event.target.value })}
                            />
                            <Input
                                label={`${t('model_management.cache_write_1h_price')} ($/1M)`}
                                value={editDraft.cacheWrite1h}
                                type="number"
                                step="0.0001"
                                placeholder={t('model_management.price_empty_placeholder')}
                                onChange={event => updateEditDraft({ cacheWrite1h: event.target.value })}
                            />
                            <Input
                                label={`${t('model_management.cache_write_30m_price', {
                                    defaultValue: '30 分钟缓存写入',
                                })} ($/1M)`}
                                value={editDraft.cacheWrite30m}
                                type="number"
                                min="0"
                                step="any"
                                placeholder={t('model_management.price_empty_placeholder')}
                                onChange={event => updateEditDraft({ cacheWrite30m: event.target.value })}
                            />
                            <Input
                                label={`${t('model_management.cache_write_12h_price', {
                                    defaultValue: '12 小时缓存写入',
                                })} ($/1M)`}
                                value={editDraft.cacheWrite12h}
                                type="number"
                                min="0"
                                step="any"
                                placeholder={t('model_management.price_empty_placeholder')}
                                onChange={event => updateEditDraft({ cacheWrite12h: event.target.value })}
                            />
                        </div>
                        <ModelPriceRulesEditor
                            value={editDraft.priceRules}
                            onChange={priceRules => updateEditDraft({ priceRules })}
                            disabled={Boolean(savingModel)}
                            t={t}
                        />
                        <SpeedRateEditor
                            rules={editDraft.speedRates}
                            onChange={speedRates => updateEditDraft({ speedRates })}
                            disabled={Boolean(savingModel)}
                            t={t}
                        />
                        {!editDraft.billingOnly && (
                            <>
                                <div className={styles.inlineHint}>
                                    <strong>{t('model_management.alias', { defaultValue: '别名' })}</strong>
                                    <span>{editDraft.aliases.join(', ') || t('common.not_set')}</span>
                                    <span>
                                        {t('model_management.alias_edit_hint', {
                                            defaultValue: '在「OAuth 模型别名」页面按接入类型编辑别名',
                                        })}
                                    </span>
                                </div>
                                <div className={styles.inlineHint}>
                                    {editDraft.runtimeOnly ? (
                                        <>
                                            <strong>
                                                {t('model_management.status_runtime_only', {
                                                    defaultValue: '运行时发现',
                                                })}
                                            </strong>
                                            <span>{t('prices_tools.runtime_hint')}</span>
                                        </>
                                    ) : (
                                        <>
                                            <strong>
                                                {editDraft.userCreated
                                                    ? t('model_management.status_user_created', {
                                                          defaultValue: '用户新增',
                                                      })
                                                    : t('model_management.status_default_model', {
                                                          defaultValue: '默认模型',
                                                      })}
                                            </strong>
                                            <span>
                                                {editDraft.runtimeAvailable
                                                    ? t('model_management.enable_runtime_hint', {
                                                          defaultValue: '启用且有可用凭证时，模型会显示运行就绪',
                                                      })
                                                    : t('model_management.enable_not_runtime_hint', {
                                                          defaultValue: '当前服务暂不可请求；仍可先保存启用状态',
                                                      })}
                                            </span>
                                        </>
                                    )}
                                    <ToggleSwitch
                                        checked={editDraft.enabled}
                                        label={t('model_management.enable_toggle', { defaultValue: '启用开关' })}
                                        onChange={value => updateEditDraft({ enabled: value })}
                                    />
                                </div>
                            </>
                        )}
                    </div>
                )}
            </Modal>

            {priceReview && (
                <CostRecalculationReview
                    candidate={priceReview}
                    onClose={() => setPriceReview(null)}
                    onConfirm={review => saveEdit('review', review)}
                    saving={Boolean(savingModel)}
                />
            )}

            <Modal
                open={addDraft !== null}
                title={t('model_management.add_model')}
                onClose={() => setAddDraft(null)}
                closeDisabled={Boolean(savingModel)}
                width={620}
                footer={
                    <div className={styles.modalActions}>
                        <Button variant="secondary" onClick={() => setAddDraft(null)} disabled={Boolean(savingModel)}>
                            {t('common.cancel')}
                        </Button>
                        <Button variant="primary" onClick={handleAddModel} loading={Boolean(savingModel)}>
                            {t('common.save')}
                        </Button>
                    </div>
                }
            >
                {addDraft ? (
                    <div className={styles.modalBody}>
                        <Input
                            label={t('model_management.model')}
                            value={addDraft.model}
                            placeholder={t('model_management.model_placeholder', {
                                defaultValue: '例如 gpt-5.5-mini 或 vendor-model-name',
                            })}
                            onChange={event => updateAddDraft({ model: event.target.value })}
                        />
                        <div className={styles.formGrid}>
                            <Input
                                label={t('model_management.display_name', { defaultValue: '页面显示名' })}
                                value={addDraft.displayName}
                                onChange={event => updateAddDraft({ displayName: event.target.value })}
                            />
                            <Input
                                label={t('model_management.provider', { defaultValue: '供应商' })}
                                value={addDraft.provider}
                                onChange={event => updateAddDraft({ provider: event.target.value })}
                            />
                            <Input
                                label={t('model_management.channel', { defaultValue: '接入类型' })}
                                value={addDraft.channel}
                                onChange={event => updateAddDraft({ channel: event.target.value })}
                            />
                            <Input
                                label={t('model_management.model_group', { defaultValue: '模型分组' })}
                                value={addDraft.group}
                                list="model-management-group-options"
                                placeholder={t('model_management.model_group_auto_placeholder', {
                                    defaultValue: '留空按规则自动分组，例如 Gemini Other',
                                })}
                                onChange={event => updateAddDraft({ group: event.target.value })}
                            />
                        </div>
                        <div className={styles.formGrid}>
                            <Input
                                label={`${t('model_management.prompt_price')} ($/1M)`}
                                value={addDraft.prompt}
                                type="number"
                                step="0.0001"
                                placeholder={t('model_management.price_empty_placeholder')}
                                onChange={event => updateAddDraft({ prompt: event.target.value })}
                            />
                            <Input
                                label={`${t('model_management.completion_price')} ($/1M)`}
                                value={addDraft.completion}
                                type="number"
                                step="0.0001"
                                placeholder={t('model_management.price_empty_placeholder')}
                                onChange={event => updateAddDraft({ completion: event.target.value })}
                            />
                            <Input
                                label={`${t('model_management.cache_read_price')} ($/1M)`}
                                value={addDraft.cacheRead}
                                type="number"
                                step="0.0001"
                                placeholder={t('model_management.price_empty_placeholder')}
                                onChange={event => updateAddDraft({ cacheRead: event.target.value })}
                            />
                            <Input
                                label={`${t('model_management.cache_write_price')} ($/1M)`}
                                value={addDraft.cacheWrite}
                                type="number"
                                step="0.0001"
                                placeholder={t('model_management.price_empty_placeholder')}
                                onChange={event => updateAddDraft({ cacheWrite: event.target.value })}
                            />
                            <Input
                                label={`${t('model_management.cache_write_5m_price')} ($/1M)`}
                                value={addDraft.cacheWrite5m}
                                type="number"
                                step="0.0001"
                                placeholder={t('model_management.price_empty_placeholder')}
                                onChange={event => updateAddDraft({ cacheWrite5m: event.target.value })}
                            />
                            <Input
                                label={`${t('model_management.cache_write_1h_price')} ($/1M)`}
                                value={addDraft.cacheWrite1h}
                                type="number"
                                step="0.0001"
                                placeholder={t('model_management.price_empty_placeholder')}
                                onChange={event => updateAddDraft({ cacheWrite1h: event.target.value })}
                            />
                            <Input
                                label={`${t('model_management.cache_write_30m_price', {
                                    defaultValue: '30 分钟缓存写入',
                                })} ($/1M)`}
                                value={addDraft.cacheWrite30m}
                                type="number"
                                min="0"
                                step="any"
                                placeholder={t('model_management.price_empty_placeholder')}
                                onChange={event => updateAddDraft({ cacheWrite30m: event.target.value })}
                            />
                            <Input
                                label={`${t('model_management.cache_write_12h_price', {
                                    defaultValue: '12 小时缓存写入',
                                })} ($/1M)`}
                                value={addDraft.cacheWrite12h}
                                type="number"
                                min="0"
                                step="any"
                                placeholder={t('model_management.price_empty_placeholder')}
                                onChange={event => updateAddDraft({ cacheWrite12h: event.target.value })}
                            />
                        </div>
                        <ModelPriceRulesEditor
                            value={addDraft.priceRules}
                            onChange={priceRules => updateAddDraft({ priceRules })}
                            disabled={Boolean(savingModel)}
                            t={t}
                        />
                        <SpeedRateEditor
                            rules={addDraft.speedRates}
                            onChange={speedRates => updateAddDraft({ speedRates })}
                            disabled={Boolean(savingModel)}
                            t={t}
                        />
                        <label className={styles.textareaField}>
                            <span>{t('model_management.alias', { defaultValue: '别名' })}</span>
                            <textarea
                                value={addDraft.aliasesText}
                                placeholder={t('model_management.alias_textarea_placeholder', {
                                    defaultValue: '每行一个别名，也可以用逗号分隔',
                                })}
                                onChange={event => updateAddDraft({ aliasesText: event.target.value })}
                            />
                        </label>
                        <div className={styles.inlineHint}>
                            <strong>
                                {t('model_management.add_model_disabled_hint_title', {
                                    defaultValue: '新增模型默认停用',
                                })}
                            </strong>
                            <span>
                                {t('model_management.add_model_disabled_hint', {
                                    defaultValue:
                                        '新增后会保存到 models.json；启用后若当前服务支持且未被访问规则限制，才会变为可请求',
                                })}
                            </span>
                        </div>
                    </div>
                ) : null}
            </Modal>

            <Modal
                open={updateModalOpen}
                title={t('model_management.default_update_title', { defaultValue: '默认模型更新' })}
                onClose={() => setUpdateModalOpen(false)}
                closeDisabled={updateApplying}
                width={780}
                footer={
                    <div className={styles.updateFooter}>
                        <Button variant="secondary" onClick={() => setUpdateModalOpen(false)} disabled={updateApplying}>
                            {t('common.close')}
                        </Button>
                        {updatePreview?.selective && (
                            <Button disabled={updateApplying || decisions.length === 0} onClick={reviewDefaults}>
                                {t('prices_tools.review_defaults', { count: decisions.length })}
                            </Button>
                        )}
                        {currentUpdateChange ? (
                            <div className={styles.updatePager}>
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    disabled={updatePage <= 0 || updateApplying}
                                    onClick={() => setUpdatePage(page => Math.max(0, page - 1))}
                                >
                                    {t('common.back')}
                                </Button>
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    disabled={updatePage >= updateChanges.length - 1 || updateApplying}
                                    onClick={() => setUpdatePage(page => Math.min(updateChanges.length - 1, page + 1))}
                                >
                                    {t('model_management.default_update_next', { defaultValue: '下一项' })}
                                </Button>
                            </div>
                        ) : null}
                    </div>
                }
            >
                <div className={styles.modalBody}>
                    {updatePreview && updatePreview.changes.length > 0 && (
                        <div className={styles.bulkTools}>
                            <Select
                                value={updateFilter}
                                ariaLabel={t('prices_tools.filter')}
                                options={(
                                    [
                                        'all',
                                        'unpriced',
                                        'new_default',
                                        'changed_default',
                                        'custom',
                                        'restore_removed_default',
                                        'default_removed_upstream',
                                    ] as const
                                ).map(value => ({ value, label: t(`prices_tools.${value}`) }))}
                                disabled={updateApplying}
                                onChange={value => {
                                    setUpdateFilter(value as UpdateFilter)
                                    setUpdatePage(0)
                                }}
                            />
                            {updatePreview.selective && (
                                <>
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        disabled={updateApplying || !updateChanges.length}
                                        onClick={() =>
                                            setChoices(previous => selectMissingPrices(updateChanges, previous))
                                        }
                                    >
                                        {t('prices_tools.select_missing')}
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        disabled={updateApplying || !decisions.length}
                                        onClick={() => setChoices(new Map())}
                                    >
                                        {t('prices_tools.clear')}
                                    </Button>
                                </>
                            )}
                        </div>
                    )}
                    {renderUpdate()}
                </div>
            </Modal>

            <datalist id="model-management-group-options">
                {groupOptions.map(option => (
                    <option value={option} key={option} />
                ))}
            </datalist>
        </div>
    )
}

import type {
    ModelCatalogApplyDecision,
    ModelCatalogDefaultUpdateChange,
    ModelCatalogPrice,
} from '@/services/api/models'

export type DefaultChoice = { definition: boolean; price: boolean }
export type UpdateFilter =
    | 'all'
    | 'unpriced'
    | 'new_default'
    | 'changed_default'
    | 'custom'
    | 'restore_removed_default'
    | 'default_removed_upstream'

export function matchesUpdate(change: ModelCatalogDefaultUpdateChange, filter: UpdateFilter) {
    if (filter === 'all') {
        return true
    }
    if (filter === 'unpriced' || filter === 'custom') {
        return Boolean(change[filter])
    }
    return change.type === filter
}

export function hasDefinitionChange(change: ModelCatalogDefaultUpdateChange) {
    return (
        change.type === 'default_removed_upstream' ||
        Boolean(
            change.default &&
            (change.type !== 'changed_default' || Object.keys(change.fields ?? {}).some(key => key !== 'price'))
        )
    )
}

export function defaultDecisions(changes: ModelCatalogDefaultUpdateChange[], choices: Map<string, DefaultChoice>) {
    const decisions: ModelCatalogApplyDecision[] = []
    for (const change of changes) {
        const choice = choices.get(change.id)
        const definition = choice?.definition && hasDefinitionChange(change)
        const price = choice?.price && Boolean(change.fields?.price?.default)
        if (definition) {
            const retire = change.type === 'default_removed_upstream'
            const action = retire ? 'remove_definition' : 'use_definition'
            const withPrice = retire ? 'remove_default' : 'use_default'
            decisions.push({ name: change.name, action: price ? withPrice : action })
        } else if (price) {
            decisions.push({ name: change.name, action: 'use_price' })
        }
    }
    return decisions
}

export function selectMissingPrices(changes: ModelCatalogDefaultUpdateChange[], previous: Map<string, DefaultChoice>) {
    const next = new Map(previous)
    for (const change of changes) {
        const price = change.fields?.price?.default as ModelCatalogPrice | undefined
        const removed = change.type === 'restore_removed_default' || change.type === 'default_removed_upstream'
        const canFill = change.unpriced && !change.custom && !removed
        if (canFill && price && price.status !== 'unpriced') {
            next.set(change.id, { definition: Boolean(previous.get(change.id)?.definition), price: true })
        }
    }
    return next
}

import type { ModelEntry } from '@/components/ui/modelInputListUtils'
import type { ModelInfo } from '@/utils/models'

export function supportsTextProbe(entry: ModelEntry): boolean {
    if (
        entry.image ||
        (entry.outputModalities?.length && !entry.outputModalities.some(value => value.trim().toLowerCase() === 'text'))
    ) {
        return false
    }
    return !/(?:^|\/)(?:gpt-image|chatgpt-image|dall-e|muse-image|grok-imagine-image|grok-2-image|imagen)(?:-|$)/i.test(
        entry.name.trim()
    )
}

export function buildProviderAutoFetchSignature(
    endpoint: string,
    credentialGeneration: number,
    authIndex: string
): string {
    return JSON.stringify({ endpoint, credentialGeneration, authIndex })
}

export function canApplyDiscoveredModels(
    selectedCount: number,
    disableControls: boolean,
    saving: boolean,
    fetching: boolean
): boolean {
    const busy = disableControls || saving || fetching
    return selectedCount > 0 && !busy
}

export function filterProviderDiscoveryModels(models: ModelInfo[], search: string): ModelInfo[] {
    const query = search.trim().toLowerCase()
    if (!query) {
        return models
    }
    return models.filter(({ name, alias, displayName, description }) =>
        [name, alias, displayName, description].some(value => value?.toLowerCase().includes(query))
    )
}

export function findMissingProviderModelNames(
    entries: ModelEntry[],
    discoveredModels: ModelInfo[],
    normalizeName: (name: string) => string = name => name.trim()
): Set<string> {
    const configured = new Set(entries.map(entry => normalizeName(entry.name)).filter(Boolean))
    const missing = new Set<string>()
    discoveredModels.forEach(model => {
        const name = normalizeName(model.name)
        const key = name
        if (!name || configured.has(key)) {
            return
        }
        configured.add(key)
        missing.add(model.name)
    })
    return missing
}

export function mergeProviderModelEntries(
    entries: ModelEntry[],
    discoveredModels: ModelInfo[],
    normalizeName: (name: string) => string = name => name.trim()
): { entries: ModelEntry[]; addedCount: number } {
    const configured = new Set(entries.map(entry => normalizeName(entry.name)).filter(Boolean))
    const mergedEntries = [...entries]
    const placeholderIndex = mergedEntries.findIndex(
        entry =>
            !normalizeName(entry.name) &&
            !entry.alias.trim() &&
            Object.entries(entry).every(([key, value]) => key === 'name' || key === 'alias' || value === undefined)
    )
    if (placeholderIndex >= 0) {
        mergedEntries.splice(placeholderIndex, 1)
    }

    let addedCount = 0
    discoveredModels.forEach(model => {
        const name = normalizeName(model.name)
        const key = name
        if (!name || configured.has(key)) {
            return
        }
        configured.add(key)
        mergedEntries.push({
            name,
            alias: model.alias?.trim() ?? '',
            ...(model.supportedEfforts?.length && { thinking: { levels: [...model.supportedEfforts] } }),
            ...(model.image && { image: true }),
        })
        ++addedCount
    })

    return {
        entries: mergedEntries.length ? mergedEntries : [{ name: '', alias: '' }],
        addedCount,
    }
}

import type { ModelEntry } from '@/components/providers/types'
import { useMemo } from 'react'

/**
 * Derives `{ value, label }[]` options from model entries for use in <Select>.
 * Deduplicates by normalized model name, keeps the first visible name, and sorts the result.
 */
export function useModelSelectOptions(modelEntries: ModelEntry[]) {
    return useMemo(() => {
        const entries = new Map<string, { value: string; alias: string }>()

        modelEntries.forEach(entry => {
            const value = entry.name.trim()
            if (!value) {
                return
            }

            const existing = entries.get(value)
            if (existing?.alias) {
                return
            }
            const alias = entry.alias.trim()
            entries.set(value, { value, alias: alias === value ? '' : alias })
        })

        return Array.from(entries.values())
            .sort((a, b) => a.value.localeCompare(b.value, undefined, { sensitivity: 'base' }))
            .map(entry => ({
                value: entry.value,
                label: entry.alias ? `${entry.value} (${entry.alias})` : entry.value,
            }))
    }, [modelEntries])
}

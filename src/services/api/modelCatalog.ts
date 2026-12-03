/**
 * Model catalog refresh metadata (backend state for remote models.json pulls).
 */

import { apiClient } from './client'

export interface ModelCatalogRefreshMeta {
    last_refresh_at: string
    next_refresh_at: string
    interval_hours: number
    source: string
    last_error?: string
    sources: string[]
}

const catalogSources = ['catalog', 'codex-catalog', 'devin-catalog'] as const
export type ModelCatalogSource = (typeof catalogSources)[number]

interface CatalogSourceStatus {
    source?: string
    refreshed: boolean
    skipped?: boolean
    error?: string
}

export interface ModelCatalogRefreshResponse extends ModelCatalogRefreshMeta {
    catalogs?: Partial<Record<ModelCatalogSource, CatalogSourceStatus>>
}

export interface ModelCatalogRefreshResult {
    id: ModelCatalogSource
    status: 'refreshed' | 'skipped' | 'failed'
    source?: string
    error?: string
}

export function readCatalogRefreshResults(response: unknown): ModelCatalogRefreshResult[] {
    const catalogs = (response as { catalogs?: unknown } | null)?.catalogs
    if (!catalogs || typeof catalogs !== 'object') {
        return []
    }
    return catalogSources.flatMap<ModelCatalogRefreshResult>(id => {
        const value = (catalogs as ModelCatalogRefreshResponse['catalogs'])?.[id]
        if (typeof value?.refreshed !== 'boolean') {
            return []
        }
        const incomplete = value.skipped === true ? 'skipped' : 'failed'
        return [
            {
                id,
                status: value.refreshed ? 'refreshed' : incomplete,
                source: typeof value.source === 'string' ? value.source.trim() : undefined,
                error: typeof value.error === 'string' ? value.error.trim() : undefined,
            },
        ]
    })
}

export const modelCatalogApi = {
    getMeta: () => apiClient.get<ModelCatalogRefreshMeta>('/models-catalog-meta'),
    refresh: () =>
        apiClient.post<ModelCatalogRefreshResponse>('/models-catalog-refresh', undefined, {
            mutationReadback: () => modelCatalogApi.getMeta(),
        }),
}

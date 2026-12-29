import i18n from '@/i18n'
import type { EventsResponse, UsageEvent } from '@/services/api/usage'

export const USAGE_EVENT_EXPORT_PAGE_SIZE = 500
export const MAX_USAGE_EVENT_EXPORT_EVENTS = 10000

export class UsageEventExportLimitError extends Error {
    constructor(readonly limit: number) {
        super(`usage event export exceeds ${limit} events`)
        this.name = 'UsageEventExportLimitError'
    }
}

interface CreateUsageEventExportOptions {
    format: 'csv' | 'json'
    signal: AbortSignal
    csvHeader: string[]
    fetchPage: (page: number, signal: AbortSignal, snapshot?: string) => Promise<EventsResponse>
    formatCsvRow: (event: UsageEvent, index: number) => string
    formatJsonEvent: (event: UsageEvent, index: number) => unknown
}

function checkExportPage(data: EventsResponse, page: number, total: number, exported: number, snapshot?: string) {
    const sameSnapshot = data.total === total && data.export_snapshot === snapshot
    const validPageSize = total <= USAGE_EVENT_EXPORT_PAGE_SIZE || data.page_size === USAGE_EVENT_EXPORT_PAGE_SIZE
    const expectedCount = Math.min(USAGE_EVENT_EXPORT_PAGE_SIZE, total - exported)
    const validRows = Array.isArray(data.events) && data.events.length === expectedCount
    const validPage = data.page === page && validPageSize && validRows
    if (!sameSnapshot || !validPage) {
        throw new Error(i18n.t('storage_tools.export_changed'))
    }
}

export async function createUsageEventExport({
    format,
    signal,
    csvHeader,
    fetchPage,
    formatCsvRow,
    formatJsonEvent,
}: CreateUsageEventExportOptions): Promise<Blob | null> {
    const parts: BlobPart[] = format === 'csv' ? [`${csvHeader.join(',')}\n`] : ['[']
    let currentPage = 1
    let exportedCount = 0
    let snapshot: string | undefined
    let total = 0

    do {
        if (signal.aborted) {
            return null
        }
        const data = await fetchPage(currentPage, signal, snapshot).catch((error: unknown) => {
            const failure = error as { data?: { error?: string } } | null
            if (failure?.data?.error === 'usage_export_snapshot_changed') {
                throw Object.assign(new Error(i18n.t('storage_tools.export_changed')), { cause: error })
            }
            throw error
        })
        if (signal.aborted) {
            return null
        }
        if (currentPage === 1) {
            total = data.total
            if (total > MAX_USAGE_EVENT_EXPORT_EVENTS) {
                throw new UsageEventExportLimitError(MAX_USAGE_EVENT_EXPORT_EVENTS)
            }
            if (!Number.isSafeInteger(total) || total < 0) {
                throw new Error(i18n.t('storage_tools.export_changed'))
            }
            snapshot = data.export_snapshot
            if (total > USAGE_EVENT_EXPORT_PAGE_SIZE && !snapshot?.trim()) {
                throw new Error(i18n.t('storage_tools.export_unsupported'))
            }
        }
        checkExportPage(data, currentPage, total, exportedCount, snapshot)
        if (!total) {
            return null
        }

        if (format === 'csv') {
            const pageRows = data.events.map((event, index) => formatCsvRow(event, exportedCount + index))
            parts.push(`${pageRows.join('\n')}\n`)
        } else {
            const pageEvents = data.events.map((event, index) =>
                JSON.stringify(formatJsonEvent(event, exportedCount + index))
            )
            parts.push(`${exportedCount === 0 ? '' : ','}${pageEvents.join(',')}`)
        }

        exportedCount += data.events.length
        ++currentPage
    } while (exportedCount < total)

    if (signal.aborted) {
        return null
    }
    if (format === 'json') {
        parts.push(']')
    }
    return new Blob(parts, {
        type: format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8',
    })
}

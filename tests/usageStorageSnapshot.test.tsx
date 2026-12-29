import { createUsageEventExport } from '@/components/usage/usageEventExport'
import i18n from '@/i18n'
import { apiClient } from '@/services/api/client'
import { type EventsResponse, usageApi, type UsageDBSize, type UsageEvent } from '@/services/api/usage'
import { expect, mock, test } from 'bun:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { sourceCallback, sourceInitializer } from './sourceCallbacks'

const card = 'components/usage/UsageRetentionCard.tsx'
const conflict = (error: string) => Object.assign(new Error(error), { status: 409, data: { error } })
const page = (number: number): EventsResponse => ({
    page: number,
    page_size: 500,
    total: 501,
    total_pages: 2,
    export_snapshot: 'scope-1',
    events: Array.from(
        { length: number === 1 ? 500 : 1 },
        (_, i) => ({ request_id: `event-${(number - 1) * 500 + i}` }) as UsageEvent
    ),
})

const exportOptions = {
    signal: new AbortController().signal,
    csvHeader: ['id'],
    formatCsvRow: (event: UsageEvent) => event.request_id ?? '',
    formatJsonEvent: (event: UsageEvent) => event.request_id,
}

test.each(['json', 'csv'] as const)('exports %s from a single snapshot through the usage API', async format => {
    const oldGet = apiClient.get
    const queries: URLSearchParams[] = []
    apiClient.get = (async (path: string) => {
        const query = new URL(path, 'https://fixture.invalid').searchParams
        queries.push(query)
        return page(Number(query.get('page')))
    }) as typeof apiClient.get
    try {
        const result = await createUsageEventExport({
            ...exportOptions,
            format,
            fetchPage: (number, signal, snapshot) =>
                usageApi.getEvents(
                    { page: number, page_size: 500, model: 'fixture', export: true, export_snapshot: snapshot },
                    { signal, backupPassword: 'synthetic' }
                ),
        })
        expect(queries.map(query => query.get('export_snapshot'))).toEqual([null, 'scope-1'])
        expect(queries.map(query => query.get('model'))).toEqual(['fixture', 'fixture'])
        const text = await result!.text()
        const ids = format === 'json' ? JSON.parse(text) : text.trim().split('\n').slice(1)
        expect(ids).toEqual(Array.from({ length: 501 }, (_, i) => `event-${i}`))
    } finally {
        apiClient.get = oldGet
    }
})

test('never returns a partial export when the snapshot or page contract changes', async () => {
    for (const patch of [{ total: 500 }, { page: 1 }, { export_snapshot: 'scope-2' }, { events: [] }]) {
        await expect(
            createUsageEventExport({
                ...exportOptions,
                format: 'csv',
                fetchPage: async number => (number === 1 ? page(1) : { ...page(2), ...patch }),
            })
        ).rejects.toThrow(i18n.t('storage_tools.export_changed'))
    }
    await expect(
        createUsageEventExport({
            ...exportOptions,
            format: 'json',
            fetchPage: async () => ({ ...page(1), export_snapshot: undefined }),
        })
    ).rejects.toThrow(i18n.t('storage_tools.export_unsupported'))
    await expect(
        createUsageEventExport({
            ...exportOptions,
            format: 'json',
            fetchPage: async number => {
                if (number === 1) {
                    return page(1)
                }
                throw conflict('usage_export_snapshot_changed')
            },
        })
    ).rejects.toThrow(i18n.t('storage_tools.export_changed'))
})

test('confirmation sends the preview ID, displays the bound count, and closes after a conflict', async () => {
    const preview = {
        preview_id: 'preview-1',
        days: 30,
        cutoff: '2026-10-15T10:30:00.000000123Z',
        event_count: 125,
        files_count: 2,
        total_size_bytes: 32000,
    }
    const showNotification = mock()
    const showConfirmation = mock<(options: { message: string; onConfirm: () => Promise<void> }) => void>()
    const oldPost = apiClient.post
    const requests: unknown[] = []
    apiClient.post = (async (path: string, body: unknown) => {
        requests.push([path, body])
        throw conflict('usage_trim_preview_changed')
    }) as typeof apiClient.post
    try {
        const handle = sourceInitializer<() => Promise<void>>(card, 'handleTrim', {
            apiClient,
            setTrimming: mock(),
            usageApi: { trimPreview: async () => preview, triggerTrim: usageApi.triggerTrim },
            showConfirmation,
            showNotification,
            t: i18n.t.bind(i18n),
            formatFileSize: String,
        })
        await handle()
        const confirmation = showConfirmation.mock.calls[0][0]
        expect(confirmation.message).toContain('125')
        expect(confirmation.message).toContain(preview.cutoff)
        expect(confirmation.message).toContain(
            i18n.t('storage_tools.trim_scope', {
                count: 125,
                cutoff: preview.cutoff,
                days: 30,
            })
        )
        await confirmation.onConfirm()
        expect(requests).toEqual([['/usage-retention/trim', { preview_id: 'preview-1' }]])
        expect(showNotification).toHaveBeenCalledWith(i18n.t('storage_tools.trim_changed'), 'warning')
        preview.preview_id = ''
        await handle()
        expect(showConfirmation).toHaveBeenCalledTimes(1)
        expect(showNotification).toHaveBeenLastCalledWith(i18n.t('storage_tools.trim_unsupported'), 'error')
    } finally {
        apiClient.post = oldPost
    }
})

test('storage and hard-limit hints distinguish memory, failure, capacity and disabled statistics', () => {
    const render = (size: UsageDBSize | null) => {
        const View = sourceCallback<React.ComponentType>(card, 'UsageStorageStatus', {
            React,
            Card: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
            Button: () => null,
            useTranslation: () => ({ t: (key: string) => key, i18n }),
            useState: () => [size, mock()],
            useEffect: mock(),
            formatDateTime: String,
            formatFileSize: (bytes: number) => `${bytes} bytes`,
            styles: {},
        })
        return renderToStaticMarkup(<View />)
    }
    for (const state of ['memory', 'disabled', 'error', 'capped', 'persistent'] as const) {
        const persistent = state === 'persistent' || state === 'capped'
        const size = {
            size_bytes: persistent ? 2048 : 0,
            storage: {
                persistent,
                state,
                statistics_enabled: state !== 'disabled',
                write_failed: state === 'error',
                last_write_failure: state === 'capped' ? '2026-10-09T10:20:00Z' : undefined,
                rejected_events: 2,
                pending_events: 0,
            },
        }
        const html = render(size)
        expect(html).toContain(`storage_tools.${state}`)
        expect(html).not.toContain('0 bytes')
        if (state === 'error') {
            expect(html).toContain('storage_tools.memory')
        }
        if (state === 'capped') {
            expect(html).toContain('storage_tools.failure')
            expect(html).toContain('storage_tools.limit_warning')
        } else if (!persistent) {
            expect(html).toContain('storage_tools.limit_unavailable')
        }
    }
    expect(render(null)).toContain('storage_tools.read_failed')
    expect(render({ size_bytes: 0 })).toContain('storage_tools.unknown')
})

import i18n from '@/i18n'
import { apiClient } from '@/services/api/client'
import { type EventsResponse, REQUEST_SPEEDS, usageApi } from '@/services/api/usage'
import { expect, spyOn, test } from 'bun:test'
import assert from 'node:assert/strict'

const empty: EventsResponse = {
    events: [],
    total: 0,
    page: 1,
    page_size: 50,
    total_pages: 0,
}

const rawResponse = (payload: object) =>
    ({
        data: new Blob([JSON.stringify(payload)]),
        headers: {},
    }) as Awaited<ReturnType<typeof apiClient.getRaw>>

const requestedMessage = () => i18n.t('usage_stats.request_events_requested_speed_filter_unsupported')

test('requested speed serializes as repeated query values beside the existing filters', async () => {
    const get = spyOn(apiClient, 'get').mockResolvedValue(empty)
    const getRaw = spyOn(apiClient, 'getRaw').mockResolvedValue(rawResponse({}))
    try {
        for (const speed of REQUEST_SPEEDS) {
            get.mockResolvedValue({ ...empty, requested_speed_filter: speed })
            getRaw.mockResolvedValue(rawResponse({ requested_speed_filter: speed }))
            await usageApi.getEvents({ requested_speed: speed, page: 2, status: 'failure', export: true })
            const query = new URL(String(get.mock.calls.slice(-1)[0][0]), 'https://fixture.invalid').searchParams
            expect(query.getAll('requested_speed')).toEqual([speed])
            expect(query.get('page')).toBe('2')
            expect(query.get('status')).toBe('failure')
            expect(query.get('export')).toBe('true')
            await usageApi.exportUsage({ requested_speed: speed, model: 'fixture-model' })
            const exportQuery = new URL(String(getRaw.mock.calls.slice(-1)[0][0]), 'https://fixture.invalid')
                .searchParams
            expect(exportQuery.getAll('requested_speed')).toEqual([speed])
            expect(exportQuery.get('model')).toBe('fixture-model')
        }
        const multi = ['fast', 'ultrafast', 'fast'] as const
        get.mockResolvedValue({ ...empty, requested_speed_filters: ['ultrafast', 'fast'] })
        getRaw.mockResolvedValue(rawResponse({ requested_speed_filters: ['ultrafast', 'fast'] }))
        await usageApi.getEvents({ requested_speed: multi })
        expect(
            new URL(String(get.mock.calls.slice(-1)[0][0]), 'https://fixture.invalid').searchParams.getAll(
                'requested_speed'
            )
        ).toEqual(['fast', 'ultrafast'])
        await usageApi.exportUsage({ requested_speed: multi })
        expect(
            new URL(String(getRaw.mock.calls.slice(-1)[0][0]), 'https://fixture.invalid').searchParams.getAll(
                'requested_speed'
            )
        ).toEqual(['fast', 'ultrafast'])
        for (const value of ['', []] as const) {
            await usageApi.getEvents({ requested_speed: value })
            expect(get.mock.calls.slice(-1)[0][0]).toBe('/usage/events')
            await usageApi.exportUsage({ requested_speed: value })
            expect(getRaw.mock.calls.slice(-1)[0][0]).toBe('/usage/export')
        }
    } finally {
        get.mockRestore()
        getRaw.mockRestore()
    }
})

test('requested speed echoes are required in the list and export responses', async () => {
    const get = spyOn(apiClient, 'get').mockResolvedValue(empty)
    const getRaw = spyOn(apiClient, 'getRaw').mockResolvedValue(rawResponse({}))
    const message = requestedMessage()
    try {
        for (const echo of [undefined, 'batch']) {
            get.mockResolvedValue({ ...empty, requested_speed_filter: echo })
            await assert.rejects(usageApi.getEvents({ requested_speed: 'fast' }), { message })
        }
        get.mockResolvedValue({ ...empty, requested_speed_filter: 'fast' })
        expect((await usageApi.getEvents({ requested_speed: 'fast' })).total).toBe(0)

        for (const echo of [undefined, 'batch']) {
            getRaw.mockResolvedValue(rawResponse({ requested_speed_filter: echo }))
            await assert.rejects(usageApi.exportUsage({ requested_speed: 'fast' }), { message })
        }
        getRaw.mockResolvedValue({ data: new Blob(['not-json']), headers: {} } as Awaited<
            ReturnType<typeof apiClient.getRaw>
        >)
        await assert.rejects(usageApi.exportUsage({ requested_speed: 'fast' }), { message })

        const multi = ['fast', 'ultrafast'] as const
        for (const invalidEcho of [
            {},
            { requested_speed_filter: 'fast' },
            { requested_speed_filters: 'fast,ultrafast' },
            { requested_speed_filters: ['fast'] },
            { requested_speed_filters: ['fast', 'fast'] },
            { requested_speed_filters: ['fast', 'batch'] },
            { requested_speed_filters: ['fast', 'ultrafast', 'batch'] },
        ]) {
            get.mockResolvedValue({ ...empty, ...invalidEcho })
            await assert.rejects(usageApi.getEvents({ requested_speed: multi }), { message })
            getRaw.mockResolvedValue(rawResponse(invalidEcho))
            await assert.rejects(usageApi.exportUsage({ requested_speed: multi }), { message })
        }
        const oldServer = Object.assign(new Error('invalid requested_speed parameter'), {
            status: 400,
            data: { error: 'invalid requested_speed parameter' },
        })
        get.mockRejectedValue(oldServer)
        getRaw.mockRejectedValue(oldServer)
        await assert.rejects(usageApi.getEvents({ requested_speed: multi }), { message })
        await assert.rejects(usageApi.exportUsage({ requested_speed: multi }), { message })
        await assert.rejects(usageApi.getEvents({ requested_speed: ['fast'] }), error => error === oldServer)
    } finally {
        get.mockRestore()
        getRaw.mockRestore()
    }
})

test('combined actual and requested speed filters validate both echo markers', async () => {
    const get = spyOn(apiClient, 'get').mockResolvedValue(empty)
    const getRaw = spyOn(apiClient, 'getRaw').mockResolvedValue(rawResponse({}))
    const requestedMessageText = requestedMessage()
    try {
        get.mockResolvedValue({ ...empty, speed_filter: 'fast' })
        await assert.rejects(usageApi.getEvents({ speed: 'fast', requested_speed: 'ultrafast' }), {
            message: requestedMessageText,
        })
        get.mockResolvedValue({ ...empty, requested_speed_filter: 'ultrafast' })
        await assert.rejects(usageApi.getEvents({ speed: 'fast', requested_speed: 'ultrafast' }), {
            message: i18n.t('usage_stats.request_events_speed_filter_unsupported'),
        })
        const echoed: EventsResponse = { ...empty, speed_filter: 'fast', requested_speed_filter: 'ultrafast' }
        get.mockResolvedValue(echoed)
        expect(await usageApi.getEvents({ speed: 'fast', requested_speed: 'ultrafast' })).toBe(echoed)
        const query = new URL(String(get.mock.calls.slice(-1)[0][0]), 'https://fixture.invalid').searchParams
        expect(query.getAll('speed')).toEqual(['fast'])
        expect(query.getAll('requested_speed')).toEqual(['ultrafast'])

        getRaw.mockResolvedValue(rawResponse({ speed_filter: 'fast', requested_speed_filter: 'ultrafast' }))
        const asset = await usageApi.exportUsage({ speed: 'fast', requested_speed: 'ultrafast' })
        expect(await await (asset.data as Blob).text()).toContain('requested_speed_filter')
    } finally {
        get.mockRestore()
        getRaw.mockRestore()
    }
})

import { RoutingPreview } from '@/components/config/RoutingPreview'
import '@/i18n'
import { apiClient } from '@/services/api/client'
import { getRoutingKeys, previewRouting } from '@/services/api/routingPreview'
import type { AxiosInstance } from 'axios'
import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

const revision = `"${'a'.repeat(64)}"`

test('routing preview sends only the selected position, protocol, model and key list revision', async () => {
    const instance = (apiClient as unknown as { instance: AxiosInstance }).instance
    const original = instance.defaults.adapter
    const masks = ['test...last', 'part...last', 'same...last#1', 'same...last#2']
    const controller = new AbortController()
    const aliases = { [masks[0]]: 'primary', [masks[1]]: 'partner' }
    const calls: string[] = []
    apiClient.setConfig({ apiBase: 'https://management.synthetic.invalid', sessionToken: '' })
    instance.defaults.adapter = async config => {
        calls.push(`${config.method} ${config.url}`)
        expect(config.params).toBeUndefined()
        let data: unknown
        if (config.url === '/api-keys') {
            data = { 'api-keys': masks, revision }
        } else if (config.url === '/api-key-aliases') {
            data = { 'api-key-aliases': aliases }
        } else {
            expect(config.url).toBe('/routing/preview')
            expect(config.method).toBe('post')
            expect(config.headers.get('If-Match')).toBe(revision)
            expect(JSON.parse(config.data)).toEqual({
                key_index: 1,
                protocol: 'openai-response',
                model: 'client-model',
            })
            data = {
                snapshot_at: '2026-01-01T00:00:00Z',
                providers: ['example'],
                external: false,
                candidates: [],
                balance_status: 'exhausted',
                windows: [{ cost_micro: { used: '200', missing_price: '800', available: '0' } }],
            }
        }
        return { config, data, headers: {}, status: 200, statusText: 'OK' }
    }
    try {
        const keys = await getRoutingKeys(controller.signal, 'partner')
        expect(keys.selected).toBe('1')
        expect(keys.options[1]).toEqual({ value: '1', label: '#2 · partner' })
        expect(JSON.stringify(keys)).not.toContain('test...last')
        const result = await previewRouting(keys, keys.selected, ' client-model ', 'openai-response', controller.signal)
        expect(result.windows[0].cost_micro?.missing_price).toBe('800')
        await expect(previewRouting(keys, masks[1], 'model', 'openai', controller.signal)).rejects.toThrow()
        expect(calls).toEqual(['get /api-keys', 'get /api-key-aliases', 'post /routing/preview'])
        aliases[masks[0]] = 'partner'
        aliases[masks[2]] = 'conflict'
        expect((await getRoutingKeys(controller.signal, 'partner')).selected).toBe('')
        const conflict = await getRoutingKeys(controller.signal, 'conflict')
        expect(conflict.selected).toBe('')
        expect(conflict.options[2].label).toBe('#3')
        apiClient.setConfig({ apiBase: 'https://another.synthetic.invalid', sessionToken: '' })
        await expect(previewRouting(keys, keys.selected, 'model', 'openai', controller.signal)).rejects.toThrow()
    } finally {
        instance.defaults.adapter = original
        apiClient.setConfig({ apiBase: '', sessionToken: '' })
    }
})

test('the shared model access button renders without loading client data', () => {
    const markup = renderToStaticMarkup(<RoutingPreview model="example" />)
    expect(markup).toContain('type="button"')
    expect(markup).not.toContain('example')
})

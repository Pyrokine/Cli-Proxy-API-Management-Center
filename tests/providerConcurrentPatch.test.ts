import i18n from '@/i18n'
import { apiClient } from '@/services/api/client'
import { providersApi } from '@/services/api/providers'
import { AxiosError, type AxiosInstance } from 'axios'
import { describe, expect, spyOn, test } from 'bun:test'

const instance = (apiClient as unknown as { instance: AxiosInstance }).instance

describe('provider edits with concurrent changes', () => {
    const original = {
        'api-key': 'synthetic-xai-key',
        'auth-index': 'xai-auth',
        priority: 1,
        models: [{ name: 'grok-4', alias: 'grok' }],
        headers: { 'X-Test': 'before' },
    }

    test('refuses a stale provider without sending a PATCH', async () => {
        const get = spyOn(apiClient, 'get')
            .mockResolvedValueOnce({ 'xai-api-key': [original] })
            .mockResolvedValueOnce({ 'xai-api-key': [{ ...original, headers: { 'X-Test': 'updated' } }] })
        const patch = spyOn(apiClient, 'patch').mockResolvedValue({ status: 'ok' })
        try {
            const [loaded] = await providersApi.getXAIConfigs()
            await expect(providersApi.patchXAIConfig(0, { ...loaded, priority: 2 }, loaded)).rejects.toThrow(
                i18n.t('ai_providers.provider_changed')
            )
            expect(patch).not.toHaveBeenCalled()
        } finally {
            get.mockRestore()
            patch.mockRestore()
        }
    })

    test('sends only edited fields and reads back a legacy response', async () => {
        const previousAdapter = instance.defaults.adapter
        const calls: string[] = []
        let current = original
        instance.defaults.adapter = async config => {
            expect(config.url).toBe('/xai-api-key')
            calls.push(config.method ?? '')
            if (config.method === 'patch') {
                const payload = JSON.parse(config.data as string)
                expect(payload).toEqual({ index: 0, 'auth-index': 'xai-auth', value: { priority: 2 } })
                current = { ...original, ...payload.value }
            }
            const data = config.method === 'get' ? { 'xai-api-key': [current] } : { status: 'ok' }
            return { config, data, status: 200, statusText: 'OK', headers: {} }
        }
        try {
            const [loaded] = await providersApi.getXAIConfigs()
            const result = await providersApi.patchXAIConfig(0, { ...loaded, priority: 2 }, loaded)
            expect(result).toMatchObject([{ authIndex: 'xai-auth', priority: 2 }])
            expect(calls).toEqual(['get', 'get', 'patch', 'get'])
        } finally {
            instance.defaults.adapter = previousAdapter
        }
    })
})

const resource = '/codex-api-key'
const savedConfig = { 'api-key': 'synthetic-codex-key', 'auth-index': 'saved-index', priority: 2 }

for (const operation of ['create', 'edit', 'failed readback', 'connection change'] as const) {
    test(`provider ${operation} uses the mutation readback without another GET`, async () => {
        const previousAdapter = instance.defaults.adapter
        const calls: Array<[string | undefined, string | undefined]> = []
        const original = { ...savedConfig, priority: 1 }
        const editing = operation === 'edit'
        let written = false
        apiClient.setConfig({ apiBase: 'https://provider.fixture.invalid' })
        instance.defaults.adapter = async config => {
            calls.push([config.method, config.url])
            const reply = (data: unknown, headers = {}) => ({ config, status: 200, statusText: 'OK', headers, data })
            if (config.method !== 'get') {
                written = true
                return reply(
                    { status: 'ok' },
                    {
                        'X-CPA-Mutation-Result': JSON.stringify({
                            mutation_id: config.headers.get('X-CPA-Mutation-ID'),
                            request_id: 'fixture-request',
                            outcome: 'succeeded',
                            confirmed_effect: true,
                            audit_available: true,
                            effects: [{ kind: 'config', target: 'codex-api-key' }],
                        }),
                    }
                )
            }
            expect(config.url).toBe(resource)
            if (operation === 'failed readback') {
                throw new AxiosError('synthetic readback failure', AxiosError.ERR_NETWORK, config)
            }
            if (operation === 'connection change') {
                apiClient.setConfig({ apiBase: 'https://other.fixture.invalid' })
            }
            return reply({ 'codex-api-key': [written ? savedConfig : original] })
        }
        try {
            const config = { apiKey: savedConfig['api-key'], priority: savedConfig.priority }
            const save = () =>
                editing
                    ? providersApi.patchCodexConfig(0, config, {
                          apiKey: original['api-key'],
                          authIndex: original['auth-index'],
                          priority: original.priority,
                      })
                    : providersApi.createCodexConfig(config)
            if (operation === 'failed readback') {
                await expect(save()).rejects.toMatchObject({
                    message: expect.stringContaining('synthetic readback failure'),
                    mutation: { request_id: 'fixture-request', result: { outcome: 'succeeded' } },
                })
            } else if (operation === 'connection change') {
                await expect(save()).rejects.toThrow(i18n.t('common.connection_changed'))
            } else {
                expect(await save()).toMatchObject([{ authIndex: 'saved-index', priority: 2 }])
            }
            expect(calls).toEqual(
                editing
                    ? [
                          ['get', resource],
                          ['patch', resource],
                          ['get', resource],
                      ]
                    : [
                          ['post', resource],
                          ['get', resource],
                      ]
            )
        } finally {
            instance.defaults.adapter = previousAdapter
            apiClient.setConfig({ apiBase: '', sessionToken: '' })
        }
    })
}

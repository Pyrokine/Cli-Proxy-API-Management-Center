import { apiClient } from '@/services/api/client'
import { useModelsStore } from '@/stores/useModelsStore'
import { classifyModels, normalizeModelList } from '@/utils/models'
import { describe, expect, spyOn, test } from 'bun:test'

const en = { xiaomi: 'Xiaomi', stepfun: 'StepFun' }

describe('Model directory labels', () => {
    test('keeps a display label separate from the configured alias and model ID', () => {
        const [model, displayOnly] = normalizeModelList({
            models: [
                {
                    id: 'step-3.5-flash',
                    alias: 'step-current',
                    display_name: 'StepFun Flash',
                },
                { id: 'mimo-v2', displayName: 'MiMo V2' },
            ],
        })
        expect(model).toEqual({ name: 'step-3.5-flash', alias: 'step-current', displayName: 'StepFun Flash' })
        expect(displayOnly).toEqual({ name: 'mimo-v2', displayName: 'MiMo V2' })
    })

    test('groups known providers by model ID or display label without changing identity', () => {
        const models = normalizeModelList([
            'step-3.5-flash',
            { id: 'private-model', display_name: '小米 MiMo' },
            'step-by-step-guide',
        ])
        const groups = classifyModels(models)
        expect(groups.map(({ id, label }) => [id, label])).toEqual([
            ['xiaomi', en.xiaomi],
            ['stepfun', en.stepfun],
            ['other', 'Other'],
        ])
        expect(groups[0].items[0].name).toBe('private-model')
    })

    test('groups only models the current runtime catalog attributes to Copilot', async () => {
        const payload = {
            models: [
                { id: 'copilot/claude-fixture', type: 'copilot', owned_by: 'copilot', display_name: 'Provider label' },
                { id: 'gpt-fixture', type: 'copilot', owned_by: 'copilot', display_name: 'Copilot GPT' },
                { id: 'gpt-native', type: 'openai', owned_by: 'openai', display_name: 'GitHub Copilot' },
                { id: 'claude-other', type: 'copilot', owned_by: 'another-owner' },
                { id: 'claude-legacy', type: 'copilot' },
                { id: 'old-model', owned_by: 'copilot' },
            ],
        }
        const get = spyOn(apiClient, 'get').mockResolvedValue(payload)
        const { clearCache, fetchRuntimeModels } = useModelsStore.getState()
        clearCache()
        try {
            await fetchRuntimeModels('https://panel-fixture.invalid')
            expect(get).toHaveBeenCalledWith('/runtime-models', { signal: expect.any(AbortSignal) })
            const groups = classifyModels(useModelsStore.getState().runtimeModels)
            expect(groups.find(({ id }) => id === 'copilot')).toEqual({
                id: 'copilot',
                label: 'GitHub Copilot',
                items: [
                    {
                        name: 'copilot/claude-fixture',
                        provider: 'copilot',
                        displayName: 'Provider label',
                    },
                    {
                        name: 'gpt-fixture',
                        provider: 'copilot',
                        displayName: 'Copilot GPT',
                    },
                ],
            })
            expect(groups.find(({ id }) => id === 'gpt')?.items.map(({ name }) => name)).toEqual(['gpt-native'])
            expect(groups.find(({ id }) => id === 'claude')?.items.map(({ name }) => name)).toEqual([
                'claude-legacy',
                'claude-other',
            ])
            expect(groups.find(({ id }) => id === 'other')?.items.map(({ name }) => name)).toEqual(['old-model'])
            expect(normalizeModelList(payload).every(({ provider }) => provider === undefined)).toBe(true)
        } finally {
            clearCache()
            get.mockRestore()
        }
    })
})

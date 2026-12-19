import { buildModelTree, getCatalogModelGrouping, getModelMetadata, getModelProviderChannels } from '@/utils/modelTree'
import { describe, expect, test } from 'bun:test'

describe('model tree metadata', () => {
    test('classifies current DeepSeek, GLM, Kimi, and MiniMax generations', () => {
        expect(getModelMetadata('deepseek-v4-pro')).toEqual({
            provider: 'DeepSeek',
            generation: 'DeepSeek V4',
            family: 'V4',
        })
        expect(getModelMetadata('glm-4.6')).toEqual({
            provider: 'GLM',
            generation: 'GLM 4',
            family: 'GLM 4',
        })
        expect(getModelMetadata('glm-5')).toEqual({
            provider: 'GLM',
            generation: 'GLM 5',
            family: 'GLM 5',
        })
        expect(getModelMetadata('kimi-k2.5')).toEqual({
            provider: 'Kimi',
            generation: 'Kimi K2.5',
            family: 'K2.5',
        })
        expect(getModelMetadata('kimi-k3')).toEqual({
            provider: 'Kimi',
            generation: 'Kimi K3',
            family: 'K3',
        })
        expect(getModelMetadata('minimax-m2.5')).toEqual({
            provider: 'MiniMax',
            generation: 'MiniMax',
            family: 'M2.5',
        })
        expect(getModelMetadata('MiniMax-M3')).toEqual({
            provider: 'MiniMax',
            generation: 'MiniMax',
            family: 'M3',
        })
    })

    test('classifies the current Claude, GPT, Qwen, Gemini, and Grok model families', () => {
        expect(getModelMetadata('claude-opus-5-5')).toEqual({
            provider: 'Claude',
            generation: 'Claude 5.5',
            family: 'Opus',
        })
        expect(getModelMetadata('gpt-6-sol')).toEqual({
            provider: 'GPT',
            generation: 'GPT-6',
            family: 'GPT-6',
        })
        expect(getModelMetadata('qwen3.8-max')).toEqual({
            provider: 'Qwen',
            generation: 'Qwen 3.8',
            family: 'Max',
        })
        expect(getModelMetadata('gemini-3.1-flash-lite-image')).toEqual({
            provider: 'Gemini',
            generation: 'Gemini 3.1',
            family: 'Flash',
        })
        expect(getModelMetadata('grok-4.7')).toEqual({
            provider: 'Grok',
            generation: 'Grok 4.7',
            family: 'Grok 4.7',
        })
        expect(getModelMetadata('grok-imagine-image-2.0')).toEqual({
            provider: 'Grok',
            generation: 'Grok Imagine',
            family: 'Image',
        })
    })

    test('groups current DeepSeek models from catalog metadata', () => {
        const tree = buildModelTree([
            { model: 'deepseek-flash', provider: 'DeepSeek', group: 'V4.1' },
            { model: 'deepseek-v4-pro', provider: 'DeepSeek', group: 'V4' },
        ])

        expect(tree[0]?.label).toBe('DeepSeek')
        expect(tree[0]?.children?.map(group => group.label)).toEqual(['V4', 'V4.1'])
        const modelIds = tree[0]?.children?.flatMap(group => group.children?.map(model => model.id) ?? [])
        expect(modelIds).toEqual(['deepseek-v4-pro', 'deepseek-flash'])
    })

    test('uses explicit catalog provider and group before name inference', () => {
        const tree = buildModelTree([
            {
                model: 'deepseek-v4-pro',
                provider: 'Private DeepSeek',
                group: 'Production V4',
            },
        ])

        expect(tree).toEqual([
            {
                id: 'provider:Private DeepSeek',
                label: 'Private DeepSeek',
                provider: 'Private DeepSeek',
                kind: 'provider',
                children: [
                    {
                        id: 'group:Private DeepSeek:Production V4',
                        label: 'Production V4',
                        provider: 'Private DeepSeek',
                        kind: 'group',
                        children: [
                            {
                                id: 'deepseek-v4-pro',
                                label: 'deepseek-v4-pro',
                                provider: 'Private DeepSeek',
                                kind: 'model',
                            },
                        ],
                    },
                ],
            },
        ])
    })

    test('includes iFlow in Kimi, GLM, and MiniMax provider channels', () => {
        expect(getModelProviderChannels('Kimi')).toContain('iflow')
        expect(getModelProviderChannels('GLM')).toContain('iflow')
        expect(getModelProviderChannels('MiniMax')).toContain('iflow')
    })
})

describe('model management catalog grouping', () => {
    test('splits the automatic GPT major group and merges equivalent persisted labels', () => {
        const entries = [
            { name: 'gpt-6.1-sol', group: 'GPT 6' },
            { name: 'gpt-6.2-sol', group: 'GPT 6' },
            { name: 'gpt-6.3-astra', group: 'GPT 6' },
            { name: 'gpt-6.3-sol', group: 'GPT-6.3' },
            { name: 'gpt-6.3-mini', group: 'GPT 6.3' },
        ]
        const [gpt] = buildModelTree(entries.map(entry => ({ model: entry.name, ...getCatalogModelGrouping(entry) })))

        expect(gpt?.label).toBe('GPT')
        expect(gpt?.children?.map(group => [group.label, group.children?.map(model => model.id)])).toEqual([
            ['GPT-6.1', ['gpt-6.1-sol']],
            ['GPT-6.2', ['gpt-6.2-sol']],
            ['GPT-6.3', ['gpt-6.3-astra', 'gpt-6.3-mini', 'gpt-6.3-sol']],
        ])
    })

    test.each([
        ['claude-opus-4-6', 'Opus', 'Claude 4.6'],
        ['claude-sonnet-4.6', 'Sonnet', 'Claude 4.6'],
        ['devin/claude-opus-4-7[1m]', 'Opus', 'Claude 4.7'],
        ['claude-haiku-4-5-20251001', 'Haiku', 'Claude 4.5'],
        ['claude-fable-5', 'Fable', 'Claude 5'],
        ['claude-fable-5-1', 'Fable', 'Claude 5.1'],
        ['claude-3-7-sonnet-20250219', 'Sonnet', 'Claude 3.7'],
        ['claude-3-opus-20240229', 'Opus', 'Claude 3'],
        ['claude-sonnet-4-2025-05-14', 'Sonnet', 'Claude 4'],
        ['claude-opus-latest-20250514', 'Opus', 'Claude Other'],
    ])('groups %s by release, not SKU (%s)', (name, group, expected) => {
        expect(getCatalogModelGrouping({ name, provider: 'Claude', group })).toEqual({
            provider: 'Claude',
            group: expected,
        })
    })

    test('uses the upstream model of a runtime alias and keeps the original request ID', () => {
        const alias = Object.freeze({
            name: 'kenari-ds1017',
            display_name: 'deepseek-v4-1-flash',
            provider: 'Claude',
            group: 'Claude',
            channel: 'claude',
            runtime_only: true,
            speed: 'fast',
        })
        const entries = [
            alias,
            { name: 'deepseek-flash', display_name: 'DeepSeek V4.1 Flash', provider: 'DeepSeek', group: 'V4.1' },
            { name: 'devin/deepseek-v4-1-flash-1017', provider: 'DeepSeek', group: 'DeepSeek Other' },
            { name: 'deepseek-v4-1-flash', provider: 'DeepSeek', group: 'V4' },
        ]
        const [deepseek] = buildModelTree(
            entries.map(entry => ({ model: entry.name, ...getCatalogModelGrouping(entry) }))
        )

        expect(deepseek?.label).toBe('DeepSeek')
        expect(deepseek?.children?.map(group => [group.label, group.children?.map(model => model.id)])).toEqual([
            ['V4.1', ['deepseek-flash', 'deepseek-v4-1-flash', 'devin/deepseek-v4-1-flash-1017', 'kenari-ds1017']],
        ])
        expect(alias.channel).toBe('claude')
        expect(alias.speed).toBe('fast')
        expect(alias.group).toBe('Claude')
    })

    test.each([
        ['devin/grok-4-6', 'Grok Other', 'Grok 4.6'],
        ['grok-4-7', 'Grok 4', 'Grok 4.7'],
    ])('recognizes the minor release in %s with stored group %s', (name, group, expected) => {
        expect(getCatalogModelGrouping({ name, provider: 'Grok', group })).toEqual({
            provider: 'Grok',
            group: expected,
        })
    })

    test('keeps the request model identity when a display label names a different publisher', () => {
        expect(
            getCatalogModelGrouping({
                name: 'grok-4.7',
                display_name: 'Claude Opus 4.6',
                provider: 'GPT',
                group: 'GPT Other',
                channel: 'openai',
            })
        ).toEqual({ provider: 'Grok', group: 'Grok 4.7' })
    })

    test('uses an explicit unknown group for an opaque identity on a compatible protocol', () => {
        expect(
            getCatalogModelGrouping({
                name: 'proxy/private-model',
                provider: 'Claude',
                group: 'Claude',
                channel: 'claude',
                runtime_only: true,
            })
        ).toEqual({ provider: 'Other', group: 'Other Models' })
        expect(
            getCatalogModelGrouping({
                name: 'openai/private-model',
                display_name: 'OpenAI Compatible',
                channel: 'openai-compatibility',
            })
        ).toEqual({ provider: 'Other', group: 'Other Models' })
    })

    test.each([
        ['grok-4.6', 'Grok', 'Grok 4.6'],
        ['grok-4.7', 'Grok', 'Grok 4.7'],
        ['MiniMax-M3.1-Flash', 'MiniMax', 'MiniMax M3.1'],
        ['claude-opus-4-6', 'Claude', 'Approved candidates'],
        ['gpt-6.3-astra', 'GPT', 'GPT 6 Evaluation'],
        ['private-model', 'Internal Lab', 'Experimental'],
    ])('preserves %s with configured group %s / %s', (name, provider, group) => {
        expect(getCatalogModelGrouping({ name, provider, group })).toEqual({ provider, group })
    })

    test('keeps a configured brand for an opaque ID without duplicating its tree label', () => {
        expect(
            getCatalogModelGrouping({ name: 'private-model', provider: 'Internal Lab', group: 'Internal Lab' })
        ).toEqual({ provider: 'Internal Lab', group: 'Internal Lab Other' })
    })
})

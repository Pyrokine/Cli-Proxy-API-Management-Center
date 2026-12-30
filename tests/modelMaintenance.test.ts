import {
    type DefaultChoice,
    defaultDecisions,
    hasDefinitionChange,
    matchesUpdate,
    selectMissingPrices,
} from '@/pages/modelMaintenance'
import { parsePriceRules, priceRulesSignature, priceRulesToInputs, withPriceRules } from '@/pages/modelPriceRules'
import { apiClient } from '@/services/api/client'
import {
    type CostReview,
    type ModelCatalogDefaultUpdateChange,
    type ModelCatalogPatchRequest,
    modelsApi,
} from '@/services/api/models'
import { expect, spyOn, test } from 'bun:test'
import React from 'react'
import { sourceCallback, sourceInitializer } from './sourceCallbacks'

const page = 'pages/ModelManagementPage.tsx'
const noop = () => undefined
const t = (key: string) => key
const revision = '"fixture"'
const review: CostReview = {
    catalog_revision: revision,
    preview: {
        scope: { model: 'actual' },
        revision: 'history',
        price_revision: 'next-price',
        min_event_id: '1',
        max_event_id: '3',
        event_count: 2,
        changed_events: 1,
        before_micro: '0',
        after_micro: '200',
        delta_micro: '200',
        unpriced_before: 1,
        unpriced_after: 0,
        partial_before: 0,
        partial_after: 0,
    },
}

test('missing-price selection preserves custom prices, deleted definitions and review choices across filters', () => {
    const base: ModelCatalogDefaultUpdateChange = {
        id: 'a',
        name: 'a',
        type: 'new_default',
        unpriced: true,
        default: { name: 'a', provider: 'p', group: 'g', channel: 'c', enabled: true, user_created: false },
        fields: { price: { default: { prompt: 0 } } },
    }
    const changes: ModelCatalogDefaultUpdateChange[] = [
        base,
        {
            ...base,
            id: 'b',
            name: 'b',
            type: 'changed_default',
            custom: true,
            fields: { price: { current: { prompt: 9 }, default: { prompt: 1 } } },
        },
        { ...base, id: 'c', name: 'c', type: 'restore_removed_default' },
        { ...base, id: 'd', name: 'd', type: 'default_removed_upstream', default: undefined },
        { ...base, id: 'e', name: 'e', fields: { price: { default: { status: 'unpriced' } } } },
        { ...base, id: 'f', name: 'f', default: undefined },
    ]
    const choices = selectMissingPrices(changes, new Map<string, DefaultChoice>())
    expect(defaultDecisions(changes, choices)).toEqual([
        { name: 'a', action: 'use_price' },
        { name: 'f', action: 'use_price' },
    ])
    expect(changes.filter(change => matchesUpdate(change, 'custom')).map(item => item.name)).toEqual(['b'])
    expect(hasDefinitionChange(changes[1])).toBe(false)
    expect(hasDefinitionChange(changes[5])).toBe(false)
    choices.set('a', { definition: true, price: true })
    choices.set('c', { definition: true, price: false })
    choices.set('d', { definition: true, price: false })
    expect(defaultDecisions(changes, choices)).toEqual([
        { name: 'a', action: 'use_default' },
        { name: 'c', action: 'use_definition' },
        { name: 'd', action: 'remove_definition' },
        { name: 'f', action: 'use_price' },
    ])
})

test('price-only edits target the billing ID and await review without creating a model', async () => {
    const requests: ModelCatalogPatchRequest[] = []
    const confirmations: CostReview[] = []
    const candidates: ModelCatalogPatchRequest[] = []
    const scope: Record<string, unknown> = {
        t,
        parsePriceRules,
        priceRulesSignature,
        priceRulesToInputs,
        withPriceRules,
        generation: 1,
        apiClient: { getAuthGeneration: () => 1 },
        setEditDraft: (value: object) => {
            scope.editDraft = value
        },
        setSavingModel: noop,
        applyCatalogResponse: noop,
        setPriceReview: (value: ModelCatalogPatchRequest) => candidates.push(value),
        showNotification: noop,
        observePriceRecalculation: noop,
        modelsApi: {
            patchModelCatalogModel: async (request: ModelCatalogPatchRequest) => {
                requests.push(request)
                return {
                    models: [
                        {
                            name: 'display',
                            runtime_only: true,
                            billing_prices: [{ name: 'actual', price: request.price }],
                        },
                    ],
                    meta: { revision: 'updated' },
                }
            },
            confirmCosts: async (value: CostReview) => confirmations.push(value),
        },
    }
    for (const name of [
        'modelKey',
        'priceInput',
        'priceToInputs',
        'parseOptionalPrice',
        'speedRatesToInputs',
        'speedRatesSignature',
        'parseSpeedRates',
    ]) {
        scope[name] = sourceCallback(page, name, scope)
    }
    const open = sourceCallback<(row: object, billing: object) => void>(page, 'openEditModal', scope)
    const save = async (mode: string, confirmed?: CostReview) => {
        open(
            {
                model: 'display',
                provider: 'Vendor',
                channel: 'c',
                displayName: 'display',
                catalogGroup: 'G',
                enabled: true,
                runtimeOnly: true,
                price: { prompt: 7 },
                revision,
            },
            { name: 'actual' }
        )
        Object.assign(scope.editDraft as object, { prompt: '0', completion: '2' })
        await sourceCallback<(mode: string, confirmed?: CostReview) => Promise<void>>(
            page,
            'saveEdit',
            scope
        )(mode, confirmed)
    }
    await save('future')
    expect(requests[0]).toMatchObject({
        name: 'actual',
        revision,
        recalculate_costs: false,
        price: { prompt: 0, completion: 2 },
    })
    expect(Object.keys(requests[0]).sort()).toEqual(['name', 'price', 'recalculate_costs', 'revision'])
    await save('review')
    expect(candidates[0]).toEqual(requests[0])
    expect(requests).toHaveLength(1)
    expect(confirmations).toHaveLength(0)
    await save('review', review)
    expect(requests).toHaveLength(2)
    expect(confirmations).toEqual([{ ...review, catalog_revision: 'updated' }])
})

test('reviewed writes carry revisions, skip automatic repricing and read back resources', async () => {
    const patch = spyOn(apiClient, 'patch').mockResolvedValue({})
    const post = spyOn(apiClient, 'post').mockResolvedValue({})
    const get = spyOn(apiClient, 'get').mockResolvedValue({})
    try {
        await modelsApi.patchModelCatalogModel({
            name: 'runtime',
            revision,
            clear_price: true,
            recalculate_costs: false,
        })
        await modelsApi.setModelsEnabled(['A', 'Z'], false, revision)
        expect(patch.mock.calls[0][1]).toEqual({ name: 'runtime', clear_price: true, recalculate_costs: false })
        expect(patch.mock.calls[1][1]).toEqual({ names: ['A', 'Z'], enabled: false })
        await modelsApi.applyDefaultUpdate([{ name: 'A', action: 'use_price' }], revision, false)
        expect(post.mock.calls[0][1]).toEqual({
            decisions: [{ name: 'A', action: 'use_price' }],
            recalculate_costs: false,
        })
        await modelsApi.previewCosts({ scope: { model: 'actual' }, clear_price: true }, revision)
        expect(post.mock.calls[1][0]).toBe('/usage/recalculate-costs/preview')
        expect(post.mock.calls[1][2]).not.toHaveProperty('mutationReadback')
        await modelsApi.confirmCosts(review)
        expect(post.mock.calls[2][1]).toEqual({ confirm: true, preview: review.preview })
        for (const call of [...patch.mock.calls, ...post.mock.calls]) {
            expect(call[2]).toMatchObject({ headers: { 'If-Match': revision } })
            if (call[0] !== '/usage/recalculate-costs/preview') {
                await (call[2] as { mutationReadback: () => Promise<unknown> }).mutationReadback()
            }
        }
        expect(get.mock.calls.map(call => call[0])).toEqual([
            '/model-catalog',
            '/model-catalog',
            '/model-catalog',
            '/usage/recalculate-costs',
        ])
    } finally {
        patch.mockRestore()
        post.mockRestore()
        get.mockRestore()
    }
})

test('batch selection includes collapsed matches and updates only changed rows', async () => {
    const leaves = Array.from({ length: 65 }, (_, i) => ({
        id: `m-${i}`,
        row: {
            model: `m-${i}`,
            id: `${i}`,
            enabled: i !== 1,
            runtimeProviders: ['fixture'],
            eligibleKeys: 1,
            blockedKeys: 0,
            excludedCredentials: 0,
        },
    }))
    const filteredModels = sourceCallback<() => typeof leaves>(page, 'filteredModels', {
        treeTableRows: [{ key: 'closed', children: leaves }],
        searchValue: '',
        unpricedOnly: false,
        filterTreeTableRows: sourceCallback(page, 'filterTreeTableRows', {}),
        flattenTreeTableRows: sourceCallback(page, 'flattenTreeTableRows', {}),
    })()
    const picked = sourceCallback<() => string[]>(page, 'filteredNames', { filteredModels })()
    expect(picked).toEqual(leaves.map(leaf => leaf.row.model))
    const mapPage = sourceCallback<(items: typeof leaves) => { key: string }[]>(page, 'mapPageRows', {
        getModelTreePageRows: sourceCallback(page, 'getModelTreePageRows', {}),
        effectiveCollapsedRows: new Set(['closed']),
    })
    expect(mapPage(filteredModels.slice(25, 50)).map(item => item.key)).toEqual(['closed'])
    const calls: unknown[][] = []
    let confirm: () => Promise<void> = async () => {
        throw new Error('no confirmation')
    }
    const show = sourceInitializer<(enabled: boolean) => void>(page, 'reviewEnabled', {
        React,
        styles: {},
        generation: 42,
        apiClient: { getAuthGeneration: () => 42 },
        t,
        selectedRows: [leaves[0].row, leaves[1].row, leaves[64].row],
        catalogMeta: { impact_revision: revision },
        showConfirmation: ({ onConfirm }: { onConfirm: () => Promise<void> }) => {
            confirm = onConfirm
        },
        setSavingModel: noop,
        showNotification: noop,
        applyCatalogResponse: noop,
        modelsApi: {
            setModelsEnabled: async (...params: unknown[]) => {
                calls.push(params)
                return { models: leaves.map(({ row }) => ({ ...row, enabled: false })) }
            },
        },
    })
    show(false)
    expect(calls).toHaveLength(0)
    await confirm()
    expect(calls).toEqual([[['m-0', 'm-64'], false, revision]])
})

test('unpriced URL includes missing billing names but not known zero prices or empty groups', () => {
    const leaf = (model: string, price?: object, billingPrices: object[] = []) => ({
        label: model,
        provider: 'P',
        leafCount: 1,
        kind: 'model',
        row: { model, aliases: [], price, billingPrices },
    })
    const rows = [
        {
            label: 'Group',
            provider: 'P',
            kind: 'group',
            leafCount: 4,
            children: [
                leaf('free', { prompt: 0 }),
                leaf('none'),
                leaf('unknown', { status: 'unpriced' }),
                leaf('display', { prompt: 1 }, [{ name: 'exact' }]),
            ],
        },
    ]
    const unpriced = sourceInitializer<boolean>(page, 'unpricedOnly', {
        location: { search: '?tab=models&unpriced=1' },
    })
    const filter = sourceCallback<(items: typeof rows, keyword: string, missing: boolean) => typeof rows>(
        page,
        'filterTreeTableRows',
        {}
    )
    expect(filter(rows, '', unpriced)[0].children.map(item => item.label)).toEqual(['none', 'unknown', 'display'])
    expect(filter(rows, 'exact', unpriced)[0].leafCount).toBe(1)
    expect(filter([{ ...rows[0], children: [leaf('free', { prompt: 0 })] }], '', unpriced)).toEqual([])
})

test('cost estimates display negative and sub-cent USD without losing precision', () => {
    const format = sourceCallback<(value: string) => string>(
        'components/usage/CostRecalculationReview.tsx',
        'microUsd',
        {}
    )
    expect(format('-1')).toBe('−$0.000001')
    expect(format('9007199254740993')).toBe('$9007199254.740993')
})

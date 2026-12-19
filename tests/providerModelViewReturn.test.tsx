import type { ModelInputListViewState } from '@/components/ui/ModelInputList'
import { getModelEntriesValidationKey, type ModelEntry } from '@/components/ui/modelInputListUtils'
import type { ModelCheckboxListViewState } from '@/pages/ModelCheckboxList'
import type { ProviderModelsPageProps, ProviderModelsViewState } from '@/pages/ProviderModelsPage'
import type { ModelInfo } from '@/utils/models'
import {
    canApplyDiscoveredModels,
    filterProviderDiscoveryModels,
    findMissingProviderModelNames,
    mergeProviderModelEntries,
} from '@/utils/providerModels'
import { expect, mock, test } from 'bun:test'
import { setImmediate as flush } from 'node:timers/promises'
import React, { type ReactElement, type ReactNode, type RefObject } from 'react'
import { createMemoryRouter, type RouteObject } from 'react-router'
import ts from 'typescript'
import { runSourceStatement, sourceCallback, sourceExpression, sourceInitializer } from './sourceCallbacks'

const Stub = () => null
const Input = () => null
const Pagination = () => null
const ModelInputList = () => null
const ModelCheckboxList = () => null
const ProviderModelSelectionContent = () => null
const ProviderPresentationShell = () => null
const Modal = () => null
const t = (key: string) => key
const styles = new Proxy({}, { get: (_, key) => String(key) })
const listFile = 'components/ui/ModelInputList.tsx'
const modelsFile = 'pages/ProviderModelsPage.tsx'
const entries = Array.from({ length: 60 }, (_, index) => ({
    name: `model-${String(index + 1).padStart(3, '0')}`,
    alias: '',
}))

type Element = ReactElement<Record<string, unknown> & { children?: ReactNode }>
function elements(node: ReactNode): Element[] {
    if (Array.isArray(node)) {
        return node.flatMap(elements)
    }
    if (!React.isValidElement<Record<string, unknown> & { children?: ReactNode }>(node)) {
        return []
    }
    return [node, ...elements(node.props.children)]
}
function find(node: ReactNode, match: (element: Element) => boolean): Element {
    const value = elements(node).find(match)
    if (!value) {
        throw new Error('Expected model view control')
    }
    return value
}
function invoke<T>(element: Element, handler: string, argument: T) {
    ;(element.props[handler] as (value: T) => void)(argument)
}

type Slot = { value?: unknown; deps?: readonly unknown[]; cleanup?: () => void }
function mount<P extends object>(
    file: string,
    name: string,
    props: P,
    extra: Record<string, unknown> | ((hooks: Record<string, unknown>) => Record<string, unknown>)
) {
    const slots: Slot[] = []
    let cursor = 0
    let changed = false
    let effects: Array<() => void> = []
    let layouts: Array<() => void> = []
    const schedule = (queue: Array<() => void>, callback: () => void | (() => void), deps: readonly unknown[]) => {
        const index = cursor++
        const previous = slots[index]
        if (
            !previous ||
            previous.deps?.length !== deps.length ||
            deps.some((value, at) => !Object.is(value, previous.deps?.[at]))
        ) {
            queue.push(() => {
                previous?.cleanup?.()
                slots[index] = { deps, cleanup: callback() ?? undefined }
            })
        }
    }
    const hooks: Record<string, unknown> = {
        useState: <T,>(initial: T | (() => T)) => {
            const index = cursor++
            const slot = (slots[index] ??= { value: typeof initial === 'function' ? (initial as () => T)() : initial })
            return [
                slot.value,
                (update: T | ((previous: T) => T)) => {
                    const next = typeof update === 'function' ? (update as (previous: T) => T)(slot.value as T) : update
                    changed ||= !Object.is(slot.value, next)
                    slot.value = next
                },
            ]
        },
        useRef: <T,>(current: T) => {
            const index = cursor++
            return (slots[index] ??= { value: { current } }).value
        },
        useMemo: <T,>(build: () => T, deps: readonly unknown[]) => {
            const index = cursor++
            const previous = slots[index]
            if (
                !previous ||
                previous.deps?.length !== deps.length ||
                deps.some((value, at) => !Object.is(value, previous.deps?.[at]))
            ) {
                slots[index] = { value: build(), deps }
            }
            return slots[index].value
        },
        useEffect: (callback: () => void | (() => void), deps: readonly unknown[]) => schedule(effects, callback, deps),
        useLayoutEffect: (callback: () => void | (() => void), deps: readonly unknown[]) =>
            schedule(layouts, callback, deps),
    }
    hooks.useCallback = <T,>(callback: T, deps: readonly unknown[]) =>
        (hooks.useMemo as (build: () => T, deps: readonly unknown[]) => T)(() => callback, deps)
    const component = sourceCallback<(props: P) => Element>(file, name, {
        React,
        Fragment: React.Fragment,
        useTranslation: () => ({ t }),
        useId: () => 'fixture-endpoint',
        styles,
        ...hooks,
        ...(typeof extra === 'function' ? extra(hooks) : extra),
    })
    let output: Element
    return {
        props,
        render() {
            for (let attempt = 0; attempt < 10; ++attempt) {
                cursor = 0
                changed = false
                effects = []
                layouts = []
                output = component(this.props)
                if (changed) {
                    continue
                }
                for (const node of elements(output)) {
                    if (typeof node.type === 'string' && node.props.ref && typeof node.props.ref === 'object') {
                        const ref = node.props.ref as RefObject<unknown>
                        ref.current ??= { scrollTop: 0, focus: mock() }
                    }
                }
                layouts.forEach(callback => callback())
                effects.forEach(callback => callback())
                return output
            }
            throw new Error('Model view render did not settle')
        },
        unmount() {
            slots.forEach(slot => slot.cleanup?.())
        },
    }
}

function configured(
    provider: 'claude' | 'openai' | 'codex',
    viewStateRef?: RefObject<ModelInputListViewState | undefined>,
    initial = entries
) {
    const props = {
        provider,
        viewStateRef,
        entries: initial as ModelEntry[],
        onChange: (updated: ModelEntry[]) => {
            props.entries = updated
        },
        metadataEditing: true,
    }
    const mounted = mount(listFile, 'ModelInputList', props, hooks => ({
        usePageViewport: sourceCallback('hooks/usePagination.ts', 'usePageViewport', hooks),
        Input,
        Pagination,
        Button: Stub,
        IconX: Stub,
        Select: Stub,
        getModelEntriesValidationKey,
        MODEL_PAGE_SIZE: sourceInitializer(listFile, 'MODEL_PAGE_SIZE', {}),
        ADVANCED_BOOLEAN_FIELDS: sourceInitializer(listFile, 'ADVANCED_BOOLEAN_FIELDS', {}),
        THINKING_BOOLEAN_FIELDS: sourceInitializer(listFile, 'THINKING_BOOLEAN_FIELDS', {}),
    }))
    const snapshot = () => {
        const node = mounted.render()
        const paging = elements(node).find(value => value.type === Pagination)
        const body = find(node, value => value.props.className === 'entryList').props.ref as RefObject<{
            scrollTop: number
        }>
        return {
            search: find(node, value => value.type === Input).props.value,
            page: paging?.props.page ?? 1,
            first: find(node, value => value.type === 'input' && value.props['aria-label'] === 'model-name').props
                .value,
            scrollTop: body.current.scrollTop,
            expanded: find(node, value => value.type === 'details' && value.props.className === 'entryDetails').props
                .open,
            advanced: find(node, value => value.type === 'details' && value.props.className === 'advancedOptions').props
                .open,
        }
    }
    return {
        ...mounted,
        snapshot,
        page(page: number) {
            invoke(
                find(mounted.render(), node => node.type === Pagination),
                'onPageChange',
                page
            )
            mounted.render()
        },
        search(value: string) {
            invoke(
                find(mounted.render(), node => node.type === Input),
                'onChange',
                { target: { value } }
            )
            mounted.render()
        },
        scroll(top: number) {
            ;(
                find(mounted.render(), node => node.props.className === 'entryList').props.ref as RefObject<{
                    scrollTop: number
                }>
            ).current.scrollTop = top
        },
        expand(kind: 'entryDetails' | 'advancedOptions') {
            const target = { open: true }
            invoke(
                find(mounted.render(), node => node.type === 'details' && node.props.className === kind),
                'onToggle',
                { target, currentTarget: target }
            )
            mounted.render()
        },
    }
}

test('returning from a short model page restores the previous reading position', () => {
    const list = configured('openai', undefined, entries.slice(0, 21))
    list.scroll(180)
    list.page(2)
    expect(list.snapshot()).toMatchObject({ page: 2, scrollTop: 0 })
    list.page(1)
    expect(list.snapshot()).toMatchObject({ page: 1, scrollTop: 180 })
    list.unmount()
})

const renderShell = sourceCallback<
    (props: Record<string, unknown>) => ReactElement<{ bodyScrollReady: boolean; bodyScrollRef: RefObject<number> }>
>('pages/ProviderEditShell.tsx', 'ProviderPresentationShell', {
    React,
    useTranslation: () => ({ t }),
    Modal,
    SecondaryScreenShell: Stub,
    Button: Stub,
    layoutStyles: {},
})
function restoreBody(body: { scrollTop: number }, ref: RefObject<number>, ready: boolean) {
    return sourceCallback<() => (() => void) | undefined>(
        'components/ui/Modal.tsx',
        'useLayoutEffect',
        {
            open: true,
            bodyRef: { current: body },
            bodyScrollRef: ref,
            bodyScrollReady: ready,
        },
        'body.scrollTop = bodyScrollRef.current'
    )()
}

for (const provider of ['claude', 'openai'] as const) {
    test(`${provider} route back restores configured model search, page, details and inner scroll`, async () => {
        const route = sourceExpression<RouteObject>(
            'router/MainRoutes.tsx',
            (node, tree) =>
                ts.isObjectLiteralExpression(node) &&
                node.getText(tree).includes(`path: '/credentials/${provider}/:index'`),
            {
                React,
                AiProvidersClaudeEditLayout: Stub,
                AiProvidersClaudeEditPage: Stub,
                AiProvidersClaudeModelsPage: Stub,
                AiProvidersOpenAIEditLayout: Stub,
                AiProvidersOpenAIEditPage: Stub,
                AiProvidersOpenAIModelsPage: Stub,
            }
        )
        const root = `/credentials/${provider}/1`
        const router = createMemoryRouter([route], { initialEntries: [root] })
        const viewStateRef: RefObject<ModelInputListViewState | undefined> = { current: undefined }
        try {
            const layoutId = router.state.matches[0].route.id
            const before = configured(provider, viewStateRef)
            before.search('model')
            before.page(2)
            before.expand('entryDetails')
            before.expand('advancedOptions')
            before.scroll(336)
            expect(before.snapshot()).toEqual({
                search: 'model',
                page: 2,
                first: 'model-021',
                scrollTop: 336,
                expanded: true,
                advanced: true,
            })
            const expected = before.snapshot()
            before.unmount()
            await router.navigate(`${root}/models`)
            expect(router.state.matches[0].route.id).toBe(layoutId)
            await router.navigate(-1)
            const returned = configured(provider, viewStateRef)
            expect(returned.snapshot()).toEqual(expected)
            returned.props.entries = [...entries, { name: 'discovered-model', alias: '' }]
            expect(returned.snapshot().page).toBe(2)
            expect(returned.snapshot().scrollTop).toBe(336)
            returned.search('model-060')
            expect(returned.snapshot()).toMatchObject({ page: 1, first: 'model-060', scrollTop: 0 })
            returned.unmount()
            const fresh = configured(provider, { current: undefined })
            expect(fresh.snapshot()).toEqual({
                search: '',
                page: 1,
                first: 'model-001',
                scrollTop: 0,
                expanded: false,
                advanced: false,
            })
            fresh.unmount()
        } finally {
            router.dispose()
        }
    })

    test(`${provider} model merge retains expanded entries after removing an earlier empty row`, () => {
        const previous = entries.map((entry, index) => (index === 20 ? { name: '', alias: '' } : entry))
        let form = { modelEntries: previous }
        const modelListViewRef: RefObject<ModelInputListViewState | undefined> = {
            current: { search: 'model', page: 2, scrollTop: 336, expanded: [20, 21], advanced: [21, 999] },
        }
        const merge = sourceCallback<(models: ModelInfo[]) => void>(
            'hooks/useProviderEditLayout.ts',
            'mergeDiscoveredModels',
            {
                modelListViewRef,
                mergeProviderModelEntries,
                setForm: (update: (previous: typeof form) => typeof form) => {
                    form = update(form)
                },
                showNotification: mock(),
                mergeNotificationKey: 'added',
                t,
            }
        )
        merge([{ name: 'new-discovered-model' }])
        expect(form.modelEntries[20]).toBe(previous[21])
        expect(modelListViewRef.current).toEqual({
            search: 'model',
            page: 2,
            scrollTop: 336,
            expanded: [20],
            advanced: [20],
        })
        const returned = configured(provider, modelListViewRef, form.modelEntries)
        expect(returned.snapshot()).toEqual({
            search: 'model',
            page: 2,
            first: 'model-022',
            scrollTop: 336,
            expanded: true,
            advanced: true,
        })
        returned.unmount()
    })

    test(`${provider} editor passes its layout-owned viewport through ModelConfigSection to ModelInputList`, () => {
        const viewStateRef = { current: undefined }
        const page = `pages/AiProviders${provider === 'claude' ? 'Claude' : 'OpenAI'}EditPage.tsx`
        const section = sourceExpression<ReactElement<{ viewStateRef: typeof viewStateRef }>>(
            page,
            node => ts.isJsxElement(node) && node.openingElement.tagName.getText() === 'ModelConfigSection',
            {
                React,
                ModelConfigSection: Stub,
                ModelTestPanel: Stub,
                t,
                hasIndexParam: true,
                form: { modelEntries: entries },
                setForm: Stub,
                modelListViewRef: viewStateRef,
                modelFetchLabel: 'discover',
                openClaudeModelDiscovery: Stub,
                openOpenaiModelDiscovery: Stub,
                CLAUDE_MODEL_DISCOVERY_BUTTON_ID: 'fixture',
                OPENAI_MODEL_DISCOVERY_BUTTON_ID: 'fixture',
                controlsDisabled: false,
                testModel: '',
                resolvedTestModel: '',
                setTestModel: Stub,
                testStatus: 'idle',
                setTestStatus: Stub,
                testMessage: '',
                setTestMessage: Stub,
                modelSelectOptions: [],
                availableModels: [],
                isTesting: false,
                runClaudeConnectivityTest: Stub,
                runOpenAIConnectivityTest: Stub,
            }
        )
        const child = sourceCallback<(props: unknown) => ReactElement>(
            'components/common/ModelConfigSection.tsx',
            'ModelConfigSection',
            {
                React,
                useTranslation: () => ({ t }),
                ModelInputList,
                Button: Stub,
                styles: {},
            }
        )(section.props)
        expect(section.props.viewStateRef).toBe(viewStateRef)
        expect(find(child, node => node.type === ModelInputList).props.viewStateRef).toBe(viewStateRef)
    })
}

test('configured list clamps an obsolete page and retains the already-mounted nested modal behavior', () => {
    const ref: RefObject<ModelInputListViewState | undefined> = {
        current: { search: '', page: 3, scrollTop: 336, expanded: [], advanced: [] },
    }
    const reduced = configured('claude', ref, entries.slice(0, 10))
    expect(reduced.snapshot()).toMatchObject({ page: 1, first: 'model-001', scrollTop: 0 })
    reduced.unmount()
    const nested = configured('codex')
    nested.page(2)
    nested.scroll(336)
    expect(nested.snapshot()).toMatchObject({ page: 2, first: 'model-021', scrollTop: 336 })
    nested.unmount()
})

function discovery(
    viewStates = new Map<string, ProviderModelsViewState>(),
    key = 'fixture-models',
    initial: Partial<ProviderModelsPageProps> = {}
) {
    let generation = 1
    const pending = Promise.withResolvers<ModelInfo[]>()
    const fetchModels = mock(() => pending.promise)
    const deps = ['fixture-source']
    const presentation = { bodyScrollRef: { current: 200 } }
    const mounted = mount(
        modelsFile,
        'ProviderModelsPage',
        {
            viewStates,
            viewSource: ['fixture-source'],
            i18nPrefix: 'openai_models',
            disableControls: false,
            initialLoading: false,
            saving: false,
            configuredModelEntries: [],
            mergeDiscoveredModels: mock(),
            buildEndpoint: () => 'https://provider.fixture.invalid/v1/models',
            fetchModels,
            fetchDeps: deps,
            canAutoFetch: () => true,
            ...initial,
        } satisfies ProviderModelsPageProps,
        {
            useLocation: () => ({ key }),
            useNavigate: () => Stub,
            useProviderEditPresentation: () => presentation,
            useAuthStore: () => generation,
            apiClient: { getAuthGeneration: () => generation },
            filterProviderDiscoveryModels,
            findMissingProviderModelNames,
            canApplyDiscoveredModels,
            useEdgeSwipeBack: () => ({ current: null }),
            ProviderPresentationShell,
            ProviderModelSelectionContent,
            Button: Stub,
            Card: Stub,
            layoutStyles: {},
        }
    )
    return {
        ...mounted,
        pending,
        fetchModels,
        presentation,
        content() {
            return find(mounted.render(), node => node.type === ProviderModelSelectionContent)
        },
        shell() {
            return renderShell({ ...mounted.render().props, renderPrimaryAction: Stub })
        },
        changeGeneration() {
            ++generation
        },
    }
}

test('discovery scroll waits through the initial pre-fetch frame and fetching until results have height', async () => {
    const page = discovery()
    let maximum = 20
    let scrollTop = 0
    const body = {
        get scrollTop() {
            return scrollTop
        },
        set scrollTop(value: number) {
            scrollTop = Math.min(value, maximum)
        },
    }
    expect(page.shell().props.bodyScrollReady).toBe(false)
    expect(restoreBody(body, page.presentation.bodyScrollRef, page.shell().props.bodyScrollReady)).toBeUndefined()
    expect(page.presentation.bodyScrollRef.current).toBe(200)
    await flush()
    expect(page.fetchModels).toHaveBeenCalledTimes(1)
    expect(page.content().props.fetching).toBe(true)
    expect(page.shell().props.bodyScrollReady).toBe(false)
    page.pending.resolve(entries)
    await flush()
    maximum = 400
    expect(page.shell().props.bodyScrollReady).toBe(true)
    const cleanup = restoreBody(body, page.presentation.bodyScrollRef, page.shell().props.bodyScrollReady)
    expect(body.scrollTop).toBe(200)
    cleanup!()
    page.unmount()
})

test('discovery forward restores query, selection draft, only-selected and the same list viewport', async () => {
    const views = new Map<string, ProviderModelsViewState>()
    const first = discovery(views)
    first.render()
    await flush()
    first.pending.resolve(entries)
    await flush()
    invoke(first.content(), 'onSearchChange', 'model')
    invoke(first.content(), 'onToggleSelection', 'model-021')
    invoke(first.content(), 'onToggleSelection', 'model-022')
    invoke(first.content(), 'onToggleSelection', 'model-023')
    invoke(first.content(), 'onOnlySelectedChange', true)
    const viewport = first.content().props.listViewRef as RefObject<ModelCheckboxListViewState | undefined>
    viewport.current = { page: 2, pageSize: 20, scrollTop: 336, filterKey: 'model:true' }
    first.unmount()
    const forward = discovery(views, 'fixture-models', { configuredModelEntries: [{ name: 'model-021', alias: '' }] })
    expect(forward.content().props.search).toBe('model')
    expect(forward.content().props.onlySelected).toBe(true)
    expect(forward.content().props.listViewRef).toBe(viewport)
    expect(forward.shell().props.bodyScrollReady).toBe(false)
    await flush()
    forward.pending.resolve(entries.filter(model => model.name !== 'model-022'))
    await flush()
    expect(forward.content().props.selected).toEqual(new Set(['model-023']))
    expect(forward.content().props.search).toBe('model')
    expect(forward.props.mergeDiscoveredModels).not.toHaveBeenCalled()
    const action = (
        forward.render().props.renderPrimaryAction as () => ReactElement<{ disabled: boolean; onClick: () => void }>
    )()
    expect(action.props.disabled).toBe(false)
    action.props.onClick()
    expect(forward.props.mergeDiscoveredModels).toHaveBeenCalledWith([entries[22]])
    forward.unmount()
    const fresh = discovery(views, 'new-history-entry')
    expect(fresh.content().props.search).toBe('')
    expect(fresh.content().props.onlySelected).toBe(false)
    expect(fresh.content().props.selected).toEqual(new Set())
    fresh.unmount()
})

test('discovery rejects another source snapshot and reports failure without applying a stale selection', async () => {
    const views = new Map<string, ProviderModelsViewState>([
        [
            'fixture-models',
            {
                source: [1, 'previous-source'],
                search: 'old-query',
                selected: new Set(['old-model']),
                onlySelected: true,
                listViewRef: { current: undefined },
            },
        ],
    ])
    const page = discovery(views)
    expect(page.content().props.search).toBe('')
    expect(page.content().props.selected).toEqual(new Set())
    await flush()
    page.pending.reject(new Error('synthetic discovery failure'))
    await flush()
    expect(page.content().props.error).toContain('synthetic discovery failure')
    expect(page.content().props.selected).toEqual(new Set())
    expect(page.shell().props.bodyScrollReady).toBe(true)
    expect(page.props.mergeDiscoveredModels).not.toHaveBeenCalled()
    page.unmount()
})

test('discovery readiness resets immediately when inputs change and settles without an automatic request', async () => {
    const page = discovery(new Map(), 'fixture-models', { canAutoFetch: () => false })
    expect(page.shell().props.bodyScrollReady).toBe(false)
    await flush()
    expect(page.shell().props.bodyScrollReady).toBe(true)
    expect(page.fetchModels).not.toHaveBeenCalled()
    page.props.fetchDeps = ['changed-source']
    expect(page.shell().props.bodyScrollReady).toBe(false)
    await flush()
    expect(page.shell().props.bodyScrollReady).toBe(true)
    page.props.initialLoading = true
    expect(page.shell().props.bodyScrollReady).toBe(false)
    page.unmount()
})

function checkboxList(
    viewStateRef: RefObject<ModelCheckboxListViewState | undefined>,
    filterKey = 'model:false',
    models: ModelInfo[] = entries
) {
    return mount(
        'pages/ModelCheckboxList.tsx',
        'ModelCheckboxList',
        {
            models,
            viewStateRef,
            filterKey,
            selected: new Set<string>(),
            missingModelNames: new Set(models.map(model => model.name)),
            onToggle: Stub,
        },
        hooks => ({
            usePagination: sourceCallback('hooks/usePagination.ts', 'usePagination', {
                ...hooks,
                usePageViewport: sourceCallback('hooks/usePagination.ts', 'usePageViewport', hooks),
                DEFAULT_PAGE_SIZE: 20,
            }),
            Pagination,
            SelectionCheckbox: Stub,
        })
    )
}

test(
    'discovered model pagination restores page size and inner scroll, clamps removed pages' +
        ' and resets on a new query',
    () => {
        const viewport: RefObject<ModelCheckboxListViewState | undefined> = { current: undefined }
        const first = checkboxList(viewport)
        invoke(
            find(first.render(), node => node.type === Pagination),
            'onPageChange',
            2
        )
        let node = first.render()
        ;(
            find(node, value => value.props.className === 'list').props.ref as RefObject<{ scrollTop: number }>
        ).current.scrollTop = 336
        first.unmount()
        const returned = checkboxList(viewport)
        node = returned.render()
        expect(find(node, value => value.type === Pagination).props.page).toBe(2)
        expect(
            (find(node, value => value.props.className === 'list').props.ref as RefObject<{ scrollTop: number }>)
                .current.scrollTop
        ).toBe(336)
        invoke(
            find(node, value => value.type === Pagination),
            'onPageSizeChange',
            50
        )
        node = returned.render()
        expect(find(node, value => value.type === Pagination).props.pageSize).toBe(50)
        returned.unmount()
        const resized = checkboxList(viewport)
        expect(find(resized.render(), value => value.type === Pagination).props.pageSize).toBe(50)
        resized.unmount()
        const narrowed = checkboxList(viewport, 'model-001:false', entries.slice(0, 1))
        expect(
            (
                find(narrowed.render(), value => value.props.className === 'list').props.ref as RefObject<{
                    scrollTop: number
                }>
            ).current.scrollTop
        ).toBe(0)
        narrowed.unmount()
        viewport.current = { page: 3, pageSize: 20, scrollTop: 336, filterKey: 'model:false' }
        const reduced = checkboxList(viewport, 'model:false', entries.slice(0, 5))
        expect(
            (
                find(reduced.render(), value => value.props.className === 'list').props.ref as RefObject<{
                    scrollTop: number
                }>
            ).current.scrollTop
        ).toBe(0)
        reduced.unmount()
    }
)

test('selection content passes the route-owned filter and viewport to the actual checkbox-list consumer', () => {
    const listViewRef = { current: undefined }
    const content = sourceCallback<(props: Record<string, unknown>) => ReactElement>(
        'pages/ModelDiscoveryModal.tsx',
        'ProviderModelSelectionContent',
        {
            React,
            useTranslation: () => ({ t }),
            useId: () => 'fixture',
            useState: () => [false, Stub],
            Button: Stub,
            Input,
            ToggleSwitch: Stub,
            ModelCheckboxList,
            styles: {},
        }
    )({
        i18nPrefix: 'fixture',
        discoveredModels: entries,
        filteredModels: entries,
        selected: new Set(['model-021']),
        onlySelected: true,
        onOnlySelectedChange: Stub,
        listViewRef,
        missingModelNames: new Set(entries.map(model => model.name)),
        search: 'model',
    })
    const list = find(content, node => node.type === ModelCheckboxList)
    expect(list.props.viewStateRef).toBe(listViewRef)
    expect(list.props.filterKey).toBe('model:true')
    expect(list.props.models).toEqual([entries[20]])
})

test('layout view ownership resets the refs and remounts route children on another draft or connection', () => {
    const file = 'hooks/useProviderEditLayout.ts'
    const useState = <T,>(initial: T | (() => T)) => [typeof initial === 'function' ? (initial as () => T)() : initial]
    const [initialList] = sourceInitializer<[RefObject<ModelInputListViewState | undefined>]>(
        file,
        'modelListViewRef',
        { useState }
    )
    const [initialDiscovery] = sourceInitializer<[Map<string, ProviderModelsViewState>]>(file, 'modelDiscoveryViews', {
        useState,
    })
    let owner = 'claude:1:0'
    let list = initialList
    let discovery = initialDiscovery
    const reset = (draftKey: string) =>
        runSourceStatement(
            file,
            node => ts.isIfStatement(node) && node.expression.getText() === 'viewOwner !== draftKey',
            {
                draftKey,
                viewOwner: owner,
                setViewOwner: (value: string) => {
                    owner = value
                },
                setModelListViewRef: (value: typeof list) => {
                    list = value
                },
                setModelDiscoveryViews: (value: typeof discovery) => {
                    discovery = value
                },
            }
        )
    reset('claude:1:0')
    expect(list).toBe(initialList)
    expect(discovery).toBe(initialDiscovery)
    reset('claude:1:1')
    expect(list).not.toBe(initialList)
    expect(list.current).toBeUndefined()
    expect(discovery).not.toBe(initialDiscovery)
    const previous = list
    reset('claude:2:1')
    expect(list).not.toBe(previous)
    expect(discovery.size).toBe(0)
    for (const vendor of ['Claude', 'OpenAI']) {
        const actualKey = sourceExpression<string>(
            `pages/AiProviders${vendor}EditLayout.tsx`,
            node =>
                ts.isPropertyAccessExpression(node) &&
                ts.isJsxExpression(node.parent) &&
                ts.isJsxAttribute(node.parent.parent) &&
                node.parent.parent.name.getText() === 'key',
            {
                layout: { draftKey: 'fixture-draft' },
            }
        )
        expect(actualKey).toBe('fixture-draft')
    }
})

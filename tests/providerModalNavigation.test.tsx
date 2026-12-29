import { parseTextList } from '@/components/providers/utils'
import { entriesToModels, getModelEntriesValidationKey, modelsToEntries } from '@/components/ui/modelInputListUtils'
import {
    createProviderEditModalState,
    resolveProviderEditModalState,
    withProviderEditReturnFocus,
} from '@/hooks/useProviderEditPresentation'
import { findProviderConfigIndexByAuthIndex } from '@/services/api/providers'
import { normalizeClaudeFingerprintProfile } from '@/services/api/transformers'
import { getCredentialRetryValidationKey, getRequestScopedErrorsValidationKey } from '@/utils/credentialOverrides'
import { getCredentialWeightValidationKey } from '@/utils/credentialWeight'
import { buildHeaderObject } from '@/utils/headers'
import type { ModelInfo } from '@/utils/models'
import { mergeProviderModelEntries } from '@/utils/providerModels'
import { expect, mock, test } from 'bun:test'
import React, { type ReactElement } from 'react'
import { type BlockerFunction, createMemoryRouter, type Location, type RouteObject } from 'react-router'
import ts from 'typescript'
import { sourceCallback, sourceExpression, sourceInitializer } from './sourceCallbacks'

const layoutFile = 'hooks/useProviderEditLayout.ts'
const modelsFile = 'pages/ProviderModelsPage.tsx'
const t = (key: string) => key
const Stub = () => null
const Modal = () => null
const SecondaryScreenShell = () => null

function editorRouter(vendor: string) {
    const path = `/credentials/${vendor}/:index`
    const route = sourceExpression<RouteObject>(
        'router/MainRoutes.tsx',
        (node, tree) => ts.isObjectLiteralExpression(node) && node.getText(tree).includes(`path: '${path}'`),
        {
            React,
            AiProvidersClaudeEditLayout: Stub,
            AiProvidersClaudeEditPage: Stub,
            AiProvidersClaudeModelsPage: Stub,
            AiProvidersOpenAIEditLayout: Stub,
            AiProvidersOpenAIEditPage: Stub,
            AiProvidersOpenAIModelsPage: Stub,
            AiProvidersCodexEditPage: Stub,
            AiProvidersGeminiEditPage: Stub,
            AiProvidersVertexEditPage: Stub,
            AiProvidersInteractionsEditPage: Stub,
            AiProvidersMetaEditPage: Stub,
            AiProvidersXAIEditPage: Stub,
        }
    )
    const router = createMemoryRouter([{ path: '/credentials', element: <Stub /> }, route], {
        initialEntries: ['/credentials?provider=fixture&view=cards'],
    })
    let pending = Promise.resolve()
    const navigate = (
        to: Parameters<typeof router.navigate>[0] | number,
        options?: Parameters<typeof router.navigate>[1]
    ) => {
        pending = typeof to === 'number' ? router.navigate(to) : router.navigate(to, options)
    }
    const open = sourceCallback<(route: string, focus: string) => void>(
        'components/credentials/VendorSection.tsx',
        'openProviderEditor',
        { navigate, location: router.state.location, createProviderEditModalState }
    )
    return { router, navigate, open, settled: () => pending }
}

const renderShell = sourceCallback<
    (props: Record<string, unknown>) => ReactElement<{
        onClose: () => void
        onBack: () => void
        returnFocusId?: string
        bodyScrollRef?: { current: number }
        bodyScrollReady: boolean
    }>
>('pages/ProviderEditShell.tsx', 'ProviderPresentationShell', {
    React,
    useTranslation: () => ({ t }),
    Modal,
    SecondaryScreenShell,
    Button: Stub,
    layoutStyles: {},
})

const scrollPositions = sourceInitializer<Map<string, Map<string, { current: number }>>>(
    'hooks/useProviderEditPresentation.ts',
    'activePresentationTokens',
    {}
)

function presentationFor(location: Location) {
    const state = resolveProviderEditModalState(location.state, location.pathname)
    if (state && !scrollPositions.has(state.presentationToken)) {
        scrollPositions.set(state.presentationToken, new Map())
    }
    return sourceCallback<() => (NonNullable<typeof state> & { bodyScrollRef: { current: number } }) | null>(
        'hooks/useProviderEditPresentation.ts',
        'useProviderEditPresentation',
        {
            useLocation: () => location,
            resolveProviderEditModalState,
            activePresentationTokens: scrollPositions,
        }
    )()
}

function shell(location: Location, onBack: () => void, background?: Location) {
    const presentation = presentationFor(location)
    const pageLocation = sourceInitializer<Location>('components/layout/MainLayout.tsx', 'pageLocation', {
        providerModal: presentation,
        location,
    })
    expect(pageLocation).toBe(background ?? location)
    const element = renderShell({ presentation, onBack, renderPrimaryAction: Stub })
    expect(element.type).toBe(background ? Modal : SecondaryScreenShell)
    return element
}

test('provider shell waits for form loading before restoring the route body', () => {
    const state = createProviderEditModalState({
        pathname: '/credentials',
        search: '',
        hash: '',
        state: null,
        key: 'fixture-list',
    })
    const presentation = presentationFor({
        pathname: '/credentials/claude/0',
        search: '',
        hash: '',
        state,
        key: 'fixture-editor',
    })!
    presentation.bodyScrollRef.current = 630
    const element = renderShell({ presentation, loading: true, onBack: Stub, renderPrimaryAction: Stub })
    expect(element.props.bodyScrollRef).toBe(presentation.bodyScrollRef)
    expect(element.props.bodyScrollReady).toBe(false)
    expect(mountBody(element.props).body.scrollTop).toBe(0)
    expect(presentation.bodyScrollRef.current).toBe(630)
})

function mountBody(props: { bodyScrollRef?: { current: number }; bodyScrollReady: boolean }) {
    const body = { scrollTop: 0 }
    const cleanup = sourceCallback<() => (() => void) | undefined>(
        'components/ui/Modal.tsx',
        'useLayoutEffect',
        { open: true, bodyRef: { current: body }, ...props },
        'body.scrollTop = bodyScrollRef.current'
    )()
    return { body, cleanup }
}

for (const vendor of ['claude', 'openai'] as const) {
    test(`${vendor} restores each modal history entry after model back, apply and forward`, async () => {
        const editorScroll = 730
        const modelScroll = 280
        const updatedScroll = 760
        const { router, navigate, open, settled } = editorRouter(vendor)
        const root = `/credentials/${vendor}/1`
        const background = router.state.location
        try {
            open(root, 'fixture-edit-button')
            await settled()
            const editorLocation = router.state.location
            const first = mountBody(shell(editorLocation, Stub, background).props)
            first.body.scrollTop = editorScroll
            first.cleanup!()

            await router.navigate(`${root}/models`, {
                state: withProviderEditReturnFocus(editorLocation.state, 'fixture-model-button'),
            })
            const modelLocation = router.state.location
            const models = mountBody(shell(modelLocation, Stub, background).props)
            expect(models.body.scrollTop).toBe(0)
            models.body.scrollTop = modelScroll
            models.cleanup!()

            await router.navigate(-1)
            const returned = mountBody(shell(router.state.location, Stub, background).props)
            expect(returned.body.scrollTop).toBe(editorScroll)
            returned.body.scrollTop = updatedScroll
            returned.cleanup!()

            await router.navigate(1)
            const forwarded = mountBody(shell(router.state.location, Stub, background).props)
            expect(forwarded.body.scrollTop).toBe(modelScroll)
            forwarded.cleanup!()
            sourceInitializer<() => void>(modelsFile, 'handleApply', {
                sourceLoaded: true,
                authGeneration: 1,
                apiClient: { getAuthGeneration: () => 1 },
                models: [],
                selected: new Set(),
                mergeDiscoveredModels: mock(),
                handleBack: () => navigate(-1),
            })()
            await settled()
            const applied = mountBody(shell(router.state.location, Stub, background).props)
            expect(applied.body.scrollTop).toBe(updatedScroll)
            applied.cleanup!()

            await router.navigate(-1)
            expect(router.state.location).toEqual(background)
            open(root, 'fixture-edit-button')
            await settled()
            const fresh = mountBody(shell(router.state.location, Stub, background).props)
            expect(fresh.body.scrollTop).toBe(0)
            fresh.cleanup!()
        } finally {
            router.dispose()
        }
    })

    test(`${vendor} list editor preserves modal history through model cancel/apply, dirty close and save`, async () => {
        const { router, navigate, open, settled } = editorRouter(vendor)
        const background = router.state.location
        const root = `/credentials/${vendor}/1`
        const pageFile = `pages/AiProviders${vendor === 'claude' ? 'Claude' : 'OpenAI'}EditPage.tsx`
        const providerLayout = `pages/AiProviders${vendor === 'claude' ? 'Claude' : 'OpenAI'}EditLayout.tsx`
        const existingModels = [
            { name: 'deepseek-v4-1-flash', alias: 'fixture-alias', maxContextLength: 1048576 },
            {
                name: 'qwen4-35b-a3b-uncensored',
                maxContextLength: 1048576,
                thinking: { levels: ['none', 'low', 'medium', 'high', 'xhigh'] },
            },
        ]
        let form = {
            apiKey: 'synthetic-key',
            authIndex: 'synthetic-auth',
            name: 'Synthetic provider',
            baseUrl: 'https://provider.fixture.invalid',
            prefix: 'unsaved-prefix',
            headers: [],
            excludedText: '',
            fingerprintProfile: '',
            apiKeyEntries: [],
            modelEntries: modelsToEntries(existingModels),
        }
        const originalEntries = form.modelEntries
        const back = () =>
            sourceCallback<() => void>(layoutFile, 'handleBack', {
                navigate,
                location: router.state.location,
            })()
        const openModels = async () => {
            sourceInitializer<() => void>(pageFile, `open${vendor === 'claude' ? 'Claude' : 'Openai'}ModelDiscovery`, {
                navigate,
                location: router.state.location,
                withProviderEditReturnFocus,
                CLAUDE_MODEL_DISCOVERY_BUTTON_ID: 'provider-model-discovery-claude',
                OPENAI_MODEL_DISCOVERY_BUTTON_ID: 'provider-model-discovery-openai',
                form,
                showNotification: mock(),
                t,
            })()
            await settled()
        }
        const modelBack = () =>
            sourceCallback<() => void>(modelsFile, 'handleBack', {
                navigate,
                presentation: resolveProviderEditModalState(
                    router.state.location.state,
                    router.state.location.pathname
                ),
            })()
        try {
            open(root, 'fixture-edit-button')
            await settled()
            expect(shell(router.state.location, back, background).props.returnFocusId).toBe('fixture-edit-button')
            const layoutRouteId = router.state.matches[0].route.id
            const { shouldBlock } = sourceInitializer<{ shouldBlock: BlockerFunction }>(layoutFile, 'guardOptions', {
                canGuard: true,
                isDirty: true,
                editorRootPath: root,
                t,
            })
            const allowance = {
                allowNextNavigationUntilRef: { current: 0 },
                allowNextNavigationKeyRef: { current: '' },
            }
            const guard = sourceCallback<BlockerFunction>('hooks/useUnsavedChangesGuard.ts', 'shouldBlockFunction', {
                ...allowance,
                shouldBlock,
            })
            router.getBlocker('fixture-draft', guard)

            await openModels()
            expect(router.state.location.pathname).toBe(`${root}/models`)
            expect(router.state.matches[0].route.id).toBe(layoutRouteId)
            shell(router.state.location, modelBack, background)
            await router.navigate(-1)
            expect(router.state.location.pathname).toBe(root)
            shell(router.state.location, back, background)
            await router.navigate(1)
            expect(router.state.location.pathname).toBe(`${root}/models`)
            shell(router.state.location, modelBack, background).props.onClose()
            await settled()
            expect(router.state.location.pathname).toBe(root)
            expect(form.modelEntries).toBe(originalEntries)

            await openModels()
            const mergeDiscoveredModels = sourceCallback<(models: ModelInfo[]) => void>(
                layoutFile,
                'mergeDiscoveredModels',
                {
                    setForm: (update: (previous: typeof form) => typeof form) => {
                        form = update(form)
                    },
                    mergeProviderModelEntries,
                    modelListViewRef: { current: undefined },
                    showNotification: mock(),
                    mergeNotificationKey: 'added',
                    t,
                }
            )
            sourceInitializer<() => void>(modelsFile, 'handleApply', {
                sourceLoaded: true,
                authGeneration: 1,
                apiClient: { getAuthGeneration: () => 1 },
                models: [{ name: existingModels[1].name }, { name: 'new-fixture-model' }],
                selected: new Set([existingModels[1].name, 'new-fixture-model']),
                mergeDiscoveredModels,
                handleBack: modelBack,
            })()
            await settled()
            expect(router.state.location.pathname).toBe(root)
            expect(form.modelEntries.slice(0, 2)).toEqual(originalEntries)
            expect(form.modelEntries[2]).toEqual({ name: 'new-fixture-model', alias: '' })
            expect(form.prefix).toBe('unsaved-prefix')

            shell(router.state.location, back, background).props.onClose()
            await settled()
            expect(router.getBlocker('fixture-draft', guard).state).toBe('blocked')
            router.getBlocker('fixture-draft', guard).reset!()
            expect(router.state.location.pathname).toBe(root)
            shell(router.state.location, back, background)

            const write = mock(async (_index: number, payload: unknown) => [payload])
            const notify = mock()
            const save = sourceCallback<(context: Record<string, unknown>) => Promise<void>>(providerLayout, 'onSave', {
                t,
                showNotification: notify,
                updateConfigValue: mock(),
                providersApi: { patchClaudeConfig: write, patchOpenAIProvider: write },
                nativeToolSearchAvailable: false,
                getCredentialWeightValidationKey,
                getCredentialRetryValidationKey,
                getRequestScopedErrorsValidationKey,
                getModelEntriesValidationKey,
                findProviderConfigIndexByAuthIndex,
                normalizeClaudeFingerprintProfile,
                buildHeaderObject,
                entriesToModels,
                parseTextList,
                buildClaudeSignature: JSON.stringify,
                buildOpenAISignature: JSON.stringify,
                getErrorMessage: String,
            })
            await save({
                isCurrent: () => true,
                form,
                editIndex: 1,
                testModel: '',
                configs: [{ authIndex: 'other' }, { ...form }],
                setConfigs: mock(),
                setSaving: mock(),
                updateBaselineSignature: mock(),
                allowNextNavigation: sourceCallback<() => void>(
                    'hooks/useUnsavedChangesGuard.ts',
                    'allowNextNavigation',
                    allowance
                ),
                handleBack: back,
            })
            await settled()
            expect(write).toHaveBeenCalledTimes(1)
            expect(write.mock.calls[0][1]).toMatchObject({
                prefix: 'unsaved-prefix',
                models: [...existingModels, { name: 'new-fixture-model' }],
            })
            expect(notify.mock.calls[0]?.[1]).toBe('success')
            expect(router.state.location).toEqual(background)
        } finally {
            router.dispose()
        }
    })

    test(`${vendor} direct and refreshed edit/model links retain the full-page presentation`, async () => {
        const { router, navigate, open, settled } = editorRouter(vendor)
        try {
            open(`/credentials/${vendor}/1`, 'fixture-edit-button')
            await settled()
            const oldState = router.state.location.state
            for (const suffix of ['', '/models']) {
                const pathname = `/credentials/${vendor}/1${suffix}`
                for (const state of [null, { ...oldState, presentationToken: 'previous-document-token' }]) {
                    await router.navigate(pathname, { state })
                    const back = sourceCallback<() => void>(suffix ? modelsFile : layoutFile, 'handleBack', {
                        navigate,
                        location: router.state.location,
                        presentation: null,
                    })
                    shell(router.state.location, back)
                    if (suffix) {
                        shell(router.state.location, back).props.onBack()
                        await settled()
                        expect(router.state.location.pathname).toBe(`/credentials/${vendor}/1`)
                        expect(
                            resolveProviderEditModalState(router.state.location.state, router.state.location.pathname)
                        ).toBeNull()
                    }
                }
            }
        } finally {
            router.dispose()
        }
    })
}

for (const vendor of ['gemini', 'codex', 'vertex', 'interactions', 'meta', 'xai']) {
    test(`${vendor} uses the shared list modal and closes to the same list location`, async () => {
        const { router, navigate, open, settled } = editorRouter(vendor)
        const background = router.state.location
        try {
            open(`/credentials/${vendor}/1`, 'fixture-edit-button')
            await settled()
            const back = sourceCallback<() => void>('hooks/useEditPageNavigation.ts', 'handleBack', {
                navigate,
                location: router.state.location,
                fallbackPath: '/credentials',
            })
            shell(router.state.location, back, background).props.onClose()
            await settled()
            expect(router.state.location).toEqual(background)
        } finally {
            router.dispose()
        }
    })
}

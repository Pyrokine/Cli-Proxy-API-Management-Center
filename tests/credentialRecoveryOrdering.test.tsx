import { filterAuthFiles, sortAuthFilesByRecovery } from '@/components/credentials/authFileListLogic'
import { authFileSelectionKey } from '@/components/credentials/credentialsDataLifecycle'
import { buildPluginQuotaIdentity } from '@/components/credentials/pluginQuota'
import { AuthFileCardWithQuota } from '@/components/credentials/VendorSection'
import { Pagination } from '@/components/ui/Pagination'
import { downloadAuthFilesBatch } from '@/features/authFiles/batchDownload'
import { createProviderEditModalState, resolveProviderEditModalState } from '@/hooks/useProviderEditPresentation'
import { translations } from '@/i18n/locales'
import { normalizeAuthFilesResponse } from '@/services/api/authFiles'
import { useAuthStore } from '@/stores/useAuthStore'
import { useQuotaStore } from '@/stores/useQuotaStore'
import { useTimezoneStore } from '@/stores/useTimezoneStore'
import type { XaiBillingSummary } from '@/types'
import type { AuthFileItem } from '@/types/authFile'
import { quotaCredentialKey } from '@/utils/quota/credentialKey'
import { MINUTE_MS, SECOND_MS } from '@/utils/time/durations'
import { createSharedClock } from '@/utils/time/sharedClock'
import { describe, expect, test } from 'bun:test'
import { createInstance } from 'i18next'
import React, { type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import ts from 'typescript'
import { sourceCallback, sourceExpression, sourceInitializer } from './sourceCallbacks'

const pagePath = 'pages/CredentialsPage.tsx'
const now = Date.parse('2099-11-11T10:00:00Z')
const afterSeconds = (seconds: number) => now + seconds * SECOND_MS
const file = (provider: string, authIndex = provider): AuthFileItem => ({
    name: `${provider}-${authIndex}.json`,
    type: provider,
    authIndex,
})
const key = (entry: AuthFileItem) => quotaCredentialKey(entry.type, entry.name, entry.authIndex)
const window = (resetAtMs: number | null) => ({
    id: 'weekly',
    label: 'Weekly',
    usedPercent: 90,
    resetLabel: '',
    resetAtMs,
})
const emptyState = (): ReturnType<typeof useQuotaStore.getState> => ({
    ...useQuotaStore.getInitialState(),
    cacheGeneration: 0,
    subjectVersions: {},
    quotaMetadata: {},
    claudeQuota: {},
    codexQuota: {},
    devinQuota: {},
    antigravityQuota: {},
    geminiCliQuota: {},
    googleUltraQuota: {},
    kimiQuota: {},
    xaiQuota: {},
    metaQuota: {},
    pluginQuota: {},
})
const t = (value: string) => value
const billing = (periodType: 'weekly' | 'monthly', resetAtMs: number): XaiBillingSummary => ({
    periodType,
    resetAtMs,
    usagePercent: 90,
    productUsage: [],
    used: null,
    includedUsed: null,
    monthlyLimit: null,
    remaining: null,
    onDemandEnabled: null,
    onDemandCap: null,
    onDemandUsed: null,
    onDemandUsedPercent: null,
    usedPercent: null,
    prepaidBalance: null,
    amountUnit: 'unknown',
    currency: null,
    source: null,
    valueSource: {},
    auxiliaryErrors: [],
})

const scheduler = {
    getLastRefreshTime: () => null,
    getNextRefreshTime: () => null,
    getStatus: () => 'idle',
    isRefreshing: () => false,
    isAutoRefreshEnabled: () => false,
    refreshNow: () => {},
    refreshMany: () => {},
}

async function localizedCard(language: keyof typeof translations) {
    const locale = createInstance()
    await locale.init({
        lng: language,
        fallbackLng: false,
        resources: { [language]: { translation: translations[language] } },
    })
    const noAction = async () => {}
    return (entry: AuthFileItem, googleUltraAvailable = false) =>
        renderToStaticMarkup(
            <I18nextProvider i18n={locale}>
                <AuthFileCardWithQuota
                    file={entry}
                    position={1}
                    scheduler={{ ...scheduler, googleUltraAvailable }}
                    disableControls={false}
                    onToggle={noAction}
                    onRefresh={noAction}
                    onEdit={noAction}
                    onDelete={noAction}
                    onDownload={noAction}
                />
            </I18nextProvider>
        )
}

describe('credential recovery ordering in the consolidated page', () => {
    test('sorts across all providers, corrects server clock skew, and preserves equal and unknown input order', () => {
        const state = emptyState()
        const entries = ['claude', 'codex', 'devin', 'antigravity', 'gemini-cli', 'kimi', 'xai', 'meta', 'other'].map(
            provider => file(provider)
        )
        state.claudeQuota[key(entries[0])] = {
            status: 'success',
            windows: [window(afterSeconds(7)), window(afterSeconds(9))],
        }
        state.codexQuota[key(entries[1])] = { status: 'success', windows: [window(afterSeconds(6))] }
        state.devinQuota[key(entries[2])] = {
            status: 'success',
            windows: [{ id: 'daily', remainingPercent: 10, periodHours: 24, resetAtMs: afterSeconds(5) }],
        }
        state.antigravityQuota[key(entries[3])] = {
            status: 'success',
            serverTimeOffsetMs: 10 * SECOND_MS,
            groups: [{ id: 'a', label: 'A', models: [], remainingFraction: 0.1, resetAtMs: afterSeconds(11) }],
        }
        state.geminiCliQuota[key(entries[4])] = {
            status: 'success',
            buckets: [
                {
                    id: 'g',
                    label: 'G',
                    remainingFraction: 0.1,
                    remainingAmount: null,
                    resetTime: undefined,
                    tokenType: null,
                    resetAtMs: afterSeconds(2),
                },
            ],
        }
        state.kimiQuota[key(entries[5])] = {
            status: 'success',
            rows: [{ id: 'k', used: 9, limit: 10, resetAtMs: afterSeconds(2) }],
        }
        state.xaiQuota[key(entries[6])] = { status: 'success', billing: billing('weekly', afterSeconds(3)) }
        const original = [...entries]
        expect(sortAuthFilesByRecovery(entries, state, now, 7).map(entry => entry.type)).toEqual([
            'antigravity',
            'gemini-cli',
            'kimi',
            'xai',
            'devin',
            'codex',
            'claude',
            'meta',
            'other',
        ])
        expect(entries).toEqual(original)
    })

    test('orders Google Ultra by its actual reset and ignores expired and disabled monthly allowances', () => {
        const state = emptyState()
        const entries = ['other', 'disabled', 'expired', 'ready'].map(id => ({
            name: `${id}.json`,
            type: 'google-ultra',
            disabled: id === 'disabled',
        }))
        for (const [index, resetAtMs] of [null, afterSeconds(1), now - 1, afterSeconds(3)].entries()) {
            state.googleUltraQuota[key(entries[index])] = { status: 'success', remainingPercentage: 19, resetAtMs }
        }
        expect(sortAuthFilesByRecovery(entries, state, now, 1)).toEqual([entries[3], ...entries.slice(0, 3)])
    })

    test('ignores invalid, expired, loading and error quotas, subscription expiry and billing rollover', () => {
        const state = emptyState()
        const entries = ['past', 'invalid', 'loading', 'error', 'codex', 'xai', 'ready'].map(provider => file(provider))
        const ignored = [
            ['success', now],
            ['success', NaN],
            ['loading', now + 1],
            ['error', now + 1],
        ] as const
        for (const [index, [status, resetAtMs]] of ignored.entries()) {
            state.claudeQuota[key(entries[index])] = { status, windows: [window(resetAtMs)] }
        }
        state.codexQuota[key(entries[4])] = {
            status: 'success',
            windows: [],
            subscriptionActiveUntil: new Date(now + 1).toISOString(),
        }
        state.xaiQuota[key(entries[5])] = { status: 'success', billing: billing('monthly', now + 1) }
        const resetAtMs = now + MINUTE_MS
        state.claudeQuota[key(entries[6])] = {
            status: 'success',
            windows: [window(now - 1), window(Infinity), window(resetAtMs)],
        }
        expect(sortAuthFilesByRecovery(entries, state, now, 7)).toEqual([entries[6], ...entries.slice(0, 6)])
        expect(sortAuthFilesByRecovery(entries, state, resetAtMs, 7)).toEqual(entries)
    })

    test('retains available reset-credit expiry without promoting unavailable credits', () => {
        const state = emptyState()
        const codex = file('codex')
        const claude = file('claude')
        state.codexQuota[key(codex)] = {
            status: 'success',
            windows: [window(afterSeconds(5))],
            rateLimitResetCredits: [
                {
                    id: 'used',
                    status: 'used',
                    grantedAt: '',
                    expiresAt: new Date(now + 1).toISOString(),
                    expiryState: 'valid',
                },
                {
                    id: 'available',
                    status: 'available',
                    grantedAt: '',
                    expiresAt: new Date(afterSeconds(1)).toISOString(),
                    expiryState: 'valid',
                },
            ],
        }
        state.claudeQuota[key(claude)] = { status: 'success', windows: [window(afterSeconds(2))] }
        expect(sortAuthFilesByRecovery([claude, codex], state, now, 7)).toEqual([codex, claude])
        expect(sortAuthFilesByRecovery([claude, codex], state, afterSeconds(1), 7)).toEqual([claude, codex])
    })

    test('ignores a plugin observation belonging to an earlier credential or connection', () => {
        const state = emptyState()
        const plugin = { ...file('plugin'), supportsQuota: true }
        const claude = file('claude')
        const pluginObservation = {
            identity: 'earlier-connection',
            loading: false,
            payload: {
                groups: [{ buckets: [{ remainingFraction: 0.1, resetTime: new Date(afterSeconds(1)).toISOString() }] }],
            },
        }
        state.pluginQuota[key(plugin)] = { [String(plugin.authIndex)]: pluginObservation }
        state.claudeQuota[key(claude)] = { status: 'success', windows: [window(afterSeconds(2))] }
        expect(sortAuthFilesByRecovery([plugin, claude], state, now, 7)).toEqual([claude, plugin])
        pluginObservation.identity = buildPluginQuotaIdentity(plugin, 7, JSON.stringify([0, 0, 0]))
        expect(sortAuthFilesByRecovery([plugin, claude], state, now, 7)).toEqual([plugin, claude])
        expect(sortAuthFilesByRecovery([plugin, claude], state, now, 8)).toEqual([claude, plugin])
        expect(sortAuthFilesByRecovery([{ ...plugin, updatedAt: 'new-revision' }, claude], state, now, 7)).toEqual([
            claude,
            { ...plugin, updatedAt: 'new-revision' },
        ])
        state.cacheGeneration = 1
        expect(sortAuthFilesByRecovery([plugin, claude], state, now, 7)).toEqual([claude, plugin])
        state.cacheGeneration = 0
        state.subjectVersions[key(plugin)] = {
            localGeneration: 0,
            backendGeneration: 1,
            backendStateRevision: 1,
            minimumBackendGeneration: 0,
            tombstone: false,
        }
        expect(sortAuthFilesByRecovery([plugin, claude], state, now, 7)).toEqual([claude, plugin])
    })

    test('uses the same identity search and status filters before globally sorting and paginating', () => {
        const state = emptyState()
        const first = file('claude', 'first')
        const second = file('codex', 'second')
        const third = file('claude', 'third')
        const disabled = {
            ...file('claude', 'disabled'),
            status: ' DISABLED ',
            statusMessage: 'rejected',
        }
        state.claudeQuota[key(first)] = { status: 'success', windows: [window(afterSeconds(3))] }
        state.codexQuota[key(second)] = { status: 'success', windows: [window(afterSeconds(1))] }
        state.claudeQuota[key(third)] = { status: 'success', windows: [window(afterSeconds(2))] }
        const vendorData = new Map([
            ['claude', { authFiles: [first, third, disabled] }],
            ['codex', { authFiles: [second] }],
        ])
        const scope = {
            quotaState: state,
            visibleVendors: [
                { id: 'claude', label: 'Claude' },
                { id: 'codex', label: 'Codex' },
            ],
            vendorData,
            searchQuery: '',
            statusFilter: 'available',
            typeFilter: 'auth-file',
            quotaStatusMap: {},
            quota: undefined,
            t,
            filterAuthFiles,
            // noinspection JSUnusedGlobalSymbols
            sortAuthFilesByRecovery: sortAuthFilesByRecovery,
            quotaNowMs: now,
            apiClient: { getAuthGeneration: () => 7 },
        }
        const sort = (extra: Record<string, unknown> = {}) =>
            sourceCallback<() => AuthFileItem[]>(pagePath, 'sortedQuotaFiles', { ...scope, ...extra })()
        const sortedQuotaFiles = sort()
        expect(sortedQuotaFiles).toEqual([second, third, first])
        expect(sort({ statusFilter: 'disabled-problem' })).toEqual([disabled])
        expect(sort({ typeFilter: 'api-key' })).toEqual([])
        expect(sort({ searchQuery: 'third' })).toEqual([third])
        expect(sort({ searchQuery: 'Claude' })).toEqual([third, first])
        const quota = { value: 'relogin', metadata: {}, now }
        expect(sort({ quota })).toEqual([])
        const needsLogin = { ...first, requiresSignIn: true }
        const accounts = new Map([['claude', { authFiles: [needsLogin, third] }]])
        expect(sort({ quota, vendorData: accounts })).toEqual([needsLogin])
        const slice = sourceCallback<() => AuthFileItem[]>(pagePath, 'paginatedQuotaFiles', {
            sortedQuotaFiles,
            safeQuotaPage: 2,
            quotaPageSize: 2,
        })
        expect(slice()).toEqual([first])
        const visible = sourceCallback<() => string[]>(pagePath, 'visibleAuthFileKeys', {
            quotaSort: 'soonest',
            sortedQuotaFiles,
            authFileSelectionKey,
        })()
        expect(visible).toEqual([second, third, first].map(authFileSelectionKey))
        expect(new Set(visible).size).toBe(3)
    })

    test('the page renders the sorted page through the existing quota card and one global pager', async () => {
        const entries = [file('codex'), file('claude')]

        const selections: string[] = []

        const pages: number[] = []

        const sizes: number[] = []

        const operations: unknown[][] = []

        const fragment = sourceExpression<ReactElement>(
            pagePath,
            (node, tree) => ts.isJsxFragment(node) && node.getText(tree).includes('paginatedQuotaFiles.map'),
            {
                React,
                styles: { quotaGrid: 'quota-grid' },
                loading: false,
                authFiles: entries,
                paginatedQuotaFiles: entries,
                sortedQuotaFiles: [...entries, file('other')],
                AuthFileCardWithQuota,
                authFileSelectionKey,
                quotaScheduler: scheduler,
                quotaViewport: { viewportProps: {}, rememberPage: () => operations.push(['remember']) },
                safeQuotaPage: 2,
                quotaPageSize: 2,
                disableFileControls: false,
                toggleAuthFile: async (...args: unknown[]) => {
                    operations.push(['toggle', ...args])
                },
                openAuthFileEditor: (entry: AuthFileItem) => {
                    operations.push(['edit', entry])
                },
                deleteAuthFile: (name: string) => {
                    operations.push(['delete', name])
                },
                downloadAuthFile: async (name: string) => {
                    operations.push(['download', name])
                },
                // noinspection JSUnusedGlobalSymbols
                setModelsFileKey: (identity: string) => operations.push(['models', identity]),
                handleRefresh: async () => {},
                selectedItems: new Set([authFileSelectionKey(entries[0])]),
                // noinspection JSUnusedGlobalSymbols
                handleToggleSelect: (identity: string) => selections.push(identity),
                config: { usageStatisticsEnabled: false },
                authIndexUsageLoadFailed: true,
                authIndexTimeSeries: {},
                authIndexUsageWindow: {},
                Pagination,
                setQuotaPage: (page: number) => pages.push(page),
                // noinspection JSUnusedGlobalSymbols
                setQuotaPageSize: (size: number) => sizes.push(size),
                t,
            }
        )

        const children = React.Children.toArray(
            (
                fragment.props as {
                    children: React.ReactNode
                }
            ).children
        ) as ReactElement<Record<string, unknown>>[]

        const grid = children[0]

        const cards = grid.props.children as ReactElement<React.ComponentProps<typeof AuthFileCardWithQuota>>[]
        expect(cards.map(card => card.type)).toEqual([AuthFileCardWithQuota, AuthFileCardWithQuota])
        expect(cards.map(card => card.props.file)).toEqual(entries)
        expect(cards.map(card => card.props.position)).toEqual([3, 4])
        expect(cards[0].props.selected).toBe(true)
        cards[1].props.onSelect?.()
        expect(selections).toEqual([authFileSelectionKey(entries[1])])
        await cards[0].props.onToggle(entries[0], true)
        await cards[0].props.onEdit(entries[0])
        cards[0].props.onDelete(entries[0].name)
        await cards[0].props.onDownload(entries[0].name)
        cards[0].props.onModels?.()
        expect(operations).toEqual([
            ['toggle', entries[0], true],
            ['edit', entries[0]],
            ['delete', entries[0].name],
            ['download', entries[0].name],
            ['models', authFileSelectionKey(entries[0])],
        ])
        const pager = children.find(child => child.type === Pagination)!
        expect(pager.props).toMatchObject({ total: 3, page: 2, pageSize: 2 })
        const nextPageSize = 48
        ;(pager.props.onPageSizeChange as (size: number) => void)(nextPageSize)
        expect(sizes).toEqual([nextPageSize])
        expect(pages).toEqual([1])
        ;(pager.props.onPageChange as (page: number) => void)(2)
        expect(operations[operations.length - 1]).toEqual(['remember'])
        expect(pages).toEqual([1, 2])
        const html = renderToStaticMarkup(fragment)
        expect(html).toContain('quota-grid')
        expect(html).toContain('codex')
        expect(html).toContain('claude')
    })

    test('a disabled runtime verdict also protects reset controls when the boolean is absent', async () => {
        const render = await localizedCard('en')
        const html = render({ ...file('codex'), status: 'disabled' })
        const reset = html
            .match(/<button[^>]*>/g)
            ?.find(button => button.includes(translations.en.auth_files.quota_reset_codex_title))
        expect(reset).toContain('disabled=""')
        expect(html).toContain(translations.en.quota_tools.reset_cost)
    })

    test('gates Ultra actions by availability and Kimi international refresh by quota data', async () => {
        const auth = useAuthStore.getInitialState()
        const quota = useQuotaStore.getInitialState()
        const originalFeatures = auth.serverFeatures
        const originalKimi = quota.kimiQuota
        const messages = translations.en
        const render = await localizedCard('en')
        const refresh = `aria-label="${messages.auth_files.quota_refresh_hint}"`
        const relogin = `title="${messages.auth_login.relogin_button}"`
        const ultra = file('google-ultra')
        const international = file('kimi-ai')
        try {
            auth.serverFeatures = { oauth_targeted_relogin: true, oauth_targeted_relogin_providers: ['google-ultra'] }
            const active = render(ultra, true)
            expect(active).toContain(refresh)
            expect(active).toContain(relogin)
            for (const html of [
                render(ultra),
                render({ ...ultra, disabled: true }, true),
                render({ ...ultra, status: 'disabled' }, true),
                render({ ...ultra, type: undefined, provider: 'google-ultra', name: 'claude-legacy.json' }),
                render({ ...ultra, type: undefined, supportsQuota: true }),
            ]) {
                expect(html).not.toContain(refresh)
                expect(html).not.toContain(relogin)
            }
            quota.kimiQuota = {}
            expect(render(international)).toContain(messages.credentials.kimi_ai_quota_unavailable)
            expect(render(international)).not.toContain(refresh)
            quota.kimiQuota = {
                [key(international)]: { status: 'success', rows: [{ id: 'month', used: 7, limit: 10 }] },
            }
            const available = render(international)
            expect(available).toContain(refresh)
            expect(available).not.toContain(messages.credentials.kimi_ai_quota_unavailable)
        } finally {
            auth.serverFeatures = originalFeatures
            quota.kimiQuota = originalKimi
        }
    })

    test.each(['en', 'ru', 'zh-CN', 'zh-TW'] as const)(
        'shows the server-reported SIWC state and expiry in the credential card in %s',
        async language => {
            const expiry = '2026-11-26T15:00:00.123456789Z'
            const auth = useAuthStore.getInitialState()
            const timezone = useTimezoneStore.getState()
            const originalFeatures = auth.serverFeatures
            const originalTimezone = timezone.timezone
            const renderCard = await localizedCard(language)
            try {
                timezone.timezone = 'Asia/Shanghai'
                const messages = translations[language]
                const render = (state?: 'valid' | 'expired' | 'off' | 'invalid') => {
                    const { files } = normalizeAuthFilesResponse({
                        files: [
                            {
                                ...file('codex'),
                                siwc_status: state,
                                siwc_expires_at: expiry,
                            },
                        ],
                    })
                    return renderCard(files[0])
                }
                auth.serverFeatures = { codex_siwc: true }
                for (const state of ['valid', 'expired', 'off', 'invalid'] as const) {
                    const html = render(state)
                    expect(html).toContain('data-field-id="siwc-status"')
                    expect(html).toContain(messages.auth_login.siwc_card_title)
                    expect(html).toContain(`title="${messages.auth_login[`siwc_card_${state}`]}"`)
                    if (state === 'valid' || state === 'expired') {
                        expect(html).toContain('data-field-id="siwc-expiry"')
                        expect(html).toContain(messages.auth_login.siwc_card_expiry)
                        expect(html).toContain('23:00:00')
                    } else {
                        expect(html).not.toContain('data-field-id="siwc-expiry"')
                    }
                }
                expect(render()).not.toContain('data-field-id="siwc-status"')
                auth.serverFeatures = {}
                expect(render('valid')).not.toContain('data-field-id="siwc-status"')
            } finally {
                auth.serverFeatures = originalFeatures
                timezone.timezone = originalTimezone
            }
        }
    )

    test('connects file actions and the original editor mutation callback without losing the auth-index', async () => {
        const refresh = async () => {}
        const mutations: unknown[] = []
        const completeMutation = async (value: unknown) => {
            mutations.push(value)
        }
        const actions = {
            toggleAuthFile: async () => {},
            deleteAuthFile: () => {},
            downloadAuthFile: async () => {},
        }
        const bound = sourceExpression<typeof actions>(
            pagePath,
            (node, tree) => ts.isCallExpression(node) && node.expression.getText(tree) === 'useVendorActions',
            {
                handleRefresh: refresh,
                completeMutation,
                useVendorActions: (vendor: string, onRefresh: unknown, onMutation: unknown) => {
                    expect(vendor).toBe('other')
                    expect(onRefresh).toBe(refresh)
                    expect(onMutation).toBe(completeMutation)
                    return actions
                },
            }
        )
        expect(bound).toBe(actions)
        let save!: (name: string, fields: object, authIndex: string) => Promise<void>
        sourceExpression(
            pagePath,
            (node, tree) =>
                ts.isCallExpression(node) && node.expression.getText(tree) === 'useAuthFilesPrefixProxyEditor',
            {
                disableControls: false,
                completeMutation,
                useAuthFilesPrefixProxyEditor: (options: {
                    disableControls: boolean
                    completeMutation: typeof save
                }) => {
                    expect(options.disableControls).toBe(false)
                    save = options.completeMutation
                    return {}
                },
            }
        )
        await save('same.json', { priority: 3 }, 'stable-auth-index')
        expect(mutations).toEqual([
            {
                kind: 'fields',
                name: 'same.json',
                fields: { priority: 3 },
                authIndex: 'stable-auth-index',
            },
        ])
    })

    test('ordinary credential editor routes restore the listed file identity and retain the list query', () => {
        const target = { name: 'fixture + #凭证.json', authIndex: 'fixture:auth-a' }
        const sameName = { ...target, authIndex: 'fixture:auth-b' }
        const location = { pathname: '/credentials', search: '?keep=list', hash: '', state: null, key: 'fixture-list' }
        const navigations: unknown[][] = []
        const navigate = (...args: unknown[]) => navigations.push(args)
        const open = sourceInitializer<(file: AuthFileItem) => void>(pagePath, 'openAuthFileEditor', {
            disableFileControls: false,
            authGeneration: 1,
            apiClient: { getAuthGeneration: () => 1 },
            createProviderEditModalState,
            location,
            navigate,
        })
        open(target)
        const [route, options] = navigations[0] as [{ search: string; hash: string }, { state: object }]
        const editorSearch = new URLSearchParams(route.search)
        expect(editorSearch.get('keep')).toBe('list')
        expect(editorSearch.get('editFile')).toBe(target.name)
        expect(editorSearch.get('authIndex')).toBe(target.authIndex)
        const readFile = () => {
            const editFileName = sourceInitializer<string>(pagePath, 'editFileName', { editorSearch })
            const editFileKey = sourceInitializer<string>(pagePath, 'editFileKey', {
                editFileName,
                editorSearch,
                authFileSelectionKey,
            })
            return sourceInitializer<AuthFileItem | undefined>(pagePath, 'fileToEdit', {
                editFileKey,
                authFileSelectionKey,
                authFiles: [sameName, target],
            })
        }
        expect(readFile()).toBe(target)
        editorSearch.set('authIndex', 'missing-or-replaced')
        expect(readFile()).toBeUndefined()

        const close = (state: unknown) => {
            const editorPresentation = sourceInitializer(pagePath, 'editorPresentation', {
                editFileKey: authFileSelectionKey(target),
                location: { ...location, state },
                resolveProviderEditModalState,
            })
            sourceInitializer<() => void>(pagePath, 'closeAuthFileEditor', {
                editorPresentation,
                location: { ...route, state },
                navigate,
            })()
        }
        close(options.state)
        expect(navigations[1]).toEqual([-1])
        close({ ...options.state, presentationToken: 'fixture-from-a-previous-document' })
        expect(navigations[2]).toEqual([{ search: 'keep=list', hash: '' }, { replace: true }])
        close(null)
        expect(navigations[3]).toEqual([{ search: 'keep=list', hash: '' }, { replace: true }])
    })

    test('the routed editor leaves on successful save and keeps an unsuccessful draft open', async () => {
        const calls: string[] = []
        for (const success of [false, true]) {
            const save = sourceExpression<() => Promise<void>>(
                pagePath,
                (node, tree) =>
                    ts.isArrowFunction(node) && node.getText(tree).includes('await handlePrefixProxySave()'),
                {
                    handlePrefixProxySave: async () => {
                        calls.push('save')
                        return success
                    },
                    allowNextNavigation: () => calls.push('allow'),
                    onClose: () => calls.push('close'),
                }
            )
            await save()
        }
        expect(calls).toEqual(['save', 'save', 'allow', 'close'])
    })

    test('a single-file download stops saving when the connection changes during its response', async () => {
        let generation = 1
        const saved: string[] = []
        const notices: unknown[] = []
        const download = sourceCallback<(name: string) => Promise<void>>(
            'components/credentials/hooks/useVendorActions.ts',
            'downloadAuthFile',
            {
                apiClient: { getAuthGeneration: () => generation },
                authFilesApi: {
                    download: async () => {
                        generation = 2
                        return new Blob(['synthetic'])
                    },
                },
                downloadAuthFilesBatch: (
                    names: string[],
                    fetch: (name: string) => Promise<Blob>,
                    _save: unknown,
                    isCurrent?: () => boolean
                ) => downloadAuthFilesBatch(names, fetch, name => saved.push(name), isCurrent),
                showNotification: (...args: unknown[]) => notices.push(args),
                t,
            }
        )
        await download('synthetic.json')
        expect(saved).toEqual([])
        expect(notices).toEqual([])
    })

    test('connects the visible sorting selector and preserves manual API-key groups in recovery mode', () => {
        const sorts: string[] = []
        const pages: number[] = []
        const control = sourceExpression<
            ReactElement<{
                onChange: (value: string) => void
                ariaLabel: string
            }>
        >(
            pagePath,
            (node, tree) =>
                ts.isJsxSelfClosingElement(node) &&
                node.tagName.getText(tree) === 'Select' &&
                node.getText(tree).includes('value={quotaSort}'),
            {
                React,
                Select: () => null,
                quotaSort: 'grouped',
                t,
                // noinspection JSUnusedGlobalSymbols
                setQuotaSort: (value: string) => sorts.push(value),
                setQuotaPage: (value: number) => pages.push(value),
            }
        )
        expect(control.props.ariaLabel).toBe('auth_files.sort_label')
        control.props.onChange('soonest')
        control.props.onChange('grouped')
        expect(sorts).toEqual(['soonest', 'grouped'])
        expect(pages).toEqual([1, 1])
        const vendors = [{ id: 'claude' }, { id: 'codex' }]
        const vendorData = new Map([
            ['claude', { apiKeys: ['synthetic'] }],
            ['codex', { apiKeys: [] }],
        ])
        for (const quotaSort of ['grouped', 'soonest']) {
            const visible = sourceExpression(
                pagePath,
                (node, tree) => {
                    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) {
                        return false
                    }
                    const { expression, name } = node.expression
                    return expression.getText(tree) === 'visibleVendors' && name.text === 'filter'
                },
                {
                    visibleVendors: vendors,
                    vendorData,
                    quotaSort,
                }
            )
            expect(visible).toEqual(quotaSort === 'grouped' ? vendors : [vendors[0]])
        }
        expect(
            sourceInitializer<number>(pagePath, 'safeQuotaPage', {
                quotaPage: 9,
                sortedQuotaFiles: [1, 2, 3],
                quotaPageSize: 2,
            })
        ).toBe(2)
        expect(
            sourceInitializer<number>(pagePath, 'safeQuotaPage', {
                quotaPage: 9,
                sortedQuotaFiles: [],
                quotaPageSize: 2,
            })
        ).toBe(1)
    })

    test('soonest recovery keeps the add action and empty result for a selected provider without API keys', () => {
        const visibleVendors = [{ id: 'claude', createRoute: '/credentials/claude/new' }]
        const scope = {
            visibleVendors,
            selectedVendors: ['claude'],
            quotaSort: 'soonest',
            typeFilter: 'api-key',
            vendorData: new Map([['claude', { apiKeys: [], authFiles: [file('claude')] }]]),
        }
        const groupedVendors = sourceInitializer(pagePath, 'groupedVendors', scope)
        const noApiKeys = sourceInitializer(pagePath, 'noApiKeys', { ...scope, groupedVendors })
        expect(noApiKeys).toBe(true)
        expect(sourceInitializer(pagePath, 'listedVendors', { ...scope, groupedVendors, noApiKeys })).toEqual(
            visibleVendors
        )
        const empty = sourceExpression<ReactElement>(
            pagePath,
            (node, tree) =>
                ts.isJsxElement(node) &&
                node.getText(tree).startsWith('<div className={styles.filterHint} role="status">') &&
                node.getText(tree).includes('credentials.no_matching_api_keys'),
            { React, styles: {}, t }
        )
        expect(renderToStaticMarkup(empty)).toContain('credentials.no_matching_api_keys')
    })

    test('migrates soonest preferences once and saves sort, page size, and other filters together', () => {
        const local: Record<string, string> = {
            'authFilesPage.uiState': JSON.stringify({
                sortMode: 'soonest',
                search: 'legacy',
                pageSize: 9,
            }),
        }
        const storage = {
            getItem: (name: string) => local[name] ?? null,
            setItem: (name: string, value: string) => {
                local[name] = value
            },
        }
        const scope = {
            localStorage: storage,
            sessionStorage: { getItem: () => null },
            CREDENTIALS_UI_STATE_KEY: 'current',
        }
        const load = sourceCallback<() => Record<string, unknown>>(pagePath, 'loadCredentialsUIState', scope)
        const initialUIState = load()
        expect(initialUIState).toMatchObject({ quotaSort: 'soonest', searchQuery: 'legacy', pageSize: 9 })
        const save = sourceCallback<() => void>(
            pagePath,
            'useEffect',
            {
                ...scope,
                initialUIState,
                quotaSort: 'grouped',
                quotaPageSize: 48,
                searchQuery: 'current',
                statusFilter: 'disabled',
                typeFilter: 'auth-file',
                selectedVendors: ['claude'],
            },
            'legacyPreferencesMigrated: true'
        )
        save()
        local['authFilesPage.uiState'] = JSON.stringify({ sortMode: 'soonest', pageSize: 3 })
        expect(load()).toMatchObject({
            quotaSort: 'grouped',
            pageSize: 48,
            searchQuery: 'current',
            statusFilter: 'disabled',
            selectedVendors: ['claude'],
        })
    })

    test('subscribes to the minute clock only while recovery ordering is visible and releases it on exit', () => {
        let timers = 0
        let clears = 0
        const clock = createSharedClock({
            now: () => now,
            setTimer: () => {
                ++timers
                return 1
            },
            clearTimer: () => {
                ++clears
            },
        })
        for (const [quotaSort, activeTab] of [
            ['grouped', 'credentials'],
            ['soonest', 'inspection'],
            ['soonest', 'credentials'],
        ]) {
            const subscribe = sourceCallback<(listener: () => void) => () => void>(pagePath, 'subscribeQuotaClock', {
                quotaSort,
                activeTab,
                MINUTE_CLOCK: clock,
            })
            const unsubscribe = subscribe(() => {})
            expect(clock.subscriberCount()).toBe(quotaSort === 'soonest' && activeTab === 'credentials' ? 1 : 0)
            unsubscribe()
            expect(clock.subscriberCount()).toBe(0)
        }
        expect(timers).toBe(1)
        expect(clears).toBe(1)
        expect(
            sourceInitializer<[string, () => number]>(pagePath, 'quotaNowMs', {
                useSyncExternalStore: (subscribe: unknown, snapshot: unknown) => [subscribe, snapshot],
                subscribeQuotaClock: 'visible-only',
                MINUTE_CLOCK: clock,
            })
        ).toEqual(['visible-only', clock.getSnapshot])
    })

    test('provides the grouped and recovery labels in all four locales', async () => {
        for (const locale of ['en', 'ru', 'zh-CN', 'zh-TW'] as const) {
            const messages = translations[locale]
            expect(messages.credentials.sort_grouped).toBeTruthy()
            expect(messages.credentials.quota_soonest_recovery).toBeTruthy()
        }
    })
})

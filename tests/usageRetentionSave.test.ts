import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { ToggleSwitch } from '@/components/ui/ToggleSwitch'
import { parseVisualConfigInteger, VISUAL_INTEGER_FIELDS } from '@/hooks/visualConfigCodec'
import i18n from '@/i18n'
import { apiClient } from '@/services/api/client'
import { usageApi, type UsageRetention } from '@/services/api/usage'
import { AxiosError, type AxiosInstance } from 'axios'
import { expect, mock, test } from 'bun:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { jsxAttribute, sourceCallback, sourceExpression, sourceInitializer } from './sourceCallbacks'

const bytesPerMiB = 1024 ** 2
const file = 'components/usage/UsageRetentionCard.tsx'
type Draft = { daysEnabled: boolean; days: string; maxDbSizeMb: string; warningThresholdPct: string }

test('the retention switch and day input describe only the selected deletion policy', () => {
    const renderDays = (daysEnabled: boolean) =>
        renderToStaticMarkup(
            sourceExpression<React.ReactElement>(
                file,
                (node, tree) =>
                    ts.isJsxElement(node) &&
                    node.openingElement.attributes.getText(tree) === 'className={styles.field}' &&
                    node.getText(tree).includes('retention_days'),
                {
                    React,
                    Button,
                    Input,
                    ToggleSwitch,
                    draft: { daysEnabled, days: '30' },
                    fieldId: 'retention',
                    styles: {},
                    RETENTION_PRESETS: sourceInitializer(file, 'RETENTION_PRESETS', {}),
                    t: (key: string) => key,
                }
            )
        )
    const disabled = renderDays(false)
    expect(disabled).toContain('aria-describedby="retention-days-hint"')
    expect(disabled).toContain('usage_stats.retention_days_disabled')
    expect(disabled).not.toContain('usage_stats.retention_days_hint')
    expect(disabled).not.toContain('type="number"')
    const enabled = renderDays(true)
    expect(enabled).not.toContain('usage_stats.retention_days_disabled')
    expect(enabled).toContain('usage_stats.retention_days_hint')
    expect(enabled).toContain('type="number"')
    expect(enabled).toContain('value="30"')
})

test.each(['saved', 'unavailable'] as const)(
    'keeps zero retention disabled and saves other edits: %s',
    async outcome => {
        const server = { days: 0, max_db_size_mb: 0, warning_threshold_pct: 80 }
        const saved = { ...server, days: -1, max_db_size_mb: 512 }
        let persisted = server
        const instance = (apiClient as unknown as { instance: AxiosInstance }).instance
        const originalAdapter = instance.defaults.adapter
        const requests: string[] = []
        apiClient.setConfig({ apiBase: 'https://fixture.invalid', sessionToken: '' })
        instance.defaults.adapter = async config => {
            const request = `${config.method} ${config.url}`
            requests.push(request)
            const response = { config, headers: {}, status: 200, statusText: 'OK' }
            switch (request) {
                case 'get /usage-retention':
                    return { ...response, data: persisted }
                case 'get /usage/db-size':
                    return { ...response, data: { size_bytes: 0, max_size_bytes: saved.max_db_size_mb * bytesPerMiB } }
                case 'put /usage-retention':
                    expect(JSON.parse(String(config.data))).toEqual(saved)
                    if (outcome === 'unavailable') {
                        throw new AxiosError('usage persister unavailable', 'ERR_BAD_REQUEST', config, undefined, {
                            ...response,
                            status: 400,
                            data: { error: 'usage persister unavailable' },
                            headers: {
                                'X-CPA-Mutation-Result': JSON.stringify({
                                    mutation_id: config.headers.get('X-CPA-Mutation-ID'),
                                    request_id: 'fixture-retention',
                                    outcome: 'rejected',
                                    confirmed_effect: false,
                                    effects: [],
                                    audit_available: true,
                                }),
                            },
                        })
                    }
                    persisted = saved
                    return { ...response, data: { ...persisted, status: 'ok' } }
                default:
                    throw new Error(`Unexpected retention fixture request: ${request}`)
            }
        }
        try {
            const defaults = Object.fromEntries(
                ['DISABLED_RETENTION_DAYS', 'DEFAULT_WARNING_THRESHOLD_PCT'].map(name => [
                    name,
                    sourceInitializer<number>(file, name, {}),
                ])
            )
            const toDraft = sourceCallback<(value: UsageRetention) => Draft>(file, 'toDraft', defaults)
            const toPayload = sourceCallback<(draft: Draft) => Partial<UsageRetention> | null>(file, 'toPayload', {
                ...defaults,
                parseVisualConfigInteger,
                VISUAL_INTEGER_FIELDS,
            })
            const hasChanged = sourceCallback<(draft: Draft, retention: UsageRetention) => boolean>(
                file,
                'hasChanged',
                {
                    ...defaults,
                    toDraft,
                    toPayload,
                }
            )
            let retention = await usageApi.getRetention()
            let draft = toDraft(retention)
            const saveDisabled = () =>
                sourceExpression<boolean>(
                    file,
                    (node, tree) => {
                        const attribute = jsxAttribute(node)
                        return (
                            attribute?.name.getText(tree) === 'disabled' &&
                            attribute.parent.properties.some(
                                prop =>
                                    ts.isJsxAttribute(prop) &&
                                    prop.name.getText(tree) === 'onClick' &&
                                    prop.initializer?.getText(tree) === '{handleSave}'
                            )
                        )
                    },
                    { draft, retention, hasChanged, validPayload: toPayload(draft), trimming: false }
                )
            expect(draft.daysEnabled).toBe(false)
            expect(saveDisabled()).toBe(true)
            expect(requests).toEqual(['get /usage-retention'])

            const edited = { ...draft, maxDbSizeMb: '512' }
            draft = edited
            expect(saveDisabled()).toBe(false)
            const notify = mock()
            await sourceInitializer<() => Promise<void>>(file, 'handleSave', {
                ...defaults,
                draft,
                retention,
                toDraft,
                validPayload: toPayload(draft),
                usageApi,
                t: (key: string) => key,
                setRetention: (value: UsageRetention) => {
                    retention = value
                },
                setDraft: (update: (current: Draft) => Draft) => {
                    draft = update(draft)
                },
                showNotification: notify,
                setSaving: mock(),
                setDbSize: mock(),
                setDbMaxSize: mock(),
                setDbSizeWarning: mock(),
                setDbSizeCapped: mock(),
                setLoadError: mock(),
            })()
            expect(notify).toHaveBeenCalledTimes(1)
            if (outcome === 'unavailable') {
                expect(notify).toHaveBeenCalledWith(
                    expect.stringContaining('usage_stats.retention_save_failed: usage persister unavailable'),
                    'error'
                )
                expect(retention).toEqual(server)
                expect(draft).toBe(edited)
                expect(saveDisabled()).toBe(false)
                expect(requests).toEqual(['get /usage-retention', 'put /usage-retention', 'get /usage-retention'])
            } else {
                expect(notify).toHaveBeenCalledWith('usage_stats.retention_saved', 'success')
                expect(retention).toEqual(saved)
                expect(draft.daysEnabled).toBe(false)
                expect(saveDisabled()).toBe(true)
                expect(requests).toEqual([
                    'get /usage-retention',
                    'put /usage-retention',
                    'get /usage-retention',
                    'get /usage/db-size',
                ])
            }
        } finally {
            instance.defaults.adapter = originalAdapter
            apiClient.setConfig({ apiBase: '', sessionToken: '' })
        }
    }
)

test('saving retention refreshes server size and flags without losing saved settings or newer input', async () => {
    for (const mode of ['refreshed', 'size-failed', 'edit-during-put', 'edit-during-size']) {
        const draft: Draft = {
            daysEnabled: true,
            days: '30',
            maxDbSizeMb: '12288',
            warningThresholdPct: '80',
        }
        const saved = { days: 30, max_db_size_mb: 12288, warning_threshold_pct: 80 }
        const state = {
            retention: { ...saved, max_db_size_mb: 10240 },
            draft,
            size: 10 as number | null,
            max: (10240 * bytesPerMiB) as number | null,
            warning: true,
            capped: true,
            saving: false,
            error: null as string | null,
        }
        const notices: Array<[string, string]> = []
        let sizeReads = 0
        const handleSave = sourceInitializer<() => Promise<void>>(file, 'handleSave', {
            draft,
            retention: state.retention,
            validPayload: saved,
            toDraft: sourceCallback(file, 'toDraft', {}),
            t: i18n.t.bind(i18n),
            usageApi: {
                putRetention: async (payload: UsageRetention) => {
                    expect(payload).toEqual(saved)
                    if (mode === 'edit-during-put') {
                        state.draft = { ...draft, maxDbSizeMb: '16384' }
                    }
                    return saved
                },
                getDBSize: async () => {
                    ++sizeReads
                    if (mode === 'edit-during-size') {
                        state.draft = { ...draft, maxDbSizeMb: '16384' }
                    }
                    if (mode === 'size-failed') {
                        throw new Error('synthetic size read failure')
                    }
                    return {
                        size_bytes: 10_329_494_118,
                        max_size_bytes: saved.max_db_size_mb * bytesPerMiB,
                        warning: true,
                        capped: false,
                    }
                },
            },
            setRetention: (value: typeof saved) => {
                state.retention = value
            },
            setDraft: (value: Draft | ((current: Draft) => Draft)) => {
                state.draft = typeof value === 'function' ? value(state.draft) : value
            },
            setSaving: (value: boolean) => {
                state.saving = value
            },
            setDbSize: (value: number | null) => {
                state.size = value
            },
            setDbMaxSize: (value: number | null) => {
                state.max = value
            },
            setDbSizeWarning: (value: boolean) => {
                state.warning = value
            },
            setDbSizeCapped: (value: boolean) => {
                state.capped = value
            },
            setLoadError: (value: string | null) => {
                state.error = value
            },
            showNotification: (message: string, type: string) => {
                notices.push([message, type])
            },
        })
        await handleSave()
        expect(sizeReads).toBe(1)
        expect(state.retention).toEqual(saved)
        expect(state.saving).toBe(false)
        expect(state.draft.maxDbSizeMb).toBe(mode.startsWith('edit-') ? '16384' : '12288')
        expect(notices).toContainEqual([i18n.t('usage_stats.retention_saved'), 'success'])
        expect(notices.some(([message]) => message.includes(i18n.t('usage_stats.retention_save_failed')))).toBe(false)
        if (mode === 'size-failed') {
            expect(state.error).toBe(
                i18n.t('usage_stats.retention_saved_size_failed', {
                    error: 'synthetic size read failure',
                })
            )
            expect(state.size).toBeNull()
            expect(state.max).toBeNull()
            expect(state.warning).toBe(false)
            expect(state.capped).toBe(false)
        } else {
            expect(state.size).toBe(10_329_494_118)
            expect(state.max).toBe(saved.max_db_size_mb * bytesPerMiB)
            expect(state.warning).toBe(true)
            expect(state.capped).toBe(false)
            expect(state.error).toBeNull()
        }
    }
    for (const language of ['en', 'ru', 'zh-CN', 'zh-TW']) {
        expect(i18n.getResource(language, 'translation', 'usage_stats.retention_saved_size_failed')).toBeTruthy()
    }
})

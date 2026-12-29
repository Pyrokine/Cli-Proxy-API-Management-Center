import i18n from '@/i18n'
import { accountInspectionApi } from '@/services/api/accountInspection'
import { apiKeyAliasApi, apiKeysApi } from '@/services/api/apiKeys'
import { authFilesApi } from '@/services/api/authFiles'
import { apiClient } from '@/services/api/client'
import { configApi } from '@/services/api/config'
import { logsApi } from '@/services/api/logs'
import { modelCatalogApi } from '@/services/api/modelCatalog'
import { modelPricesApi } from '@/services/api/modelPrices'
import { modelsApi } from '@/services/api/models'
import { oauthApi } from '@/services/api/oauth'
import { pluginsApi, pluginStoreApi } from '@/services/api/plugins'
import { providersApi } from '@/services/api/providers'
import { quotaApi } from '@/services/api/quota'
import { rateLimitsApi } from '@/services/api/rateLimits'
import { updateApi } from '@/services/api/update'
import { usageApi } from '@/services/api/usage'
import { vertexApi } from '@/services/api/vertex'
import type { ApiError, ManagementMutationResult } from '@/types/api'
import { AxiosError, type AxiosInstance } from 'axios'
import { afterEach, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import ts from 'typescript'
import { sourceCallback } from './sourceCallbacks'

const instance = (
    apiClient as unknown as {
        instance: AxiosInstance
    }
).instance

const adapter = instance.defaults.adapter

const key = { apiKey: 'synthetic-key' }

const provider = {
    name: 'synthetic-provider',
    baseUrl: 'https://provider.synthetic.invalid',
    apiKeyEntries: [key],
}

const cases: Array<{
    name: string
    readback: string
    send: () => Promise<unknown>
    queued?: boolean
    initialStatus?: string
}> = [
    { name: 'settings', readback: '/config', send: () => configApi.updateDebug(true) },
    { name: 'settings delete', readback: '/config', send: () => configApi.clearProxyUrl() },
    { name: 'Gemini', readback: '/gemini-api-key', send: () => providersApi.createGeminiKey(key) },
    { name: 'Interactions', readback: '/interactions-api-key', send: () => providersApi.createInteractionsKey(key) },
    { name: 'Claude', readback: '/claude-api-key', send: () => providersApi.createClaudeConfig(key) },
    { name: 'Codex', readback: '/codex-api-key', send: () => providersApi.createCodexConfig(key) },
    { name: 'Meta', readback: '/meta-api-key', send: () => providersApi.createMetaConfig(key) },
    { name: 'xAI', readback: '/xai-api-key', send: () => providersApi.createXAIConfig(key) },
    { name: 'Vertex key', readback: '/vertex-api-key', send: () => providersApi.createVertexConfig(key) },
    { name: 'OpenAI', readback: '/openai-compatibility', send: () => providersApi.createOpenAIProvider(provider) },
    { name: 'client keys', readback: '/api-keys', send: () => apiKeysApi.replace(['synthetic-client-key']) },
    { name: 'client aliases', readback: '/api-key-aliases', send: () => apiKeyAliasApi.set('synthetic-key', 'Name') },
    {
        name: 'model catalog',
        readback: '/model-catalog',
        send: () => modelsApi.deleteModelCatalogModel('synthetic-model'),
    },
    { name: 'default models', readback: '/model-catalog', send: () => modelsApi.applyDefaultUpdate([]) },
    { name: 'remote catalog refresh', readback: '/models-catalog-meta', send: () => modelCatalogApi.refresh() },
    { name: 'prices', readback: '/model-prices', send: () => modelPricesApi.put({}) },
    {
        name: 'price recalculation',
        initialStatus: 'started',
        readback: '/usage/recalculate-costs',
        send: () => modelPricesApi.startRecalculation(),
        queued: true,
    },
    { name: 'plugin switch', readback: '/plugins', send: () => pluginsApi.setEnabled('synthetic-plugin', true) },
    {
        name: 'plugin config',
        readback: '/plugins',
        send: () => pluginsApi.patchConfig('synthetic-plugin', { limit: 1 }),
    },
    { name: 'plugin delete', readback: '/plugins', send: () => pluginsApi.deletePlugin('synthetic-plugin') },
    {
        name: 'plugin installation',
        readback: '/plugins',
        send: () => pluginStoreApi.install('synthetic-plugin'),
        queued: true,
    },
    {
        name: 'inspection',
        initialStatus: 'running',
        readback: '/account-inspection/status',
        send: () => accountInspectionApi.run(),
        queued: true,
    },
    { name: 'usage import', readback: '/usage/db-size', send: () => usageApi.importUsage({}) },
    { name: 'retention', readback: '/usage-retention', send: () => usageApi.putRetention({}) },
    { name: 'usage trim', readback: '/usage/db-size', send: () => usageApi.triggerTrim('preview-1') },
    { name: 'logs clear', readback: '/logs', send: () => logsApi.clearLogs() },
    { name: 'unban', readback: '/rate-limit/status', send: () => rateLimitsApi.unban('192.0.2.10') },
    {
        name: 'Vertex import',
        readback: '/auth-files',
        send: () => vertexApi.importCredential(new File(['{}'], 'synthetic.json')),
    },
    {
        name: 'OAuth callback',
        readback: '/auth-files',
        send: () =>
            oauthApi.submitCallback(
                'synthetic',
                'https://callback.synthetic.invalid?code=synthetic',
                'synthetic-nonce'
            ),
    },
    {
        name: 'OAuth cancel',
        readback: '/get-auth-status',
        send: () => oauthApi.cancelSession('synthetic-state', 'synthetic-nonce'),
    },
    { name: 'cookie auth', readback: '/auth-files', send: () => oauthApi.iflowCookieAuth('synthetic-cookie') },
    {
        name: 'quota refresh',
        initialStatus: 'queued',
        readback: '/quota/status',
        send: () => quotaApi.refresh(),
        queued: true,
    },
    {
        name: 'quota pause',
        readback: '/quota/refresh-tasks/synthetic-task',
        send: () => quotaApi.pauseTask('synthetic-task'),
    },
    {
        name: 'backend update',
        initialStatus: 'downloading',
        readback: '/update-status',
        send: () => updateApi.trigger('v0.0.0-synthetic', 'synthetic-attempt'),
        queued: true,
    },
    { name: 'panel update', readback: '/panel-update', send: () => updateApi.panelUpdate('v0.0.0-synthetic') },
    {
        name: 'credential fields',
        readback: '/auth-files',
        send: () => authFilesApi.patchFields('synthetic.json', { note: 'changed' }, 'synthetic-index'),
    },
    { name: 'credential delete', readback: '/auth-files', send: () => authFilesApi.deleteFile('synthetic.json') },
    {
        name: 'credential upload',
        readback: '/auth-files',
        send: () => authFilesApi.upload(new File(['{}'], 'synthetic.json')),
    },
]

const resource = {
    installed: true,
    digest: `sha256:${'a'.repeat(64)}`,
    target_digest: `sha256:${'a'.repeat(64)}`,
    matches_target: true,
    files: [],
    plugins: [],
    prices: {},
    models: [],
    logs: [],
    lines: [],
    'line-count': 0,
    total: 0,
    size_bytes: 0,
    credentials: {},
}

const acknowledged = {
    status: 'ok',
    id: 'synthetic-task',
    uploaded: 1,
    deleted: 1,
    files: ['synthetic.json'],
    failed: [],
}

afterEach(() => {
    instance.defaults.adapter = adapter
    apiClient.setConfig({ apiBase: '', sessionToken: '' })
})

for (const item of cases) {
    for (const outcome of ['succeeded', 'rejected', 'partial', 'uncertain'] as const) {
        test(`${item.name} consumes ${outcome} with its native GET and never replays the write`, async () => {
            const calls: Array<[string, string]> = []
            let mutationId = ''
            const confirmed = outcome === 'succeeded' || outcome === 'partial'
            const body = { ...acknowledged, status: item.initialStatus ?? acknowledged.status }
            const effectKind = item.queued ? 'task.queued' : 'configuration.persisted'
            const receipt = (): ManagementMutationResult => ({
                mutation_id: mutationId,
                request_id: 'synthetic-request',
                outcome,
                confirmed_effect: confirmed,
                effects: confirmed ? [{ kind: effectKind, target: 'configuration' }] : [],
                audit_available: true,
            })
            instance.defaults.adapter = async config => {
                const url = config.url ?? ''
                calls.push([config.method ?? '', url])
                if (config.method === 'get') {
                    return {
                        config,
                        data: url.startsWith('/mutations/') ? receipt() : resource,
                        headers: {},
                        status: 200,
                        statusText: 'OK',
                    }
                }
                mutationId = String(config.headers['X-CPA-Mutation-ID'])
                return {
                    config,
                    data: body,
                    headers: { 'X-CPA-Mutation-Result': JSON.stringify(receipt()) },
                    status: url === '/update' ? 202 : 200,
                    statusText: 'OK',
                }
            }
            if (outcome === 'succeeded' || (item.name === 'panel update' && outcome === 'uncertain')) {
                const value = await item.send()
                if (item.queued) {
                    expect(value).toHaveProperty('status', body.status)
                }
            } else {
                try {
                    await item.send()
                    // noinspection ExceptionCaughtLocallyJS
                    throw new Error('Expected unconfirmed result')
                } catch (error) {
                    const failure = error as ApiError
                    expect(failure.mutation?.result?.outcome).toBe(outcome)
                    expect(failure.mutation?.mutation_id).toBe(mutationId)
                    expect(failure.data).toMatchObject(body)
                }
            }
            expect(calls.filter(([method]) => method !== 'get')).toHaveLength(1)
            expect(calls.filter(([method, url]) => method === 'get' && url === item.readback)).toHaveLength(1)
            expect(mutationId).toMatch(/^[0-9a-f-]{36}$/)
        })
    }
}

for (const recovery of ['unknown', 'unavailable'] as const) {
    test(`a disconnected settings write retains ${recovery}, original error and native resource readback`, async () => {
        const calls: string[] = []
        let id = ''
        instance.defaults.adapter = async config => {
            calls.push(`${config.method} ${config.url}`)
            if (config.method === 'put') {
                id = String(config.headers['X-CPA-Mutation-ID'])
                throw new AxiosError('synthetic disconnect', 'ERR_NETWORK', config)
            }
            if (config.url?.startsWith('/mutations/')) {
                throw new AxiosError('record unavailable', 'ERR_BAD_RESPONSE', config, undefined, {
                    config,
                    data: { status: recovery },
                    headers: {},
                    status: recovery === 'unknown' ? 404 : 503,
                    statusText: 'Unavailable',
                })
            }
            return { config, data: resource, headers: {}, status: 200, statusText: 'OK' }
        }
        try {
            await configApi.updateDebug(true)
            // noinspection ExceptionCaughtLocallyJS
            throw new Error('Expected failure')
        } catch (error) {
            const failure = error as ApiError
            expect(failure.code).toBe('ERR_NETWORK')
            expect(failure.mutation?.recovery).toBe(recovery)
            expect(failure.message).toContain(id)
        }
        expect(calls).toEqual(['put /debug', `get /mutations/${id}`, 'get /config'])
    })
}

test('a legacy response still performs native readback without requiring the new receipt protocol', async () => {
    const calls: string[] = []
    instance.defaults.adapter = async config => {
        calls.push(`${config.method} ${config.url}`)
        return {
            config,
            data: config.method === 'get' ? resource : acknowledged,
            headers: {},
            status: 200,
            statusText: 'OK',
        }
    }
    expect(await configApi.updateDebug(true)).toEqual(acknowledged)
    expect(calls).toEqual(['put /debug', 'get /config'])
})

test.each([
    { label: 'audited', outcome: 'partial', status: 207, accepts: true },
    { label: 'legacy', status: 207, accepts: true },
    { label: 'uncertain', outcome: 'uncertain', status: 207 },
    { label: 'without a 207 status', outcome: 'partial', status: 200 },
    { label: 'with failed readback', outcome: 'partial', status: 207, readbackFails: true },
    { label: 'without explicit deleted names', outcome: 'partial', status: 207, deletedFiles: [] },
    { label: 'with conflicting names', outcome: 'partial', status: 207, deletedFiles: ['retained.json'] },
] as const)('batch credential deletion: $label', async options => {
    const names: [string, string] = ['synthetic.json', 'retained.json']
    const body = {
        status: 'partial',
        deleted: 1,
        files: [...(options.deletedFiles ?? [names[0]])],
        failed: [{ name: names[1], error: 'synthetic file deletion failed' }],
    }
    const outcome = 'outcome' in options ? options.outcome : undefined
    const calls: string[] = []
    let id = ''
    const receipt = () => ({
        mutation_id: id,
        request_id: 'synthetic-delete-request',
        outcome,
        confirmed_effect: outcome === 'partial',
        effects: outcome === 'partial' ? [{ kind: 'credential.deleted', target: 'credential' }] : [],
        audit_available: true,
    })
    instance.defaults.adapter = async config => {
        calls.push(`${config.method} ${config.url}`)
        if (config.method === 'delete') {
            expect(JSON.parse(config.data)).toEqual({ names })
            id = String(config.headers['X-CPA-Mutation-ID'])
            return {
                config,
                data: body,
                headers: outcome ? { 'X-CPA-Mutation-Result': JSON.stringify(receipt()) } : {},
                status: options.status,
                statusText: 'Synthetic deletion',
            }
        }
        if ('readbackFails' in options) {
            throw new Error('synthetic list readback failed')
        }
        return {
            config,
            data: config.url?.startsWith('/mutations/') ? receipt() : { files: [{ name: names[1] }] },
            headers: {},
            status: 200,
            statusText: 'OK',
        }
    }

    const deletion = authFilesApi.deleteFiles(names)
    if ('accepts' in options) {
        expect(await deletion).toEqual(body)
    } else {
        await expect(deletion).rejects.toMatchObject({
            status: options.status,
            data: body,
            mutation: { result: { outcome } },
        })
        if ('readbackFails' in options) {
            await expect(deletion).rejects.toThrow('synthetic list readback failed')
        }
    }
    expect(calls).toEqual([
        'delete /auth-files',
        ...(outcome === 'uncertain' ? [`get /mutations/${id}`] : []),
        'get /auth-files',
    ])
})

test('a legacy status-only single credential deletion confirms the requested name', async () => {
    const calls: string[] = []
    instance.defaults.adapter = async config => {
        calls.push(`${config.method} ${config.url}`)
        return {
            config,
            data: config.method === 'get' ? resource : { status: 'ok' },
            headers: {},
            status: 200,
            statusText: 'OK',
        }
    }
    expect(await authFilesApi.deleteFile('synthetic.json')).toEqual({
        status: 'ok',
        deleted: 1,
        files: ['synthetic.json'],
        failed: [],
    })
    expect(calls).toEqual(['delete /auth-files', 'get /auth-files'])
})

test('an empty-message readback failure remains a visible failed confirmation', async () => {
    instance.defaults.adapter = async config => {
        if (config.method === 'get') {
            throw new Error('')
        }
        const id = String(config.headers['X-CPA-Mutation-ID'])
        return {
            config,
            data: acknowledged,
            headers: {
                'X-CPA-Mutation-Result': JSON.stringify({
                    mutation_id: id,
                    request_id: 'synthetic-request',
                    outcome: 'succeeded',
                    confirmed_effect: true,
                    effects: [
                        {
                            kind: 'configuration.persisted',
                            target: 'configuration',
                        },
                    ],
                    audit_available: true,
                }),
            },
            status: 200,
            statusText: 'OK',
        }
    }
    await expect(configApi.updateDebug(true)).rejects.toHaveProperty('mutation.result.outcome', 'succeeded')
})

test('reading quota returns the query result without checking for a confirmed write', async () => {
    const data = { data: { windows: [] } }
    const calls: string[] = []
    instance.defaults.adapter = async config => {
        calls.push(`${config.method} ${config.url}`)
        return {
            config,
            data,
            status: 200,
            statusText: 'OK',
            headers: {
                'X-CPA-Mutation-Result': JSON.stringify({
                    mutation_id: String(config.headers['X-CPA-Mutation-ID']),
                    request_id: 'synthetic-quota-request',
                    outcome: 'uncertain',
                    confirmed_effect: false,
                    effects: [],
                    audit_available: true,
                }),
            },
        }
    }
    expect(await quotaApi.fetchCredential('synthetic-index')).toEqual(data)
    expect(calls).toEqual(['post /quota/fetch'])
})

test('every ordinary management write registers resource readback or its specialized receipt consumer', () => {
    const directory = new URL('../src/services/api/', import.meta.url)
    const readonlyPosts = new Set(['/api-call', '/config.yaml/validate', '/quota/fetch'])
    const missing: string[] = []
    let registered = 0
    let providerReadbackRegistered = false
    for (const name of readdirSync(directory).filter(file => file.endsWith('.ts'))) {
        const text = readFileSync(new URL(name, directory), 'utf8')
        const tree = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true)
        const visit = (node: ts.Node) => {
            if (name === 'providers.ts' && ts.isCallExpression(node)) {
                const expression = node.expression
                if (ts.isIdentifier(expression) && expression.text === 'saveProviderConfig') {
                    const [method, endpoint, , readback] = node.arguments
                    if (
                        method &&
                        ts.isStringLiteralLike(method) &&
                        ['post', 'patch'].includes(method.text) &&
                        readback &&
                        (ts.isArrowFunction(readback) ||
                            (ts.isPropertyAccessExpression(readback) &&
                                readback.expression.getText(tree) === 'providersApi' &&
                                readback.name.text.startsWith('get')))
                    ) {
                        registered += 1
                    } else {
                        missing.push(`${name}: ${endpoint?.getText(tree) ?? expression.text}`)
                    }
                }
                if (ts.isElementAccessExpression(expression) && expression.getText(tree) === 'apiClient[method]') {
                    const options = node.arguments[2]
                    providerReadbackRegistered =
                        options !== undefined &&
                        ts.isObjectLiteralExpression(options) &&
                        options.properties.some(
                            property =>
                                ts.isPropertyAssignment(property) &&
                                property.name.getText(tree) === 'mutationReadback' &&
                                ts.isArrowFunction(property.initializer)
                        )
                }
            }
            if (
                ts.isCallExpression(node) &&
                ts.isPropertyAccessExpression(node.expression) &&
                node.expression.expression.getText(tree) === 'apiClient' &&
                ['post', 'put', 'patch', 'delete', 'postForm'].includes(node.expression.name.text)
            ) {
                const endpoint = node.arguments[0]
                const path = ts.isStringLiteralLike(endpoint) ? endpoint.text : endpoint.getText(tree)
                const pluginQuotaRead =
                    name === 'quota.ts' &&
                    node.expression.name.text === 'post' &&
                    path === '`/plugins/${encodeURIComponent(options.pluginId)}/quota`'
                if (!readonlyPosts.has(path) && !pluginQuotaRead) {
                    const argument = node.arguments[node.expression.name.text === 'delete' ? 1 : 2]
                    let options: ts.Expression | undefined = argument
                    if (argument && ts.isIdentifier(argument)) {
                        options = undefined
                        for (let scope: ts.Node | undefined = node.parent; scope && !options; scope = scope.parent) {
                            if (ts.isBlock(scope)) {
                                const declaration = scope.statements
                                    .flatMap(statement =>
                                        statement.pos < node.pos && ts.isVariableStatement(statement)
                                            ? statement.declarationList.declarations
                                            : []
                                    )
                                    .find(
                                        candidate =>
                                            ts.isIdentifier(candidate.name) && candidate.name.text === argument.text
                                    )
                                options = declaration?.initializer
                            }
                        }
                    }
                    const specialized =
                        path === '/config.yaml' ||
                        path === '/auth-files/status' ||
                        path === 'OAUTH_MODEL_ALIAS_ENDPOINT'
                    const expected = specialized ? 'onMutationReceipt' : 'mutationReadback'
                    if (
                        options &&
                        ts.isObjectLiteralExpression(options) &&
                        options.properties.some(property => {
                            if (!ts.isPropertyAssignment(property) || property.name.getText(tree) !== expected) {
                                return false
                            }
                            const readback = property.initializer
                            if (ts.isArrowFunction(readback)) {
                                return true
                            }
                            if (expected !== 'mutationReadback' || !ts.isCallExpression(readback)) {
                                return false
                            }
                            const factory = readback.expression.getText(tree)
                            return (
                                (name === 'plugins.ts' && factory === 'readPluginList') ||
                                (name === 'oauth.ts' &&
                                    factory === 'readBackStartedSession' &&
                                    (path === '/oauth/start' || path === '/oauth/siwc/bind'))
                            )
                        })
                    ) {
                        registered += 1
                    } else {
                        missing.push(`${name}: ${path}`)
                    }
                }
            }
            ts.forEachChild(node, visit)
        }
        visit(tree)
    }
    expect(providerReadbackRegistered).toBe(true)
    expect(missing).toEqual([])
    expect(registered).toBe(87)
})

test('a confirmed receipt preserves the native reset identity validation', async () => {
    instance.defaults.adapter = async config => {
        if (config.method === 'get') {
            return { config, data: resource, headers: {}, status: 200, statusText: 'OK' }
        }
        const id = String(config.headers['X-CPA-Mutation-ID'])
        const result = {
            mutation_id: id,
            request_id: 'synthetic-request',
            outcome: 'succeeded',
            confirmed_effect: true,
            effects: [{ kind: 'credential.published', target: 'credential' }],
            audit_available: true,
        }
        return {
            config,
            data: { status: 'ok', auth_index: 'wrong-identity' },
            headers: { 'X-CPA-Mutation-Result': JSON.stringify(result) },
            status: 200,
            statusText: 'OK',
        }
    }
    await expect(quotaApi.reset('synthetic-index')).rejects.toThrow()
})

for (const [field, matches] of [
    ['matches_target', true],
    ['matches_target', false],
    ['matches_target', 'true'],
    ['matches_target', 1],
    ['installed', 'true'],
    ['installed', 1],
] as const) {
    test(`panel no-op ${field}=${matches} preserves uncertain receipt without replaying publication`, async () => {
        const calls: string[] = []
        let id = ''
        const result = () => ({
            mutation_id: id,
            request_id: 'synthetic-panel-request',
            outcome: 'uncertain',
            confirmed_effect: false,
            effects: [],
            audit_available: true,
        })
        instance.defaults.adapter = async config => {
            calls.push(`${config.method} ${config.url}`)
            if (config.method === 'post') {
                id = String(config.headers['X-CPA-Mutation-ID'])
                return {
                    config,
                    data: { status: 'ok', message: 'Management panel updated' },
                    headers: { 'X-CPA-Mutation-Result': JSON.stringify(result()) },
                    status: 200,
                    statusText: 'OK',
                }
            }
            if (config.url?.startsWith('/mutations/')) {
                return { config, data: result(), headers: {}, status: 200, statusText: 'OK' }
            }
            expect(config.url).toBe('/panel-update')
            expect(config.params).toEqual({ version: 'v0.0.0-synthetic' })
            return {
                config,
                data: { ...resource, [field]: matches },
                headers: {},
                status: 200,
                statusText: 'OK',
            }
        }
        if (matches === true) {
            const current = await updateApi.panelUpdate('v0.0.0-synthetic')
            expect(current.alreadyCurrent).toBe(true)
            expect(current.mutation?.result?.outcome).toBe('uncertain')
            expect(current.mutation?.result?.effects).toEqual([])
            expect(current.mutation?.mutation_id).toBe(id)
            expect(current.mutation?.request_id).toBe('synthetic-panel-request')
        } else {
            await expect(updateApi.panelUpdate('v0.0.0-synthetic')).rejects.toHaveProperty(
                'mutation.result.outcome',
                'uncertain'
            )
        }
        expect(calls).toEqual(['post /panel-update', `get /mutations/${id}`, 'get /panel-update'])
    })
}

test('a header-less legacy panel update retains its prior body contract without requiring the new GET', async () => {
    let count = 0
    instance.defaults.adapter = async config => {
        count += 1
        return {
            config,
            data: { status: 'ok', message: 'legacy acknowledgement' },
            headers: {},
            status: 200,
            statusText: 'OK',
        }
    }
    expect(await updateApi.panelUpdate()).toMatchObject({
        status: 'ok',
        message: 'legacy acknowledgement',
        alreadyCurrent: false,
    })
    expect(count).toBe(1)
})

test('panel confirmation shows the verified target, both identities and unavailable audit state', async () => {
    const result = {
        alreadyCurrent: true,
        mutation: {
            mutation_id: 'synthetic-change-id',
            request_id: 'synthetic-request-id',
            recovery: 'unavailable',
        },
    }
    const noop = () => {}
    let message = ''
    const confirm = sourceCallback<() => Promise<void>>('components/system/VersionHistoryModal.tsx', 'onConfirm', {
        confirmDisabled: false,
        isCurrent: () => true,
        target: 'panel',
        tag: 'v0.0.0-synthetic',
        currentVersion: 'v0.0.0-current',
        authGeneration: 1,
        setUpdatingVersion: noop,
        setPollingReady: noop,
        setPollError: noop,
        setUpdateStatus: noop,
        updateApi: { panelUpdate: async () => result },
        t: i18n.t.bind(i18n),
        showNotification: (text: string) => {
            message = text
        },
        addPersistentNotification: noop,
    })
    await confirm()
    for (const value of [
        'v0.0.0-synthetic',
        'synthetic-change-id',
        'synthetic-request-id',
        i18n.t('common.mutation_unavailable'),
    ]) {
        expect(message).toContain(value)
    }
})

for (const state of [
    { ...resource, installed: false },
    { ...resource, target_digest: `sha256:${'b'.repeat(64)}` },
    { ...resource, digest: 'invalid-digest' },
]) {
    test(`panel target confirmation validates installed=${state.installed}, digest=${state.digest}`, async () => {
        let id = ''
        let writes = 0
        const result = () => ({
            mutation_id: id,
            request_id: 'synthetic-panel-request',
            outcome: 'uncertain',
            confirmed_effect: false,
            effects: [],
            audit_available: true,
        })
        instance.defaults.adapter = async config => {
            if (config.method === 'post') {
                writes += 1
                id = String(config.headers['X-CPA-Mutation-ID'])
                return {
                    config,
                    data: { status: 'ok' },
                    headers: { 'X-CPA-Mutation-Result': JSON.stringify(result()) },
                    status: 200,
                    statusText: 'OK',
                }
            }
            return {
                config,
                data: config.url?.startsWith('/mutations/') ? result() : state,
                headers: {},
                status: 200,
                statusText: 'OK',
            }
        }
        await expect(updateApi.panelUpdate('v0.0.0-synthetic')).rejects.toHaveProperty(
            'mutation.result.outcome',
            'uncertain'
        )
        expect(writes).toBe(1)
    })
}

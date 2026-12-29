import {
    inferProviderFromAuthFileName,
    normalizeAuthFileProvider,
    parsePriorityValue,
    readAuthFileDisableCooling,
    readAuthFileRequestRetry,
    readAuthFileUsingApi,
    readAuthFileWebsockets,
    supportsAuthFileUsingApi,
    supportsAuthFileWebsockets,
} from '@/features/authFiles/constants'
import { buildSafeAuthFileDisplayInfo } from '@/features/authFiles/identity'
import { type AuthFileFieldsPatch, authFilesApi } from '@/services/api/authFiles'
import { apiClient } from '@/services/api/client'
import { useAuthStore, useNotificationStore } from '@/stores'
import type { AuthFileItem, CredentialOverrides } from '@/types'
import { normalizeBooleanValue } from '@/utils/boolean'
import { getCredentialRetryValidationKey } from '@/utils/credentialOverrides'
import {
    type CredentialWeightError,
    parseCredentialWeightText,
    readCredentialWeight,
    validateCredentialWeightText,
} from '@/utils/credentialWeight'
import { formatExcludedModelsText, normalizeExcludedModelsValue, parseExcludedModelsText } from '@/utils/excludedModels'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

type AuthFileHeaders = Record<string, string>
type AuthFileHeadersErrorKey =
    | 'auth_files.headers_invalid_json'
    | 'auth_files.headers_invalid_object'
    | 'auth_files.headers_invalid_value'
    | 'auth_files.headers_sensitive_name'
type AuthFileWeightErrorKey = 'auth_files.weight_integer_error' | 'auth_files.weight_max_error'
type AuthFilePolicyErrorKey =
    'auth_files.policy_invalid_json' | 'auth_files.model_aliases_invalid' | 'auth_files.request_rules_invalid'
type AuthFileEditorErrorKey =
    | AuthFileHeadersErrorKey
    | AuthFileWeightErrorKey
    | AuthFilePolicyErrorKey
    | 'auth_files.priority_integer_error'
    | 'auth_files.request_retry_invalid'
type AuthFileContentErrorKey = 'auth_files.prefix_proxy_invalid_json' | 'auth_files.prefix_proxy_html_challenge'

const credentialWeightErrorKey = (error: CredentialWeightError): AuthFileWeightErrorKey =>
    error === 'max' ? 'auth_files.weight_max_error' : 'auth_files.weight_integer_error'

export type PrefixProxyEditorField =
    | 'prefix'
    | 'proxyUrl'
    | 'priority'
    | 'weight'
    | 'note'
    | 'headersText'
    | 'excludedModelsText'
    | 'modelAliasesText'
    | 'requestRulesText'
export type PrefixProxyEditorFieldValue = string
export type PrefixProxyBooleanField = 'usingApi' | 'websockets' | 'httpToWebsockets' | 'useSiwc'

export type PrefixProxyEditorState = {
    fileName: string
    authIndex?: string | number | null
    fileInfoText: string
    loading: boolean
    saving: boolean
    readOnly: boolean
    error: string | null
    json: Record<string, unknown> | null
    prefix: string
    proxyUrl: string
    priority: string
    weight: string
    weightError: string | null
    note: string
    noteTouched: boolean
    headersText: string
    headersTouched: boolean
    headersError: string | null
    supportsModelAliases: boolean
    modelAliasesText: string
    modelAliasesTouched: boolean
    modelAliasesError: string | null
    requestRulesText: string
    requestRulesTouched: boolean
    requestRulesError: string | null
    disableCooling: boolean | undefined
    disableCoolingTouched: boolean
    requestRetry: number | undefined
    requestRetryTouched: boolean
    supportsWebsockets: boolean
    websockets: boolean
    websocketsTouched: boolean
    httpToWebsockets?: boolean
    supportsUsingApi: boolean
    usingApi: boolean
    usingApiTouched: boolean
    siwcPreference?: AuthFileItem['siwcPreference']
    useSiwc?: boolean
    excludedModelsText: string
    excludedModelsTouched: boolean
}

type PrefixProxyEditorOptions = {
    disableControls: boolean
    completeMutation: (name: string, fields: AuthFileFieldsPatch, authIndex?: string | number | null) => Promise<void>
}

const isRecordObject = (value: unknown): value is Record<string, unknown> =>
    Boolean(value) && typeof value === 'object' && !Array.isArray(value)

export const isRuntimeOnlyAuthFile = (file: AuthFileItem): boolean =>
    file.runtimeOnly === true ||
    String(file.runtimeOnly ?? '')
        .trim()
        .toLowerCase() === 'true'

const validateHeadersValue = (value: unknown): AuthFileHeadersErrorKey | null => {
    if (!isRecordObject(value)) {
        return 'auth_files.headers_invalid_object'
    }
    return Object.values(value).every(item => typeof item === 'string') ? null : 'auth_files.headers_invalid_value'
}

const parseHeadersText = (
    text: string
): {
    value: AuthFileHeaders | null
    errorKey: AuthFileHeadersErrorKey | null
} => {
    const trimmed = text.trim()
    if (!trimmed) {
        return { value: null, errorKey: null }
    }

    let parsed: unknown
    try {
        parsed = JSON.parse(text) as unknown
    } catch {
        return { value: null, errorKey: 'auth_files.headers_invalid_json' }
    }

    const errorKey = validateHeadersValue(parsed)
    if (errorKey) {
        return { value: null, errorKey }
    }
    if (Object.keys(parsed as Record<string, unknown>).some(name => SENSITIVE_HEADER_NAME_PATTERN.test(name))) {
        return { value: null, errorKey: 'auth_files.headers_sensitive_name' }
    }

    return { value: parsed as AuthFileHeaders, errorKey: null }
}

type AuthFilePolicyField = 'model_aliases' | 'request_scoped_errors'

const readAuthFilePolicyField = (file: Record<string, unknown>, field: AuthFilePolicyField): unknown => {
    if (Object.prototype.hasOwnProperty.call(file, field)) {
        return file[field]
    }
    const legacyField = field === 'model_aliases' ? 'model-aliases' : 'request-scoped-errors'
    return file[legacyField]
}

const formatAuthFilePolicyRows = (value: unknown): string =>
    value == null || (Array.isArray(value) && value.length === 0) ? '' : JSON.stringify(value, null, 2)

const validModelAliases = (rows: Record<string, unknown>[]): boolean => {
    const seen = new Set<string>()
    return rows.every(row => {
        const name = normalizeTextField(row.name).toLowerCase()
        const alias = normalizeTextField(row.alias).toLowerCase()
        if (!name || !alias) {
            return false
        }
        if (name === alias || seen.has(alias)) {
            return false
        }
        seen.add(alias)
        const flags = [row.fork, row['force-mapping']]
        const displayName = row['display-name']
        return (
            row.forceMapping === undefined &&
            flags.every(flag => flag === undefined || typeof flag === 'boolean') &&
            (displayName === undefined || typeof displayName === 'string')
        )
    })
}

const requestRuleActions = new Set(['stop', 'stop-and-cooldown', 'continue', 'continue-and-cooldown'])

const validRequestRules = (rows: Record<string, unknown>[], original: unknown): boolean => {
    const unchanged = Array.isArray(original) ? [...original] : []
    return rows.every(row => {
        const serialized = JSON.stringify(row)
        const previousIndex = unchanged.findIndex(previous => JSON.stringify(previous) === serialized)
        if (previousIndex >= 0) {
            unchanged.splice(previousIndex, 1)
            return true
        }
        const status = row.status
        const validStatus = typeof status === 'number' && Number.isSafeInteger(status)
        if (!validStatus || status < 100 || status > 599) {
            return false
        }
        if (!requestRuleActions.has(normalizeTextField(row.action).toLowerCase()) || row.matchRegex !== undefined) {
            return false
        }
        const { match = [], 'match-regexr': regex = [] } = row
        if (!Array.isArray(match) || !Array.isArray(regex)) {
            return false
        }
        const conditions = [...match, ...regex]
        if (!conditions.every(item => typeof item === 'string') || !conditions.some(item => item.length > 0)) {
            return false
        }
        if (conditions.every(item => item.length > 0)) {
            return true
        }
        const conditionIndex = unchanged.findIndex(
            previous =>
                isRecordObject(previous) &&
                JSON.stringify(previous.match ?? []) === JSON.stringify(match) &&
                JSON.stringify(previous['match-regexr'] ?? []) === JSON.stringify(regex)
        )
        if (conditionIndex < 0) {
            return false
        }
        unchanged.splice(conditionIndex, 1)
        return true
    })
}

const parseAuthFilePolicyRows = (
    text: string,
    field: AuthFilePolicyField,
    original?: unknown
): {
    value: Array<Record<string, unknown>> | null
    errorKey: AuthFilePolicyErrorKey | null
} => {
    if (!text.trim()) {
        return { value: [], errorKey: null }
    }
    const invalidKey =
        field === 'model_aliases' ? 'auth_files.model_aliases_invalid' : 'auth_files.request_rules_invalid'
    let parsed: unknown
    try {
        parsed = JSON.parse(text) as unknown
    } catch {
        return { value: null, errorKey: 'auth_files.policy_invalid_json' }
    }
    if (!Array.isArray(parsed) || !parsed.every(isRecordObject)) {
        return { value: null, errorKey: invalidKey }
    }
    const valid = field === 'model_aliases' ? validModelAliases(parsed) : validRequestRules(parsed, original)
    return valid ? { value: parsed, errorKey: null } : { value: null, errorKey: invalidKey }
}

const normalizeTextField = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

const normalizeAuthIndex = (value: string | number | null | undefined): string => String(value ?? '').trim()

const isEditorIdentity = (
    editor: PrefixProxyEditorState | null,
    fileName: string,
    authIndex?: string | number | null
): editor is PrefixProxyEditorState =>
    editor?.fileName === fileName && normalizeAuthIndex(editor.authIndex) === normalizeAuthIndex(authIndex)

const getAuthFileContentErrorKey = (text: string): AuthFileContentErrorKey => {
    const head = text.trimStart().slice(0, 4096).toLowerCase()
    const looksLikeHtml = /^<(?:!doctype html|html)|<(?:head|body)/.test(head)
    const looksLikeChallenge = ['cf_chl', 'challenge-platform', 'cloudflare'].some(marker => head.includes(marker))

    return looksLikeHtml || looksLikeChallenge
        ? 'auth_files.prefix_proxy_html_challenge'
        : 'auth_files.prefix_proxy_invalid_json'
}

const hasKeys = (value: Record<string, unknown> | AuthFileFieldsPatch | null | undefined): boolean =>
    Boolean(value && Object.keys(value).length > 0)

const SENSITIVE_HEADER_NAME_PATTERN =
    /authorization|cookie|token|secret|password|api[-_]?key|access[-_]?key|client[-_]?key/i

const normalizeHeaders = (value: unknown): AuthFileHeaders => {
    if (!isRecordObject(value)) {
        return {}
    }

    return Object.entries(value).reduce<AuthFileHeaders>((result, [key, rawValue]) => {
        if (typeof rawValue !== 'string') {
            return result
        }
        const name = key.trim()
        const headerValue = rawValue.trim()
        if (!name || !headerValue) {
            return result
        }
        result[name] = headerValue
        return result
    }, {})
}

const normalizeEditableHeaders = (value: unknown): AuthFileHeaders =>
    Object.fromEntries(
        Object.entries(normalizeHeaders(value)).filter(([name]) => !SENSITIVE_HEADER_NAME_PATTERN.test(name))
    )

const buildHeadersPatch = (
    originalHeaders: AuthFileHeaders,
    nextHeaders: AuthFileHeaders
): AuthFileHeaders | undefined => {
    const patch: AuthFileHeaders = {}

    Object.entries(nextHeaders).forEach(([name, value]) => {
        if (originalHeaders[name] !== value) {
            patch[name] = value
        }
    })

    Object.keys(originalHeaders).forEach(name => {
        if (!Object.prototype.hasOwnProperty.call(nextHeaders, name)) {
            patch[name] = ''
        }
    })

    return Object.keys(patch).length > 0 ? patch : undefined
}

export const readEditedAuthFilePriority = ({
    priority,
    json,
}: Pick<PrefixProxyEditorState, 'priority' | 'json'>): number | undefined => {
    const text = priority.trim()
    const current = parsePriorityValue(json?.priority)
    // 原有优先级未改动时，其他字段仍可单独保存
    return text === String(current) ? current : parsePriorityValue(text || '0')
}

export const buildAuthFileFieldsPatch = (
    editor: PrefixProxyEditorState,
    resolveHeadersError: (key: AuthFileEditorErrorKey) => string
): AuthFileFieldsPatch => {
    if (editor.readOnly) {
        return {}
    }

    const original = editor.json ?? {}
    const patch: AuthFileFieldsPatch = {}

    const originalPrefix = normalizeTextField(original.prefix)
    const nextPrefix = editor.prefix.trim()
    if (nextPrefix !== originalPrefix) {
        patch.prefix = nextPrefix
    }

    const originalProxyUrl = normalizeTextField(original.proxy_url)
    const nextProxyUrl = editor.proxyUrl.trim()
    if (nextProxyUrl !== originalProxyUrl) {
        patch.proxy_url = nextProxyUrl
    }

    const originalPriority = parsePriorityValue(original.priority) ?? 0
    const nextPriority = readEditedAuthFilePriority(editor)
    if (nextPriority === undefined) {
        throw new Error(resolveHeadersError('auth_files.priority_integer_error'))
    }
    if (nextPriority !== originalPriority) {
        patch.priority = nextPriority || 0
    }

    const weightError = validateCredentialWeightText(editor.weight)
    if (weightError) {
        throw new Error(resolveHeadersError(credentialWeightErrorKey(weightError)))
    }
    const originalWeight = readCredentialWeight(original.weight)
    const nextWeight = parseCredentialWeightText(editor.weight)
    if (nextWeight !== originalWeight) {
        patch.weight = nextWeight ?? null
    }

    if (editor.noteTouched) {
        const originalNote = normalizeTextField(original.note)
        const nextNote = editor.note.trim()
        if (nextNote !== originalNote) {
            patch.note = nextNote
        }
    }

    if (editor.headersTouched) {
        const { value: parsedHeaders, errorKey } = parseHeadersText(editor.headersText)
        if (errorKey) {
            throw new Error(resolveHeadersError(errorKey))
        }
        const headersPatch = buildHeadersPatch(
            normalizeEditableHeaders(original.headers),
            normalizeEditableHeaders(parsedHeaders ?? {})
        )
        if (headersPatch) {
            patch.headers = headersPatch
        }
    }

    if (editor.disableCoolingTouched) {
        const originalDisableCooling = readAuthFileDisableCooling(original as AuthFileItem)
        if (editor.disableCooling !== originalDisableCooling) {
            patch.disable_cooling = editor.disableCooling ?? null
        }
    }

    if (editor.requestRetryTouched) {
        const errorKey = getCredentialRetryValidationKey(editor.requestRetry)
        if (errorKey) {
            throw new Error(resolveHeadersError(errorKey))
        }
        const originalRequestRetry = readAuthFileRequestRetry(original)
        const nextRequestRetry =
            editor.requestRetry !== undefined && editor.requestRetry >= 0 ? editor.requestRetry : undefined
        if (nextRequestRetry !== originalRequestRetry) {
            patch.request_retry = nextRequestRetry ?? null
        }
    }

    if (editor.httpToWebsockets !== undefined && editor.httpToWebsockets !== (original.http_to_websockets ?? false)) {
        patch.http_to_websockets = editor.httpToWebsockets
    }
    if (editor.supportsWebsockets && editor.websocketsTouched) {
        const originalWebsockets = readAuthFileWebsockets(original) ?? false
        if (editor.websockets !== originalWebsockets) {
            patch.websockets = editor.websockets
        }
    }

    const { siwcPreference, useSiwc } = editor
    if (editor.authIndex != null && siwcPreference && typeof useSiwc === 'boolean') {
        if (useSiwc !== siwcPreference.enabled && (!useSiwc || siwcPreference.canEnable)) {
            patch.use_siwc = useSiwc
            patch.siwc_revision = siwcPreference.revision
        }
    }

    if (editor.supportsUsingApi && editor.usingApiTouched) {
        const originalUsingApi = readAuthFileUsingApi(original as AuthFileItem)
        if (editor.usingApi !== originalUsingApi) {
            patch.using_api = editor.usingApi
        }
    }

    if (editor.excludedModelsTouched) {
        const originalRules = normalizeExcludedModelsValue(
            original.excluded_models ?? original['excluded-models'] ?? original.excludedModels
        )
        const nextRules = parseExcludedModelsText(editor.excludedModelsText)
        if (JSON.stringify(nextRules) !== JSON.stringify(originalRules)) {
            patch.excluded_models = nextRules
        }
    }

    for (const [field, touched, text] of [
        ['model_aliases', editor.supportsModelAliases && editor.modelAliasesTouched, editor.modelAliasesText],
        ['request_scoped_errors', editor.requestRulesTouched, editor.requestRulesText],
    ] as const) {
        if (!touched) {
            continue
        }
        const originalRows = readAuthFilePolicyField(original, field)
        const { value, errorKey } = parseAuthFilePolicyRows(text, field, originalRows)
        if (errorKey || !value) {
            throw new Error(resolveHeadersError(errorKey ?? 'auth_files.policy_invalid_json'))
        }
        if (JSON.stringify(value) !== JSON.stringify(originalRows === undefined ? [] : originalRows)) {
            patch[field] = value
        }
    }

    return patch
}

export const hasPrefixProxyValidationError = (editor: PrefixProxyEditorState | null): boolean => {
    if (!editor) {
        return false
    }
    const invalidNumber = readEditedAuthFilePriority(editor) === undefined || editor.weightError
    const invalidPolicy =
        (editor.modelAliasesTouched && editor.modelAliasesError) ||
        (editor.requestRulesTouched && editor.requestRulesError)
    const invalidHeaders = editor.headersTouched && editor.headersError
    const invalidRetry = editor.requestRetryTouched && getCredentialRetryValidationKey(editor.requestRetry)
    return [invalidNumber, invalidPolicy, invalidHeaders, invalidRetry].some(Boolean)
}

export function useAuthFilesPrefixProxyEditor(options: PrefixProxyEditorOptions) {
    const { disableControls, completeMutation } = options
    const { t } = useTranslation()
    const showNotification = useNotificationStore(state => state.showNotification)
    const [prefixProxyEditor, setPrefixProxyEditor] = useState<PrefixProxyEditorState | null>(null)
    const authGeneration = useAuthStore(() => apiClient.getAuthGeneration())
    const editorRequestRef = useRef<{ authGeneration: number } | null>({ authGeneration })
    const editorRequest = editorRequestRef.current
    const isCurrentEditor = (request = editorRequest) =>
        request !== null &&
        request === editorRequestRef.current &&
        request.authGeneration === apiClient.getAuthGeneration()

    useEffect(
        () => () => {
            editorRequestRef.current = null
        },
        []
    )

    const hasBlockingValidationError = hasPrefixProxyValidationError(prefixProxyEditor)
    const prefixProxyPatch =
        prefixProxyEditor?.json && !hasBlockingValidationError ? buildAuthFileFieldsPatch(prefixProxyEditor, t) : null
    const changesPending = hasBlockingValidationError || hasKeys(prefixProxyPatch)
    const editable = prefixProxyEditor && !prefixProxyEditor.readOnly
    const prefixProxyDirty = Boolean(editable && isCurrentEditor() && changesPending)

    const canEdit = (editor: PrefixProxyEditorState | null): editor is PrefixProxyEditorState => {
        if (disableControls || !isCurrentEditor() || !editor) {
            return false
        }
        return !(editor.readOnly || editor.loading || editor.saving)
    }

    const closePrefixProxyEditor = () => {
        if (!isCurrentEditor()) {
            return
        }
        editorRequestRef.current = null
        setPrefixProxyEditor(null)
    }

    const openPrefixProxyEditor = async (file: AuthFileItem) => {
        const name = file.name
        const authIndex = file.authIndex
        if (disableControls || authGeneration !== apiClient.getAuthGeneration()) {
            return
        }
        if (isCurrentEditor() && isEditorIdentity(prefixProxyEditor, name, authIndex)) {
            closePrefixProxyEditor()
            return
        }
        const request = { authGeneration }
        editorRequestRef.current = request

        const provider = file.provider || file.type || inferProviderFromAuthFileName(file.name)
        const initial: PrefixProxyEditorState = {
            fileName: name,
            authIndex,
            fileInfoText: JSON.stringify(buildSafeAuthFileDisplayInfo(file), null, 2),
            loading: true,
            saving: false,
            readOnly: false,
            error: null,
            json: null,
            prefix: '',
            proxyUrl: '',
            priority: '',
            weight: '',
            weightError: null,
            note: '',
            noteTouched: false,
            headersText: '',
            headersTouched: false,
            headersError: null,
            supportsModelAliases: false,
            modelAliasesText: '',
            modelAliasesTouched: false,
            modelAliasesError: null,
            requestRulesText: '',
            requestRulesTouched: false,
            requestRulesError: null,
            disableCooling: readAuthFileDisableCooling(file),
            disableCoolingTouched: false,
            requestRetry: readAuthFileRequestRetry(file),
            requestRetryTouched: false,
            supportsWebsockets: supportsAuthFileWebsockets(provider),
            websockets: readAuthFileWebsockets(file) ?? false,
            websocketsTouched: false,
            supportsUsingApi: supportsAuthFileUsingApi(provider),
            usingApi: readAuthFileUsingApi(file),
            usingApiTouched: false,
            excludedModelsText: formatExcludedModelsText(file.excludedModels ?? []),
            excludedModelsTouched: false,
        }
        if (isRuntimeOnlyAuthFile(file)) {
            const headers = normalizeEditableHeaders(file.headers)
            const json: Record<string, unknown> = {
                prefix: file.prefix,
                proxy_url: file.proxy_url ?? file.proxyUrl,
                priority: file.priority,
                weight: file.weight,
                note: file.note,
                headers,
                disable_cooling: readAuthFileDisableCooling(file),
                request_retry: readAuthFileRequestRetry(file),
                websockets: readAuthFileWebsockets(file),
                http_to_websockets: file.http_to_websockets,
                using_api: file.usingApi,
                excluded_models: file.excludedModels,
                model_aliases: readAuthFilePolicyField(file, 'model_aliases'),
                request_scoped_errors: readAuthFilePolicyField(file, 'request_scoped_errors'),
            }
            setPrefixProxyEditor({
                ...initial,
                loading: false,
                readOnly: true,
                json,
                prefix: normalizeTextField(json.prefix),
                proxyUrl: normalizeTextField(json.proxy_url),
                priority: String(file.priority ?? ''),
                weight: String(file.weight ?? ''),
                note: file.note ?? '',
                headersText: Object.keys(headers).length > 0 ? JSON.stringify(headers, null, 2) : '',
                httpToWebsockets: normalizeAuthFileProvider(provider) === 'codex' ? file.http_to_websockets : undefined,
            })
            return
        }

        setPrefixProxyEditor(initial)

        try {
            const rawText = await authFilesApi.downloadText(name)
            if (!isCurrentEditor(request)) {
                return
            }
            let downloaded: unknown
            try {
                downloaded = JSON.parse(rawText.trim()) as unknown
            } catch {
                downloaded = null
            }
            if (!isRecordObject(downloaded)) {
                setPrefixProxyEditor(prev =>
                    isCurrentEditor(request) && isEditorIdentity(prev, name, authIndex)
                        ? {
                              ...prev,
                              loading: false,
                              error: t(getAuthFileContentErrorKey(rawText)),
                          }
                        : prev
                )
                return
            }

            const json: Record<string, unknown> = {
                prefix: downloaded.prefix,
                proxy_url: downloaded.proxy_url,
                priority: downloaded.priority,
                weight: downloaded.weight,
                note: downloaded.note,
                headers: normalizeEditableHeaders(downloaded.headers),
                disable_cooling: readAuthFileDisableCooling(downloaded),
                request_retry: readAuthFileRequestRetry(downloaded),
                websockets: readAuthFileWebsockets(downloaded),
                http_to_websockets: normalizeBooleanValue(
                    downloaded.http_to_websockets ?? downloaded['http-to-websockets']
                ),
                using_api: downloaded.using_api,
                excluded_models: downloaded.excluded_models ?? downloaded['excluded-models'],
                model_aliases: readAuthFilePolicyField(downloaded, 'model_aliases'),
                request_scoped_errors: readAuthFilePolicyField(downloaded, 'request_scoped_errors'),
            }
            const priority = parsePriorityValue(json.priority)
            const weight = readCredentialWeight(json.weight)
            const authKind = String(downloaded.auth_kind ?? '')
                .trim()
                .toLowerCase()
            const hasApiKey = ['api_key', 'api-key'].some(key => Object.prototype.hasOwnProperty.call(downloaded, key))
            const keyAuth = ['apikey', 'api_key', 'api-key'].includes(authKind) || hasApiKey
            const oauth = ['oauth', 'oauth2'].includes(authKind) || !keyAuth
            const headersText = JSON.stringify(json.headers, null, 2)
            const { errorKey } = parseHeadersText(headersText)
            setPrefixProxyEditor(prev => {
                if (!isCurrentEditor(request) || !isEditorIdentity(prev, name, authIndex)) {
                    return prev
                }
                return {
                    ...initial,
                    loading: false,
                    json,
                    prefix: typeof json.prefix === 'string' ? json.prefix : '',
                    proxyUrl: typeof json.proxy_url === 'string' ? json.proxy_url : '',
                    priority: String(priority ?? ''),
                    weight: String(weight ?? ''),
                    note: typeof json.note === 'string' ? json.note : '',
                    headersText,
                    headersError: errorKey ? t(errorKey) : null,
                    supportsModelAliases: oauth,
                    modelAliasesText: formatAuthFilePolicyRows(json.model_aliases),
                    requestRulesText: formatAuthFilePolicyRows(json.request_scoped_errors),
                    disableCooling: readAuthFileDisableCooling(json as AuthFileItem),
                    requestRetry: readAuthFileRequestRetry(json),
                    websockets: readAuthFileWebsockets(json) ?? false,
                    httpToWebsockets:
                        oauth && normalizeAuthFileProvider(provider) === 'codex'
                            ? json.http_to_websockets === true
                            : undefined,
                    usingApi: readAuthFileUsingApi(json as AuthFileItem),
                    siwcPreference: authIndex == null ? undefined : file.siwcPreference,
                    excludedModelsText: formatExcludedModelsText(
                        normalizeExcludedModelsValue(json.excluded_models ?? json['excluded-models'])
                    ),
                }
            })
        } catch (err: unknown) {
            if (!isCurrentEditor(request)) {
                return
            }
            const errorMessage = err instanceof Error ? err.message : t('notification.download_failed')
            setPrefixProxyEditor(prev =>
                isCurrentEditor(request) && isEditorIdentity(prev, name, authIndex)
                    ? { ...prev, loading: false, error: errorMessage }
                    : prev
            )
            showNotification(`${t('notification.download_failed')}: ${errorMessage}`, 'error')
        }
    }

    const handlePrefixProxyChange = (field: PrefixProxyEditorField, value: PrefixProxyEditorFieldValue) => {
        setPrefixProxyEditor(prev => {
            if (!canEdit(prev)) {
                return prev
            }
            if (field === 'prefix' || field === 'proxyUrl' || field === 'priority') {
                return { ...prev, [field]: value }
            }
            if (field === 'weight') {
                const weightError = validateCredentialWeightText(value)
                return {
                    ...prev,
                    weight: value,
                    weightError: weightError ? t(credentialWeightErrorKey(weightError)) : null,
                }
            }
            if (field === 'note') {
                return { ...prev, note: value, noteTouched: true }
            }
            if (field === 'excludedModelsText') {
                return { ...prev, excludedModelsText: value, excludedModelsTouched: true }
            }
            if (field === 'modelAliasesText' || field === 'requestRulesText') {
                const modelAliases = field === 'modelAliasesText'
                const policyField = modelAliases ? 'model_aliases' : 'request_scoped_errors'
                const { errorKey } = parseAuthFilePolicyRows(
                    value,
                    policyField,
                    readAuthFilePolicyField(prev.json ?? {}, policyField)
                )
                const error = errorKey ? t(errorKey) : null
                return modelAliases
                    ? {
                          ...prev,
                          modelAliasesText: value,
                          modelAliasesTouched: true,
                          modelAliasesError: error,
                      }
                    : {
                          ...prev,
                          requestRulesText: value,
                          requestRulesTouched: true,
                          requestRulesError: error,
                      }
            }
            const { errorKey } = parseHeadersText(value)
            return {
                ...prev,
                headersText: value,
                headersTouched: true,
                headersError: errorKey ? t(errorKey) : null,
            }
        })
    }

    const handlePrefixProxyBooleanChange = (field: PrefixProxyBooleanField, value: boolean) => {
        setPrefixProxyEditor(prev => {
            if (!canEdit(prev)) {
                return prev
            }
            if (field === 'useSiwc') {
                const preference = prev.siwcPreference
                if (!preference) {
                    return prev
                }
                const allowed = !value || preference.canEnable || preference.enabled
                return allowed ? { ...prev, useSiwc: value } : prev
            }
            if (field === 'httpToWebsockets') {
                return prev.httpToWebsockets === undefined ? prev : { ...prev, httpToWebsockets: value }
            }
            return field === 'websockets'
                ? { ...prev, websockets: value, websocketsTouched: true }
                : { ...prev, usingApi: value, usingApiTouched: true }
        })
    }

    const handlePrefixProxyOverridesChange = (overrides: CredentialOverrides) => {
        setPrefixProxyEditor(prev => {
            if (!canEdit(prev)) {
                return prev
            }
            return {
                ...prev,
                ...(Object.prototype.hasOwnProperty.call(overrides, 'disableCooling')
                    ? { disableCooling: overrides.disableCooling, disableCoolingTouched: true }
                    : {}),
                ...(Object.prototype.hasOwnProperty.call(overrides, 'requestRetry')
                    ? { requestRetry: overrides.requestRetry, requestRetryTouched: true }
                    : {}),
            }
        })
    }

    const handlePrefixProxySave = async (): Promise<true | undefined> => {
        if (!canEdit(prefixProxyEditor) || !prefixProxyPatch || !hasKeys(prefixProxyPatch)) {
            return undefined
        }
        const { fileName: name, authIndex } = prefixProxyEditor

        const request = { authGeneration }
        editorRequestRef.current = request
        setPrefixProxyEditor(prev =>
            isCurrentEditor(request) && isEditorIdentity(prev, name, authIndex) ? { ...prev, saving: true } : prev
        )
        try {
            await authFilesApi.patchFields(name, prefixProxyPatch, authIndex)
            if (!isCurrentEditor(request)) {
                return undefined
            }
            await completeMutation(name, prefixProxyPatch, authIndex)
            if (!isCurrentEditor(request)) {
                return undefined
            }
            showNotification(t('auth_files.prefix_proxy_saved_success', { name }), 'success')
            editorRequestRef.current = null
            setPrefixProxyEditor(null)
            return true
        } catch (err: unknown) {
            if (!isCurrentEditor(request)) {
                return undefined
            }
            const status = err && typeof err === 'object' && 'status' in err ? err.status : undefined
            let errorMessage: string
            if (prefixProxyPatch.use_siwc !== undefined && status === 412) {
                errorMessage = t('auth_login.siwc_credential_changed')
            } else if (prefixProxyPatch.use_siwc !== undefined && status === 409) {
                errorMessage = t('auth_login.siwc_preference_unavailable')
            } else {
                errorMessage = err instanceof Error ? err.message : ''
            }
            showNotification(`${t('notification.update_failed')}: ${errorMessage}`, 'error')
            setPrefixProxyEditor(prev =>
                isCurrentEditor(request) && isEditorIdentity(prev, name, authIndex) ? { ...prev, saving: false } : prev
            )
            return undefined
        }
    }

    return {
        prefixProxyEditor: isCurrentEditor() ? prefixProxyEditor : null,
        prefixProxyDirty,
        openPrefixProxyEditor,
        closePrefixProxyEditor,
        handlePrefixProxyChange,
        handlePrefixProxyBooleanChange,
        handlePrefixProxyOverridesChange,
        handlePrefixProxySave,
    }
}

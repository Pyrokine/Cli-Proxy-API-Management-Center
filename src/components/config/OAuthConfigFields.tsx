import { type ErrorConditionSource, RequestScopedErrorsField } from '@/components/providers/CredentialOverrideFields'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Select } from '@/components/ui/Select'
import { patchKnownYamlFields } from '@/hooks/visualConfigCodec'
import { useAuthStore, useNotificationStore } from '@/stores'
import type { RequestScopedErrorRule } from '@/types'
import { getOAuthErrorRuleIssues, keepOAuthErrorRuleScalars, readOAuthErrorRuleGroups } from '@/utils/oauthErrorRules'
import { formatOAuthModelAliasIssue, getOAuthModelAliasIssues } from '@/utils/oauthModelAlias'
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Alias, isAlias, isMap, isNode, isScalar, isSeq, type Node, parseDocument, visit } from 'yaml'

interface OAuthConfigFieldsProps {
    kind: 'settings' | 'errors' | 'aliases'
    value: string
    baselineValue?: string
    disabled: boolean
    error?: string
    isDraftCurrent?: () => boolean
    onChange: (value: string) => void
}

export function OAuthConfigFields({
    kind,
    value,
    baselineValue,
    disabled,
    error,
    isDraftCurrent,
    onChange,
}: OAuthConfigFieldsProps) {
    const { t } = useTranslation()
    const showConfirmation = useNotificationStore(state => state.showConfirmation)
    const showNotification = useNotificationStore(state => state.showNotification)
    const vertexOpenAPIAvailable = useAuthStore(state => state.serverFeatures.vertex_oauth_openapi === true)
    const [channel, setChannel] = useState('')
    const [renameDraft, setRenameDraft] = useState<{
        alias: string
        value: string
        error: string
        source: string
        isCurrent?: () => boolean
    } | null>(null)
    const inputId = useId()
    const returnFocusId = useRef('')
    const current = useRef({ value, disabled, kind, onChange })
    useEffect(() => {
        current.current = { value, disabled, kind, onChange }
        return () => {
            current.current.disabled = true
        }
    }, [value, disabled, kind, onChange])
    const parsed = useMemo(() => {
        try {
            if (kind === 'errors') {
                const document = parseDocument(value, { intAsBigInt: true })
                const groups = readOAuthErrorRuleGroups(document)
                return groups ? { document, groups, data: {} as Record<string, Record<string, unknown>[]> } : {}
            }
            const document = parseDocument(value.trim() || '{}', { intAsBigInt: true, merge: true })
            if (document.errors.length) {
                return { error: document.errors[0].message }
            }
            if (
                isMap(document.contents) &&
                document.contents.items.some(
                    ({ key }) => isScalar(key) && typeof key.value === 'symbol' && key.value.description === '<<'
                )
            ) {
                return { error: t('config_management.visual.validation.oauth_error_rules_source_only') }
            }
            const data: unknown = document.toJS() ?? {}
            const aliasIssues = kind === 'aliases' ? getOAuthModelAliasIssues(data) : []
            if (
                typeof data !== 'object' ||
                Array.isArray(data) ||
                Object.values(data as object).some(
                    rules =>
                        !Array.isArray(rules) ||
                        rules.some(rule => !rule || typeof rule !== 'object' || Array.isArray(rule))
                )
            ) {
                return { aliasIssues, error: t('config_management.visual.validation.oauth_rules_shape') }
            }
            return { document, aliasIssues, data: data as Record<string, Record<string, unknown>[]> }
        } catch (cause: unknown) {
            return { error: cause instanceof Error ? cause.message : String(cause) }
        }
    }, [kind, t, value])
    const issues = useMemo(
        () => (kind === 'errors' ? getOAuthErrorRuleIssues(value, baselineValue) : []),
        [baselineValue, kind, value]
    )
    const data = parsed.data
    const aliasIssues = parsed.aliasIssues ?? []
    const channels = parsed.groups ? [...parsed.groups.keys()] : Object.keys(data ?? {})
    const normalizedChannel = channel.trim().toLowerCase()
    const duplicateChannel = channels.some(current => current.trim().toLowerCase() === normalizedChannel)
    const aliases = useMemo(() => {
        const names = new Map<string, string>()
        if (kind === 'aliases') {
            for (const rows of Object.values(data ?? {})) {
                for (const row of rows) {
                    const alias = typeof row.alias === 'string' ? row.alias.trim() : ''
                    const normalized = alias.toLowerCase()
                    if (normalized && !names.has(normalized)) {
                        names.set(normalized, alias)
                    }
                }
            }
        }
        return [...names.values()]
    }, [data, kind])
    const cloneForEdit = () => {
        if (!parsed.document) {
            return null
        }
        const document = parsed.document.clone()
        if (kind === 'errors') {
            keepOAuthErrorRuleScalars(document, document.contents)
        }
        return document
    }
    const editValue = (document: ReturnType<typeof parseDocument>, path: Array<string | number>, next: unknown) => {
        const write = (editPath: unknown[]) => {
            if (next === undefined) {
                document.deleteIn(editPath)
                return
            }
            const key = editPath[editPath.length - 1]
            const row = typeof next === 'boolean' ? document.getIn(editPath.slice(0, -1), true) : undefined
            if (typeof key === 'string' && isMap(row)) {
                patchKnownYamlFields(document, row, { [key]: row.get(key) }, { [key]: next })
            } else {
                document.setIn(editPath, next)
                if (typeof next === 'boolean') {
                    const scalar = document.getIn(editPath, true)
                    if (isScalar(scalar)) {
                        delete scalar.source
                    }
                }
            }
        }
        if (kind === 'errors') {
            write(path)
            return
        }

        const anchors = new Map<string, Exclude<Node, Alias>>()
        const renamed = new Map<string, string>()
        const latest = new Map<string, string>()
        const referenced = new Set<string>()
        // Give same-named anchors local identifiers while their definitions can move.
        visit(document, {
            Node: (_, node) => {
                if (isAlias(node)) {
                    node.source = latest.get(node.source) ?? node.source
                    referenced.add(node.source)
                } else if (node.anchor) {
                    const label = node.anchor
                    let name = label
                    if (anchors.has(label)) {
                        node.anchor = undefined
                        name = document.createAlias(node, label).source
                        renamed.set(name, label)
                    }
                    latest.set(label, name)
                    anchors.set(name, node)
                }
            },
        })
        const copyComments = (node: Exclude<Node, Alias>, alias: Alias) => {
            node.comment = [node.comment, alias.comment].filter(Boolean).join('\n') || undefined
            node.commentBefore = [alias.commentBefore, node.commentBefore].filter(Boolean).join('\n') || undefined
            node.spaceBefore ||= alias.spaceBefore
            return node
        }
        const editPath: unknown[] = []
        for (const key of path) {
            const parent = document.getIn(editPath, true)
            const aliasKey = isMap(parent)
                ? parent.items.find(({ key: node }) => {
                      if (!isAlias(node)) {
                          return false
                      }
                      const target = anchors.get(node.source)
                      return isScalar(target) && target.value === key
                  })?.key
                : undefined
            editPath.push(aliasKey ?? key)
            if (next === undefined && editPath.length === path.length) {
                break
            }
            const node = document.getIn(editPath, true)
            let target: Exclude<Node, Alias> | undefined
            if (isAlias(node)) {
                target = anchors.get(node.source)
            } else if (isNode(node) && node.anchor && referenced.has(node.anchor)) {
                target = node
            }
            if (target) {
                const copy = target.clone() as typeof target
                copy.anchor = undefined
                visit(copy, { Value: (_, child) => (child.anchor ? new Alias(child.anchor) : undefined) })
                document.setIn(editPath, isAlias(node) ? copyComments(copy, node) : copy)
            }
        }
        write(editPath)

        // Move a displaced definition to its first surviving reference.
        const defined = new Set<string>()
        const shadowed = new Set<string>()
        latest.clear()
        visit(document, {
            Value: (_, node) => {
                if (node.anchor) {
                    if (defined.has(node.anchor)) {
                        return new Alias(node.anchor)
                    }
                    defined.add(node.anchor)
                    latest.set(renamed.get(node.anchor) ?? node.anchor, node.anchor)
                }
            },
            Alias: (_, alias) => {
                if (!defined.has(alias.source)) {
                    return copyComments(anchors.get(alias.source)!, alias)
                }
                const label = renamed.get(alias.source) ?? alias.source
                if (latest.get(label) !== alias.source) {
                    shadowed.add(label)
                }
            },
        })
        if (renamed.size) {
            visit(document, {
                Node: (_, node) => {
                    const label = renamed.get(isAlias(node) ? node.source : (node.anchor ?? ''))
                    if (label && !shadowed.has(label)) {
                        if (isAlias(node)) {
                            node.source = label
                        } else {
                            node.anchor = label
                        }
                    }
                },
            })
        }
    }
    const assertDraftCurrent = () => {
        const draftExpired = isDraftCurrent?.() === false
        const editor = current.current
        const draftMatches = editor.kind === kind && editor.value === value
        if (draftExpired || editor.disabled || !draftMatches) {
            throw new Error(t('config_management.confirmation_changed'))
        }
    }
    const applyAliasChange = (alias: string, next?: string) => {
        assertDraftCurrent()
        const document = cloneForEdit()
        if (!document) {
            return
        }
        const key = alias.trim().toLowerCase()
        for (const [provider, rows] of Object.entries(data ?? {})) {
            let removed = 0
            for (let index = rows.length - 1; index >= 0; --index) {
                const name = rows[index].alias
                if (typeof name !== 'string' || name.trim().toLowerCase() !== key) {
                    continue
                }
                if (next === undefined) {
                    editValue(document, [provider, index], undefined)
                    ++removed
                } else {
                    editValue(document, [provider, index, 'alias'], next)
                }
            }
            if (removed > 0 && removed === rows.length) {
                editValue(document, [provider], undefined)
            }
        }
        const issue = getOAuthModelAliasIssues(document.toJS())[0]
        if (issue) {
            throw new Error(formatOAuthModelAliasIssue(t, issue))
        }
        keepOAuthErrorRuleScalars(document, document.contents)
        current.current.onChange(document.toString())
    }
    const renameAlias = () => {
        if (!renameDraft || disabled) {
            return
        }
        const next = renameDraft.value.trim()
        let message = ''
        if (renameDraft.source !== value || renameDraft.isCurrent?.() === false) {
            message = t('config_management.confirmation_changed')
        } else if (!next) {
            message = t('oauth_model_alias.diagram_please_enter_alias')
        } else if (next === renameDraft.alias) {
            setRenameDraft(null)
            return
        } else if (
            aliases.some(
                alias =>
                    alias.toLowerCase() !== renameDraft.alias.toLowerCase() &&
                    alias.toLowerCase() === next.toLowerCase()
            )
        ) {
            message = t('oauth_model_alias.diagram_alias_exists')
        }
        if (message) {
            setRenameDraft({ ...renameDraft, error: message })
            return
        }
        try {
            applyAliasChange(renameDraft.alias, next)
            returnFocusId.current = `${inputId}-rename-${encodeURIComponent(next.toLowerCase())}`
            setRenameDraft(null)
        } catch (cause: unknown) {
            setRenameDraft({ ...renameDraft, error: cause instanceof Error ? cause.message : String(cause) })
        }
    }
    const confirmRemoval = (title: string, message: ReactNode, remove: () => void) => {
        if (disabled) {
            return
        }
        showConfirmation({
            title,
            message,
            variant: 'danger',
            onConfirm: () => {
                try {
                    assertDraftCurrent()
                    remove()
                } catch (cause: unknown) {
                    showNotification(cause instanceof Error ? cause.message : String(cause), 'error')
                    throw cause
                }
            },
        })
    }
    const deleteAlias = (alias: string) =>
        confirmRemoval(
            t('oauth_model_alias.delete_alias_title'),
            <Trans
                i18nKey="oauth_model_alias.delete_alias_confirm"
                values={{ alias }}
                components={{ code: <code /> }}
            />,
            () => applyAliasChange(alias)
        )
    const commit = (path: Array<string | number>, next: unknown) => {
        if (kind === 'aliases' && (disabled || isDraftCurrent?.() === false)) {
            return
        }
        const document = cloneForEdit()
        if (!document) {
            return
        }
        if (next !== undefined && kind === 'errors' && !isMap(document.contents)) {
            document.setIn(
                [],
                Object.assign(document.createNode({}), {
                    comment: document.contents?.comment,
                    commentBefore: document.contents?.commentBefore,
                })
            )
        }
        editValue(document, path, next)
        if (kind === 'aliases') {
            keepOAuthErrorRuleScalars(document, document.contents)
        }
        onChange(document.toString({ verifyAliasOrder: kind !== 'errors' }))
    }
    const removeRule = (provider: string, index: number, rule: Record<string, unknown>) => {
        const remove = () => commit([provider, index], undefined)
        if (kind !== 'aliases') {
            remove()
            return
        }
        confirmRemoval(
            t('oauth_model_alias.delete_link_title'),
            <Trans
                i18nKey="oauth_model_alias.delete_link_confirm"
                values={{
                    provider,
                    sourceModel: String(rule.name ?? '').trim(),
                    alias: String(rule.alias ?? '').trim(),
                }}
                components={{ code: <code /> }}
            />,
            remove
        )
    }
    const removeProvider = (provider: string) => {
        const remove = () => commit([provider], undefined)
        if (kind !== 'aliases') {
            remove()
            return
        }
        confirmRemoval(t('oauth_model_alias.delete'), t('oauth_model_alias.delete_confirm', { provider }), remove)
    }
    const addChannel = () => {
        if (!normalizedChannel || duplicateChannel) {
            return
        }
        commit([normalizedChannel], [])
        setChannel('')
    }
    const updateErrorRules = (
        provider: string,
        previous: RequestScopedErrorRule[],
        next: RequestScopedErrorRule[],
        source?: ErrorConditionSource
    ) => {
        const document = cloneForEdit()
        const sequence = document?.getIn([provider], true)
        if (!document || !isSeq(sequence)) {
            return
        }
        const toYaml = (rule: RequestScopedErrorRule) => ({
            status: rule.status,
            match: rule.match,
            'match-regexr': rule.matchRegex,
            action: rule.action,
        })
        const items = [...sequence.items]
        sequence.items = next.map((rule, index) => {
            const original = previous.indexOf(rule)
            if (original >= 0) {
                return items[original]
            }
            // The rule editor replaces a single row on field edits and otherwise preserves row identities.
            const item = items[index]
            if (previous.length === next.length && isMap(item)) {
                let conditionSources: Record<string, number[]> | undefined
                if (source?.row === index) {
                    const field = source.field === 'matchRegex' ? 'match-regexr' : source.field
                    conditionSources = { [field]: source.indices }
                }
                patchKnownYamlFields(
                    document,
                    item,
                    toYaml(previous[index]!),
                    toYaml(rule),
                    undefined,
                    conditionSources
                )
                return item
            }
            return document.createNode(toYaml(rule))
        })
        onChange(document.toString({ verifyAliasOrder: false }))
    }

    if (!data) {
        if (kind === 'errors') {
            return (
                <div role="alert" className="error-box">
                    {t('config_management.visual.validation.oauth_error_rules_source_only')}
                </div>
            )
        }
        const feedbackId = `${inputId}-source-error`
        return (
            <div className="form-group">
                <div id={feedbackId} role="alert" className="error-box">
                    {aliasIssues.length
                        ? aliasIssues.map(issue => (
                              <div key={`${issue.channel}:${issue.row}`}>{formatOAuthModelAliasIssue(t, issue)}</div>
                          ))
                        : parsed.error}
                </div>
                <textarea
                    className="input"
                    value={value}
                    disabled={disabled}
                    aria-label={t('config_management.visual.sections.advanced.oauth_rules_source')}
                    aria-invalid={true}
                    aria-describedby={feedbackId}
                    onChange={event => {
                        if (!disabled && isDraftCurrent?.() !== false) {
                            onChange(event.target.value)
                        }
                    }}
                />
            </div>
        )
    }

    return (
        <div className="form-group">
            {error && aliasIssues.length === 0 && (
                <div role="alert" className="error-box">
                    {error}
                </div>
            )}
            {aliases.length > 0 && (
                <fieldset className="form-group" disabled={disabled}>
                    <legend>{t('oauth_model_alias.diagram_aliases')}</legend>
                    {aliases.map(alias => (
                        <div key={alias} style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                            <code>{alias}</code>
                            <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                disabled={disabled}
                                id={`${inputId}-rename-${encodeURIComponent(alias.toLowerCase())}`}
                                aria-label={`${t('oauth_model_alias.diagram_rename_alias_title')}: ${alias}`}
                                onClick={() => {
                                    const aliasId = encodeURIComponent(alias.toLowerCase())
                                    returnFocusId.current = `${inputId}-rename-${aliasId}`
                                    setRenameDraft({
                                        alias,
                                        value: alias,
                                        error: '',
                                        source: value,
                                        isCurrent: isDraftCurrent,
                                    })
                                }}
                            >
                                {t('oauth_model_alias.diagram_rename')}
                            </Button>
                            <Button
                                type="button"
                                variant="danger"
                                size="sm"
                                disabled={disabled}
                                aria-label={`${t('oauth_model_alias.diagram_delete_alias')}: ${alias}`}
                                onClick={() => deleteAlias(alias)}
                            >
                                {t('oauth_model_alias.diagram_delete_alias')}
                            </Button>
                        </div>
                    ))}
                </fieldset>
            )}
            {kind === 'aliases' && (
                <Modal
                    open={renameDraft !== null}
                    title={t('oauth_model_alias.diagram_rename_alias_title')}
                    onClose={() => setRenameDraft(null)}
                    initialFocusId={inputId}
                    returnFocusId={returnFocusId.current}
                    footer={
                        <>
                            <Button type="button" variant="secondary" onClick={() => setRenameDraft(null)}>
                                {t('common.cancel')}
                            </Button>
                            <Button type="button" disabled={disabled} onClick={renameAlias}>
                                {t('oauth_model_alias.diagram_rename_btn')}
                            </Button>
                        </>
                    }
                >
                    <Input
                        id={inputId}
                        autoFocus
                        label={t('oauth_model_alias.diagram_rename_alias_label')}
                        placeholder={t('oauth_model_alias.diagram_rename_placeholder')}
                        disabled={disabled}
                        value={renameDraft?.value ?? ''}
                        error={renameDraft?.error || undefined}
                        onChange={event => {
                            if (renameDraft) {
                                setRenameDraft({ ...renameDraft, value: event.target.value, error: '' })
                            }
                        }}
                        onKeyDown={event => {
                            if (event.key === 'Enter') {
                                renameAlias()
                            }
                        }}
                    />
                </Modal>
            )}
            {channels.map((provider, providerIndex) => {
                const providerAction = (
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={disabled}
                        onClick={() => removeProvider(provider)}
                    >
                        {t('config_management.visual.sections.advanced.oauth_rules_remove_provider')}
                    </Button>
                )
                if (kind === 'errors') {
                    const group = parsed.groups?.get(provider)
                    const errorRules = group?.rows?.map(({ rule }) => rule)
                    if (!errorRules) {
                        const reason = t('config_management.visual.validation.oauth_error_rules_source_only')
                        const number = group?.unsupportedRow
                        const message =
                            number === undefined
                                ? reason
                                : t('config_management.visual.validation.oauth_error_rules_row', {
                                      channel: provider,
                                      number,
                                      reason,
                                  })
                        return (
                            <fieldset className="form-group" key={provider}>
                                <legend>{provider}</legend>
                                <div role="status">{message}</div>
                            </fieldset>
                        )
                    }
                    return (
                        <fieldset className="form-group" key={provider} disabled={disabled}>
                            <legend>{provider}</legend>
                            <RequestScopedErrorsField
                                disabled={disabled}
                                rules={errorRules}
                                validationKeys={errorRules.map(
                                    (_, index) =>
                                        issues.find(issue => issue.channel === provider && issue.number === index + 1)
                                            ?.key
                                )}
                                onChange={(rules, source) => updateErrorRules(provider, errorRules, rules, source)}
                            />
                            {providerAction}
                        </fieldset>
                    )
                }

                const isAliasKind = kind === 'aliases'
                const labelGroup = isAliasKind ? 'oauth_alias' : 'oauth_settings'
                const labelPrefix = `config_management.visual.sections.advanced.${labelGroup}`
                const rows = data[provider]
                const providerIssues = new Map(
                    aliasIssues.filter(issue => issue.channel === provider).map(issue => [issue.row, issue])
                )
                const providerIssue = providerIssues.get(undefined)
                const showOpenAPI = vertexOpenAPIAvailable && provider.trim().toLowerCase() === 'vertex'
                const routeHintId = `${inputId}-${providerIndex}-openapi-hint`
                const newRule = isAliasKind ? { name: '', alias: '' } : { name: '' }
                return (
                    <fieldset className="form-group" key={provider} disabled={disabled}>
                        <legend>{provider}</legend>
                        {providerIssue && (
                            <p role="alert" className="error-box">
                                {formatOAuthModelAliasIssue(t, providerIssue)}
                            </p>
                        )}
                        {showOpenAPI && rows.length > 0 && (
                            <p id={routeHintId}>{t('ai_providers.vertex_oauth_openapi_hint')}</p>
                        )}
                        {rows.map((rule, index) => {
                            const issue = providerIssues.get(index + 1)
                            const issueId = `${inputId}-${providerIndex}-${index}-error`
                            const routeId = `${inputId}-${providerIndex}-${index}-openapi`
                            const invalid = (field: string) => {
                                if (issue?.fields?.some(key => key === field)) {
                                    return { 'aria-invalid': true, 'aria-describedby': issueId }
                                }
                            }
                            const rowLabel = `${provider}, ${index + 1}`
                            const role = isAliasKind ? 'group' : undefined
                            const ariaLabel = isAliasKind
                                ? `${t('oauth_model_alias.alias_label')}: ${rowLabel}`
                                : undefined
                            const deleteLabel = isAliasKind
                                ? `${t('oauth_model_alias.delete_link_title')}: ${rowLabel}`
                                : undefined
                            const openAPIValue = typeof rule.openapi === 'boolean' ? String(rule.openapi) : 'default'
                            let ruleDetails: ReactNode
                            if (isAliasKind) {
                                const displayName = typeof rule['display-name'] === 'string' ? rule['display-name'] : ''
                                ruleDetails = (
                                    <>
                                        <Input
                                            label={t('ai_providers.model_display_name_label')}
                                            value={displayName}
                                            disabled={disabled}
                                            {...invalid('display-name')}
                                            onChange={event =>
                                                commit(
                                                    [provider, index, 'display-name'],
                                                    event.target.value || undefined
                                                )
                                            }
                                        />
                                        <label>
                                            <input
                                                type="checkbox"
                                                checked={rule.fork === true}
                                                disabled={disabled}
                                                {...invalid('fork')}
                                                onChange={event =>
                                                    commit([provider, index, 'fork'], event.target.checked)
                                                }
                                            />{' '}
                                            {t('oauth_model_alias.alias_fork_label')}
                                        </label>
                                        <label>
                                            <input
                                                type="checkbox"
                                                checked={rule['force-mapping'] === true}
                                                disabled={disabled}
                                                {...invalid('force-mapping')}
                                                onChange={event =>
                                                    commit([provider, index, 'force-mapping'], event.target.checked)
                                                }
                                            />{' '}
                                            {t('ai_providers.model_force_mapping_label')}
                                        </label>
                                    </>
                                )
                            } else {
                                const limit = rule['max-context-length']
                                const context =
                                    typeof limit === 'bigint' || (typeof limit === 'number' && !Number.isNaN(limit))
                                        ? String(limit)
                                        : ''
                                ruleDetails = (
                                    <Input
                                        label={t('config_management.visual.sections.advanced.oauth_settings_context')}
                                        type="number"
                                        step={1}
                                        placeholder="0"
                                        value={context}
                                        disabled={disabled}
                                        onChange={event => {
                                            const raw = event.target.value.trim()
                                            const path = [provider, index, 'max-context-length']
                                            if (event.target.validity.badInput || (raw && !/^[+-]?\d+$/.test(raw))) {
                                                commit(path, NaN)
                                                return
                                            }
                                            commit(path, raw ? Number(raw) : undefined)
                                        }}
                                    />
                                )
                            }
                            return (
                                <div className="form-group" key={index} role={role} aria-label={ariaLabel}>
                                    <Input
                                        label={t(`${labelPrefix}_name`)}
                                        value={String(rule.name ?? '')}
                                        disabled={disabled}
                                        {...invalid('name')}
                                        onChange={event => commit([provider, index, 'name'], event.target.value)}
                                    />
                                    <Input
                                        label={t(`${labelPrefix}_alias`)}
                                        value={String(rule.alias ?? '')}
                                        disabled={disabled}
                                        {...invalid('alias')}
                                        onChange={event => {
                                            const alias = event.target.value
                                            commit([provider, index, 'alias'], isAliasKind ? alias : alias || undefined)
                                        }}
                                    />
                                    {ruleDetails}
                                    {showOpenAPI && (
                                        <div className="form-group">
                                            <label htmlFor={routeId}>{t('ai_providers.vertex_openapi_label')}</label>
                                            <Select
                                                id={routeId}
                                                ariaDescribedBy={routeHintId}
                                                disabled={disabled}
                                                value={openAPIValue}
                                                options={[
                                                    {
                                                        value: 'default',
                                                        label: t('config_management.yaml_fields.default'),
                                                    },
                                                    { value: 'true', label: t('common.enabled') },
                                                    { value: 'false', label: t('common.disabled') },
                                                ]}
                                                onChange={next =>
                                                    commit(
                                                        [provider, index, 'openapi'],
                                                        next === 'default' ? undefined : next === 'true'
                                                    )
                                                }
                                            />
                                        </div>
                                    )}
                                    <Button
                                        type="button"
                                        variant="danger"
                                        size="sm"
                                        disabled={disabled}
                                        aria-label={deleteLabel}
                                        onClick={() => removeRule(provider, index, rule)}
                                    >
                                        {t('common.delete')}
                                    </Button>
                                    {issue && (
                                        <p className="error-box" id={issueId}>
                                            {formatOAuthModelAliasIssue(t, issue)}
                                        </p>
                                    )}
                                </div>
                            )
                        })}
                        <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={disabled}
                            onClick={() => commit([provider, rows.length], newRule)}
                        >
                            {t(`${labelPrefix}_add`)}
                        </Button>
                        {providerAction}
                    </fieldset>
                )
            })}
            <Input
                label={t('credentials.inspection_provider')}
                value={channel}
                placeholder="codex"
                disabled={disabled}
                onChange={event => setChannel(event.target.value)}
            />
            <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={disabled || !normalizedChannel || duplicateChannel}
                onClick={addChannel}
            >
                {t('config_management.visual.sections.advanced.oauth_rules_add_provider')}
            </Button>
        </div>
    )
}

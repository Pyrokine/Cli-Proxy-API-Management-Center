import {Button} from '@/components/ui/Button'
import {IconChevronLeft, IconChevronRight, IconEye, IconEyeOff} from '@/components/ui/icons'
import {Input} from '@/components/ui/Input'
import {Modal} from '@/components/ui/Modal'
import {Pagination} from '@/components/ui/Pagination'
import {Select} from '@/components/ui/Select'
import {usePagination} from '@/hooks/usePagination'
import {
    getPayloadParamValidationError,
    VISUAL_CONFIG_PAYLOAD_VALUE_TYPE_OPTIONS,
    VISUAL_CONFIG_PROTOCOL_OPTIONS,
} from '@/hooks/useVisualConfig'
import {
    getPayloadModelHeaderError,
    isPluginStoreAuthMatchMissing,
    payloadReplaceRuleError,
} from '@/hooks/visualConfigCodec'
import {type ModelCatalogRow, modelsApi} from '@/services/api/models'
import {useAuthStore, useConfigStore, useNotificationStore} from '@/stores'
import type {
    ApiKeyModelRule,
    ApiKeyPolicyLimit,
    CodexLiveICEServerDraft,
    PayloadFilterRule,
    PayloadModelEntry,
    PayloadParamEntry,
    PayloadParamValidationErrorCode,
    PayloadParamValueType,
    PayloadReplacement,
    PayloadReplaceRule,
    PayloadRule,
    PluginStoreAuthApplyTo,
    PluginStoreAuthRule,
    PluginStoreAuthType,
} from '@/types/visualConfig'
import {
    EMPTY_API_KEY_MODEL_RULE,
    isApiKeyModelRuleEmpty,
    makeClientId,
    PAYLOAD_REPLACE_ROLES,
} from '@/types/visualConfig'
import {cloneApiKeyModelRule, isApiKeyPolicyConfigured, validateApiKeyPolicyDraft} from '@/utils/apiKeyPolicy'
import {copyToClipboard} from '@/utils/clipboard'
import {maskApiKey} from '@/utils/format'
import {
    buildModelTree,
    countModelLeaves,
    getGloballyExcludedModelKeys,
    isModelGloballyExcluded,
    modelLeaves,
    type ModelTreeNode,
    selectionState,
} from '@/utils/modelTree'
import {isValidApiKey} from '@/utils/validation'
import {Fragment, memo, type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState} from 'react'
import {useTranslation} from 'react-i18next'
import {isMap, parseDocument} from 'yaml'
import {ApiKeyStrengthMeter} from './ApiKeyStrengthMeter'
import styles from './VisualConfigEditor.module.scss'

const CONFIG_SECRET_PLACEHOLDER = /^__CLI_PROXY_CONFIG_SECRET_[0-9a-f]{32}__$/

type ModelLimitCatalogEntry = {
    model: string
    provider?: string
    group?: string
    enabled: boolean
    requestable: boolean
}

function modelKey(model: string): string {
    return model.trim().toLowerCase()
}

function uniqueSorted(models: Iterable<string>): string[] {
    const seen          = new Set<string>()
    const out: string[] = []
    for (const model of models) {
        const trimmed = model.trim()
        const key     = modelKey(trimmed)
        if (!trimmed || seen.has(key)) {
            continue
        }
        seen.add(key)
        out.push(trimmed)
    }
    return out.sort((a, b) => a.localeCompare(b))
}

function modelLimitKeyCandidates(model: string): string[] {
    const key = modelKey(model)
    if (!key) {
        return []
    }
    const withoutModels = key.startsWith('models/') ? key.slice('models/'.length) : key
    return Array.from(new Set([key, withoutModels, `models/${withoutModels}`]))
}

function modelLimitKeySet(models: Iterable<string>): Set<string> {
    const keys = new Set<string>()
    for (const model of models) {
        modelLimitKeyCandidates(model).forEach((key) => keys.add(key))
    }
    return keys
}

function modelLimitMatches(keys: Set<string>, model: string): boolean {
    return modelLimitKeyCandidates(model).some((key) => keys.has(key))
}

function removeModelLimitMatches(models: Set<string>, model: string): void {
    const removeKeys = new Set(modelLimitKeyCandidates(model))
    for (const existing of Array.from(models)) {
        if (modelLimitKeyCandidates(existing).some((key) => removeKeys.has(key))) {
            models.delete(existing)
        }
    }
}

function catalogModelEntries(rows: ModelCatalogRow[]): ModelLimitCatalogEntry[] {
    const entries = new Map<string, ModelLimitCatalogEntry>()
    for (const row of rows) {
        const model = row.name.trim()
        const key   = modelKey(model)
        if (!model) {
            continue
        }
        const enabled     = row.enabled
        const requestable = enabled && row.requestable
        const existing    = entries.get(key)
        if (existing) {
            existing.enabled ||= enabled
            existing.requestable ||= requestable
        } else {
            entries.set(
                key,
                {
                    model,
                    provider: row.provider.trim() || undefined,
                    group: row.group.trim() || undefined,
                    enabled,
                    requestable,
                },
            )
        }
    }
    return [...entries.values()].sort((a, b) => a.model.localeCompare(b.model))
}

function buildCatalogAliasLabelsByModel(rows: ModelCatalogRow[]): Map<string, string[]> {
    const labelsByModel = new Map<string, string[]>()
    for (const row of rows) {
        const name = row.name.trim()
        if (!name) {
            continue
        }
        const labelPrefix = row.channel.trim() ? channelLabel(row.channel.trim().toLowerCase()) : row.provider.trim()
        const labels      = uniqueSorted((row.aliases ?? []).map((alias) => {
            const trimmed = alias.trim()
            return trimmed && labelPrefix ? `${labelPrefix}: ${trimmed}` : trimmed
        }))
        if (labels.length > 0) {
            labelsByModel.set(modelKey(name), labels)
        }
    }
    return labelsByModel
}

function getModelLimitUnavailableSummary(
    t: ReturnType<typeof useTranslation>['t'],
    models: string[],
): string {
    const preview = models.slice(0, 6).join('、')
    const suffix  = models.length > 6 ? ` 等 ${models.length} 个` : `${models.length} 个`
    return t('config_management.visual.api_keys.model_limit_unavailable_summary', {
        count: models.length,
        models: preview,
        defaultValue: `当前不可请求的 ${suffix}模型，已从 API Key 可用列表移除：${preview}`,
    })
}

function getValidationMessage(t: ReturnType<typeof useTranslation>['t'], errorCode?: PayloadParamValidationErrorCode) {
    if (!errorCode) {
        return undefined
    }
    return t(`config_management.visual.validation.${errorCode}`)
}

function channelLabel(channel: string): string {
    const labels: Record<string, string> = {
        'aistudio': 'AI Studio',
        'antigravity': 'Antigravity',
        'claude': 'Claude',
        'codex': 'Codex',
        'gemini-cli': 'Gemini CLI',
        'iflow': 'iFlow',
        'openai': 'OpenAI',
        'vertex': 'Vertex',
    }
    return labels[channel] ?? channel
}

function filterModelTreeWithAliases(
    nodes: ModelTreeNode[],
    query: string,
    aliasLabelsByModel: Map<string, string[]>,
): ModelTreeNode[] {
    const q = query.trim().toLowerCase()
    if (!q) {
        return nodes
    }
    const filtered: ModelTreeNode[] = []
    for (const node of nodes) {
        const aliasLabels = node.kind === 'model' ? aliasLabelsByModel.get(modelKey(node.id)) ?? [] : []
        const selfMatches =
                  node.label.toLowerCase().includes(q) ||
                  node.provider.toLowerCase().includes(q) ||
                  aliasLabels.some((label) => label.toLowerCase().includes(q))
        if (selfMatches) {
            filtered.push(node)
            continue
        }
        const children = node.children ? filterModelTreeWithAliases(node.children, query, aliasLabelsByModel) : []
        if (children.length > 0) {
            filtered.push({ ...node, children })
        }
    }
    return filtered
}

function buildProtocolOptions(
    t: ReturnType<typeof useTranslation>['t'],
    rules: Array<{ models: PayloadModelEntry[] }>,
) {
    const options: Array<{ value: string; label: string }> = VISUAL_CONFIG_PROTOCOL_OPTIONS.map((option) => ({
        value: option.value,
        label: t(option.labelKey, { defaultValue: option.defaultLabel }),
    }))
    const seen                                             = new Set<string>(options.map((option) => option.value))

    for (const rule of rules) {
        for (const model of rule.models) {
            const protocol = model.protocol
            if (!protocol || !protocol.trim() || seen.has(protocol)) {
                continue
            }
            seen.add(protocol)
            options.push({ value: protocol, label: protocol })
        }
    }

    return options
}

function generateTokenHex(byteLength: number): string {
    const bytes = new Uint8Array(byteLength)
    crypto.getRandomValues(bytes)
    return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('')
}

function highlightText(text: string, query: string): ReactNode {
    const trimmedQuery = query.trim()
    if (!trimmedQuery) {
        return text
    }

    const lowerText          = text.toLowerCase()
    const lowerQuery         = trimmedQuery.toLowerCase()
    const nodes: ReactNode[] = []
    let cursor               = 0

    while (cursor < text.length) {
        const matchIndex = lowerText.indexOf(lowerQuery, cursor)
        if (matchIndex === -1) {
            nodes.push(<Fragment key={`text-${cursor}`}>{text.slice(cursor)}</Fragment>)
            break
        }
        if (matchIndex > cursor) {
            nodes.push(<Fragment key={`text-${cursor}`}>{text.slice(cursor, matchIndex)}</Fragment>)
        }
        const matchEnd = matchIndex + trimmedQuery.length
        nodes.push(
            <mark key={`match-${matchIndex}`} className={styles.searchHighlight}>
                {text.slice(matchIndex, matchEnd)}
            </mark>,
        )
        cursor = matchEnd
    }

    return nodes.length > 0 ? nodes : text
}

type ModelTreePanelProps = {
    title: string
    nodes: ModelTreeNode[]
    selected: Set<string>
    onToggle: (node: ModelTreeNode) => void
    onMoveModel: (model: string) => void
    emptyText: string
    emptyVariant?: 'neutral' | 'warning'
    expandMatches?: boolean
    showEmptyState?: boolean
    aliasLabelsByModel?: Map<string, string[]>
}

function collapsedModelTreeNodes(nodes: ModelTreeNode[]): Set<string> {
    const collapsed = new Set<string>()
    const collect   = (node: ModelTreeNode) => {
        if (node.children?.length) {
            collapsed.add(node.id)
            for (const child of node.children) {
                collect(child)
            }
        }
    }
    nodes.forEach(collect)
    return collapsed
}

function ModelTreePanel({
                            title,
                            nodes,
                            selected,
                            onToggle,
                            onMoveModel,
                            emptyText,
                            emptyVariant,
                            expandMatches,
                            showEmptyState = true,
                            aliasLabelsByModel,
                        }: ModelTreePanelProps) {
    const [collapsed, setCollapsed] = useState<Set<string>>(() => collapsedModelTreeNodes(nodes))
    const knownCollapsedNodes       = useRef<Set<string>>(collapsedModelTreeNodes(nodes))
    const visibleCollapsed          = expandMatches ? new Set<string>() : collapsed

    useEffect(() => {
        const nextCollapsedNodes = collapsedModelTreeNodes(nodes)
        setCollapsed((prev) => {
            const next = new Set(prev)
            nextCollapsedNodes.forEach((nodeId) => {
                if (!knownCollapsedNodes.current.has(nodeId)) {
                    next.add(nodeId)
                }
            })
            knownCollapsedNodes.current = nextCollapsedNodes
            return next
        })
    }, [nodes])

    const renderNode = (node: ModelTreeNode, depth: number): ReactNode => {
        const state       = selectionState(node, selected)
        const expandable  = Boolean(node.children?.length)
        const isExpanded  = !visibleCollapsed.has(node.id)
        const leaves      = modelLeaves(node)
        const aliasLabels = node.kind === 'model' ? aliasLabelsByModel?.get(modelKey(node.id)) ?? [] : []
        return (
            <div key={node.id} className={styles.modelTreeNodeBlock}>
                <div className={styles.modelTreeNode} style={{ paddingLeft: depth * 14 }}>
                    <button
                        type='button'
                        className={styles.modelTreeExpand}
                        onClick={() => {
                            if (!expandable) {
                                return
                            }
                            setCollapsed((prev) => {
                                const next = new Set(prev)
                                if (next.has(node.id)) {
                                    next.delete(node.id)
                                } else {
                                    next.add(node.id)
                                }
                                return next
                            })
                        }}
                        disabled={!expandable}
                    >
                        {expandable ? (isExpanded ? '▾' : '▸') : ''}
                    </button>
                    <button
                        type='button'
                        className={`${styles.modelTreeCheck} ${state === 'all' ? styles.modelTreeCheckActive : ''}`}
                        aria-pressed={state !== 'none'}
                        onClick={() => onToggle(node)}
                    >
                        {state === 'all' ? '✓' : state === 'partial' ? '−' : ''}
                    </button>
                    <button
                        type='button'
                        className={styles.modelTreeLabel}
                        onDoubleClick={() => {
                            if (node.kind === 'model') {
                                onMoveModel(node.id)
                            }
                        }}
                    >
                        <span className={styles.modelTreeName}>{node.label}</span>
                        {aliasLabels.length > 0 ? (
                            <span className={styles.modelTreeAlias} title={aliasLabels.join('\n')}>
                                {aliasLabels[0]}{aliasLabels.length > 1 ? ` +${aliasLabels.length - 1}` : ''}
                            </span>
                        ) : null}
                        {node.kind === 'model' ? <span className={styles.providerTag}>{node.provider}</span> : null}
                        {node.kind !== 'model' ? <span className={styles.modelTreeCount}>{leaves.length}</span> : null}
                    </button>
                </div>
                {expandable && isExpanded ? node.children?.map((child) => renderNode(child, depth + 1)) : null}
            </div>
        )
    }

    return (
        <section className={styles.modelLimitPanel}>
            <div className={styles.modelLimitPanelHeader}>
                <span>{title}</span>
                <span className={styles.modelTreeCount}>{countModelLeaves(nodes)}</span>
            </div>
            {nodes.length > 0 ? (
                <div className={styles.modelTree}>{nodes.map((node) => renderNode(node, 0))}</div>
            ) : showEmptyState ? (
                <div
                    className={`${styles.modelLimitEmpty} ${emptyVariant === 'warning' ?
                                                            styles.modelLimitEmptyWarning :
                                                            ''}`}
                >
                    {emptyText}
                </div>
            ) : (
                    <div className={styles.modelLimitEmptyPlaceholder} />
                )}
        </section>
    )
}

type ApiKeyMappingDraft = {
    id: string
    source: string
    target: string
}

type ApiKeyLimitDraft = ApiKeyPolicyLimit & {
    id: string
}

const ApiKeyPolicyEditor =
          memo(
              function ApiKeyPolicyEditor({
                                              target,
                                              rule,
                                              disabled,
                                              onClose,
                                              onSave,
                                          }: {
                  target: string
                  rule?: ApiKeyModelRule
                  disabled?: boolean
                  onClose: () => void
                  onSave: (rule: ApiKeyModelRule) => void
              }) {
                  const { t: visualT }                    = useTranslation(
                      undefined,
                      { keyPrefix: 'config_management.visual' },
                  )
                  const [draftRule, setDraftRule]         = useState<ApiKeyModelRule>(() => cloneApiKeyModelRule(rule))
                  const [mappingDrafts, setMappingDrafts] =
                            useState<
                                ApiKeyMappingDraft[]>(
                                () =>
                                    Object.entries(rule?.modelMappings ??
                                                       {})
                                          .map(
                                              ([
                                                   source,
                                                   mappedTarget,
                                               ]) => (
                                                  {
                                                      id: makeClientId(),
                                                      source,
                                                      target: mappedTarget,
                                                  })),
                            )
                  const [limitDrafts, setLimitDrafts]     = useState<ApiKeyLimitDraft[]>(
                      () =>
                          (rule?.limits ??
                              []).map(
                              (limit) => (
                                  { id: makeClientId(), ...limit }),
                          ),
                  )
                  const [error, setError]                 = useState('')

                  const updateMapping = (id: string, patch: Partial<ApiKeyMappingDraft>) => {
                      setMappingDrafts((current) => current.map((entry) => entry.id === id ?
                          { ...entry, ...patch } :
                                                                           entry))
                      setError('')
                  }
                  const updateLimit   = (id: string, patch: Partial<ApiKeyLimitDraft>) => {
                      setLimitDrafts((current) => current.map((entry) => entry.id === id ?
                          { ...entry, ...patch } :
                                                                         entry))
                      setError('')
                  }

                  const save = () => {
                      const result = validateApiKeyPolicyDraft(draftRule, mappingDrafts, limitDrafts)
                      if (result.error) {
                          setError(visualT(`api_keys.policy_error_${result.error}`))
                          return
                      }
                      onSave(result.rule)
                  }

                  return (
                      <Modal
                          open
                          onClose={onClose}
                          width='min(960px, calc(100vw - 48px))'
                          title={visualT('api_keys.policy_title')}
                          footer={
                              <>
                                  <Button variant='secondary' onClick={onClose} disabled={disabled}>
                                      {visualT('common.cancel')}
                                  </Button>
                                  <Button onClick={save} disabled={disabled}>
                                      {visualT('common.update')}
                                  </Button>
                              </>
                          }
                      >
                          <div className={styles.apiKeyPolicyEditor}>
                              <div className={styles.modelLimitTarget}>{target}</div>
                              <div className={styles.modelLimitHint}>{visualT('api_keys.policy_hint')}</div>
                              {error ? <div className='error-box'>{error}</div> : null}

                              <div className={styles.apiKeyPolicyGrid}>
                                  <Input
                                      label={visualT('api_keys.policy_profile')}
                                      placeholder={visualT('api_keys.policy_profile_default')}
                                      maxLength={128}
                                      value={draftRule.policyProfile}
                                      onChange={(event) => {
                                          setDraftRule((current) => ({ ...current, policyProfile: event.target.value }))
                                          setError('')
                                      }}
                                      disabled={disabled}
                                  />
                                  <Input
                                      label={visualT('api_keys.policy_ttl')}
                                      placeholder={visualT('api_keys.policy_ttl_default')}
                                      maxLength={128}
                                      value={draftRule.reservationTtl}
                                      onChange={(event) => {
                                          setDraftRule((current) => ({
                                              ...current,
                                              reservationTtl: event.target.value,
                                          }))
                                          setError('')
                                      }}
                                      disabled={disabled}
                                  />
                              </div>

                              <div className={styles.apiKeyPolicySection}>
                                  <div>
                                      <strong>{visualT('api_keys.policy_providers')}</strong>
                                      <div className='hint'>{visualT('api_keys.policy_providers_hint')}</div>
                                  </div>
                                  <StringListEditor
                                      value={draftRule.providers}
                                      placeholder='openai'
                                      inputAriaLabel={visualT('api_keys.policy_provider')}
                                      onChange={(providers) => {
                                          setDraftRule((current) => ({ ...current, providers }))
                                          setError('')
                                      }}
                                      disabled={disabled}
                                  />
                              </div>

                              <div className={styles.apiKeyPolicySection}>
                                  <div>
                                      <strong>{visualT('api_keys.policy_canonical_models')}</strong>
                                      <div className='hint'>{visualT('api_keys.policy_canonical_models_hint')}</div>
                                  </div>
                                  <StringListEditor
                                      value={draftRule.canonicalModels}
                                      placeholder='gpt-5'
                                      inputAriaLabel={visualT('api_keys.policy_canonical_model')}
                                      onChange={(canonicalModels) => {
                                          setDraftRule((current) => ({ ...current, canonicalModels }))
                                          setError('')
                                      }}
                                      disabled={disabled}
                                  />
                              </div>

                              <div className={styles.apiKeyPolicySection}>
                                  <div className={styles.blockHeaderRow}>
                                      <div>
                                          <strong>{visualT('api_keys.policy_mappings')}</strong>
                                          <div className='hint'>{visualT('api_keys.policy_mappings_hint')}</div>
                                      </div>
                                      <Button
                                          type='button'
                                          variant='secondary'
                                          size='sm'
                                          onClick={() => setMappingDrafts((current) => [
                                              ...current,
                                              { id: makeClientId(), source: '', target: '' },
                                          ])}
                                          disabled={disabled}
                                      >
                                          {visualT('common.add')}
                                      </Button>
                                  </div>
                                  {mappingDrafts.length === 0 ? (
                                      <div
                                          className={styles.storeAuthEmpty}>
                                          {visualT('api_keys.policy_mappings_empty')}
                                      </div>
                                  ) : mappingDrafts.map((mapping) => (
                                      <div key={mapping.id} className={styles.apiKeyPolicyMappingRow}>
                                          <Input
                                              placeholder={visualT('api_keys.policy_mapping_source')}
                                              aria-label={visualT('api_keys.policy_mapping_source')}
                                              value={mapping.source}
                                              onChange={(event) => updateMapping(
                                                  mapping.id,
                                                  { source: event.target.value },
                                              )}
                                              disabled={disabled}
                                          />
                                          <span aria-hidden='true'>→</span>
                                          <Input
                                              placeholder={visualT('api_keys.policy_mapping_target')}
                                              aria-label={visualT('api_keys.policy_mapping_target')}
                                              value={mapping.target}
                                              onChange={(event) => updateMapping(
                                                  mapping.id,
                                                  { target: event.target.value },
                                              )}
                                              disabled={disabled}
                                          />
                                          <Button
                                              type='button'
                                              variant='ghost'
                                              size='sm'
                                              onClick={() => setMappingDrafts((current) =>
                                                                                  current.filter((entry) => entry.id !==
                                                                                                            mapping.id),
                                              )}
                                              disabled={disabled}
                                          >
                                              {visualT('common.delete')}
                                          </Button>
                                      </div>
                                  ))}
                              </div>

                              <div className={styles.apiKeyPolicySection}>
                                  <div className={styles.blockHeaderRow}>
                                      <div>
                                          <strong>{visualT('api_keys.policy_limits')}</strong>
                                          <div className='hint'>{visualT('api_keys.policy_limits_hint')}</div>
                                      </div>
                                      <Button
                                          type='button'
                                          variant='secondary'
                                          size='sm'
                                          onClick={() => setLimitDrafts((current) => [
                                              ...current,
                                              {
                                                  id: makeClientId(),
                                                  window: '',
                                                  requests: '',
                                                  tokens: '',
                                                  costMicro: '',
                                              },
                                          ])}
                                          disabled={disabled}
                                      >
                                          {visualT('common.add')}
                                      </Button>
                                  </div>
                                  {limitDrafts.length === 0 ? (
                                      <div
                                          className={styles.storeAuthEmpty}>
                                          {visualT('api_keys.policy_limits_empty')}
                                      </div>
                                  ) : limitDrafts.map((limit) => (
                                      <div key={limit.id} className={styles.apiKeyPolicyLimitRow}>
                                          <Input
                                              label={visualT('api_keys.policy_window')}
                                              placeholder='1h'
                                              maxLength={128}
                                              value={limit.window}
                                              onChange={(event) => updateLimit(
                                                  limit.id,
                                                  { window: event.target.value },
                                              )}
                                              disabled={disabled}
                                          />
                                          <Input
                                              label={visualT('api_keys.policy_requests')}
                                              inputMode='numeric'
                                              maxLength={19}
                                              value={limit.requests}
                                              onChange={(event) => updateLimit(
                                                  limit.id,
                                                  { requests: event.target.value },
                                              )}
                                              disabled={disabled}
                                          />
                                          <Input
                                              label={visualT('api_keys.policy_tokens')}
                                              inputMode='numeric'
                                              maxLength={19}
                                              value={limit.tokens}
                                              onChange={(event) => updateLimit(
                                                  limit.id,
                                                  { tokens: event.target.value },
                                              )}
                                              disabled={disabled}
                                          />
                                          <Input
                                              label={visualT('api_keys.policy_cost_micro')}
                                              inputMode='numeric'
                                              maxLength={19}
                                              value={limit.costMicro}
                                              onChange={(event) => updateLimit(
                                                  limit.id,
                                                  { costMicro: event.target.value },
                                              )}
                                              disabled={disabled}
                                          />
                                          <Button
                                              type='button'
                                              variant='ghost'
                                              size='md'
                                              onClick={() => setLimitDrafts((current) =>
                                                                                current.filter((entry) => entry.id !==
                                                                                                          limit.id),
                                              )}
                                              disabled={disabled}
                                          >
                                              {visualT('common.delete')}
                                          </Button>
                                      </div>
                                  ))}
                              </div>
                          </div>
                      </Modal>
                  )
              })

export const ApiKeysCardEditor =
                 memo(
                     function ApiKeysCardEditor({
                                                    value,
                                                    aliasesText,
                                                    modelRules: configuredModelRules,
                                                    disabled,
                                                    onChange,
                                                    onModelRulesChange,
                                                }: {
                         value: string
                         aliasesText: string
                         modelRules: Record<string, ApiKeyModelRule>
                         disabled?: boolean
                         onChange: (nextValue: string, nextAliasesText: string) => void
                         onModelRulesChange: (nextValue: Record<string, ApiKeyModelRule>) => void
                     }) {
                         const { t } = useTranslation()

                         const { t: visualT } = useTranslation(undefined, {
                             keyPrefix: 'config_management.visual',
                         })

                         const showNotification = useNotificationStore((state) => state.showNotification)

                         const apiBase = useAuthStore((state) => state.apiBase)

                         const connectionStatus = useAuthStore((state) => state.connectionStatus)

                         const oauthExcludedModels = useConfigStore((state) => state.config?.oauthExcludedModels)

                         const apiKeys = useMemo(
                             () =>
                                 value
                                     .split('\n')
                                     .map((key) => key.trim())
                                     .filter(Boolean),
                             [value],
                         )

                         const modelRules = useMemo<Record<string, ApiKeyModelRule>>(
                             () => Object.assign(Object.create(null), configuredModelRules),
                             [configuredModelRules],
                         )

                         const [apiKeyIds, setApiKeyIds] = useState(() => apiKeys.map(() => makeClientId()))

                         const renderApiKeyIds = useMemo(() => {
                             if (apiKeyIds.length === apiKeys.length) {
                                 return apiKeyIds
                             }
                             if (apiKeyIds.length > apiKeys.length) {
                                 return apiKeyIds.slice(0, apiKeys.length)
                             }
                             return [
                                 ...apiKeyIds,
                                 ...Array.from({ length: apiKeys.length - apiKeyIds.length }, () => makeClientId()),
                             ]
                         }, [apiKeyIds, apiKeys.length])

                         const apiKeyInputId = useId()

                         const aliasInputId = useId()

                         const apiKeyHintId = `${apiKeyInputId}-hint`

                         const apiKeyErrorId = `${apiKeyInputId}-error`

                         const apiKeyStrengthId = `${apiKeyInputId}-strength`

                         const aliasHintId = `${aliasInputId}-hint`

                         const aliasErrorId = `${aliasInputId}-error`

                         const [modalOpen, setModalOpen] = useState(false)

                         const [editingApiKeyId, setEditingApiKeyId] = useState<string | null>(
                             null)

                         const [inputValue, setInputValue] = useState('')

                         const [apiKeyVisible, setApiKeyVisible] = useState(false)

                         const [formError, setFormError] = useState('')

                         const [aliasValue, setAliasValue] = useState('')

                         const [aliasError, setAliasError] = useState('')

                         const editingSavedKey = editingApiKeyId !==
                                                 null &&
                                                 CONFIG_SECRET_PLACEHOLDER.test(
                                                     apiKeys[renderApiKeyIds.indexOf(
                                                         editingApiKeyId)] ??
                                                     '',
                                                 )

                         const { document: aliasDocument, aliases, error: aliasConfigError } = useMemo(() => {
                             const document                        = parseDocument(aliasesText || '{}')
                             const aliases: Record<string, string> = Object.create(null)
                             const invalid                         = () => ({
                                 document,
                                 aliases,
                                 error: t('config_management.visual_mode_save_blocked'),
                             })
                             if (document.errors.length || !isMap(document.contents)) {
                                 return invalid()
                             }
                             try {
                                 for (const [key, alias] of
                                     Object.entries(document.toJS() as Record<string, unknown>)) {
                                     if (typeof alias !== 'string') {
                                         return invalid()
                                     }
                                     aliases[key] = alias
                                 }
                             } catch {
                                 return invalid()
                             }
                             return { document, aliases, error: '' }
                         }, [aliasesText, t])

                         const [modelCatalogRows, setModelCatalogRows] = useState<ModelCatalogRow[]>(
                             [])

                         const [modelCatalogLoaded, setModelCatalogLoaded] = useState(false)

                         const [modelCatalogLoading, setModelCatalogLoading] = useState(false)

                         const [modelCatalogError, setModelCatalogError] = useState('')

                         const [modelLimitKey, setModelLimitKey] = useState<string | null>(
                             null)

                         const [policyKey, setPolicyKey] = useState<string | null>(
                             null)

                         const [modelLimitQuery, setModelLimitQuery] = useState('')

                         const [draftBlockedModels, setDraftBlockedModels] = useState<Set<string>>(() => new Set())

                         const [selectedAllowed, setSelectedAllowed] = useState<Set<string>>(() => new Set())

                         const [selectedBlocked, setSelectedBlocked] = useState<Set<string>>(() => new Set())

                         const [searchQuery, setSearchQuery] = useState('')

                         const showSearch = apiKeys.length >= 6

                         const keyLabel       = visualT('api_keys.input_label')
                         const hiddenKeyLabel = visualT('api_keys.saved_key_hidden')

                         const filteredKeys = useMemo(() => {
                             const query = searchQuery.trim().toLowerCase()
                             const rows  = apiKeys.map((key, index) => ({ key, index }))
                             if (!query) {
                                 return rows
                             }
                             return rows.filter(({ key, index }) => {
                                 const visible = [aliases[key] || keyLabel, `#${index + 1}`]
                                 if (CONFIG_SECRET_PLACEHOLDER.test(key)) {
                                     visible.push(hiddenKeyLabel)
                                 } else {
                                     visible.push(key, maskApiKey(key))
                                 }
                                 return visible.some((text) => text.toLowerCase().includes(query))
                             })
                         }, [apiKeys, searchQuery, aliases, keyLabel, hiddenKeyLabel])

                         useEffect(() => {
                             let cancelled = false

                             const loadModelCatalog = async () => {
                                 if (modelLimitKey === null) {
                                     return
                                 }
                                 if (connectionStatus !== 'connected' || !apiBase) {
                                     if (!cancelled) {
                                         setModelCatalogLoaded(false)
                                         setModelCatalogLoading(false)
                                         setModelCatalogError(visualT('api_keys.model_catalog_disconnected', {
                                             defaultValue: '管理端未连接，无法加载模型目录',
                                         }))
                                     }
                                     return
                                 }
                                 setModelCatalogLoading(true)
                                 setModelCatalogError('')
                                 try {
                                     const catalog = await modelsApi.fetchModelCatalog()
                                     if (cancelled) {
                                         return
                                     }
                                     setModelCatalogRows(catalog.models ?? [])
                                     setModelCatalogLoaded(true)
                                 } catch (err) {
                                     if (cancelled) {
                                         return
                                     }
                                     console.warn('Failed to load model catalog:', err)
                                     setModelCatalogRows([])
                                     setModelCatalogLoaded(false)
                                     setModelCatalogError(err instanceof Error ?
                                                          err.message :
                                                          String(err || t('common.unknown_error')))
                                 } finally {
                                     if (!cancelled) {
                                         setModelCatalogLoading(false)
                                     }
                                 }
                             }

                             void loadModelCatalog()
                             return () => {
                                 cancelled = true
                             }
                         }, [apiBase, connectionStatus, modelLimitKey, t, visualT])

                         const aliasLabelsByModel = useMemo(
                             () => buildCatalogAliasLabelsByModel(modelCatalogRows),
                             [modelCatalogRows],
                         )

                         const globallyExcludedModelKeys = useMemo(
                             () => getGloballyExcludedModelKeys(oauthExcludedModels),
                             [oauthExcludedModels],
                         )

                         const catalogEntries = useMemo(
                             () => catalogModelEntries(modelCatalogRows),
                             [modelCatalogRows],
                         )

                         const catalogModelNames = useMemo(
                             () => catalogEntries.map((entry) => entry.model),
                             [catalogEntries],
                         )

                         const draftBlockedModelKeys = useMemo(
                             () => modelLimitKeySet(draftBlockedModels),
                             [draftBlockedModels],
                         )

                         const unavailableModelNames = useMemo(
                             () => catalogEntries
                                 .filter((entry) => !entry.enabled ||
                                                    !entry.requestable ||
                                                    isModelGloballyExcluded(entry.model, globallyExcludedModelKeys))
                                 .map((entry) => entry.model),
                             [catalogEntries, globallyExcludedModelKeys],
                         )

                         const availableModelEntries = useMemo(
                             () => catalogEntries
                                 .filter((entry) => entry.enabled &&
                                                    entry.requestable &&
                                                    !isModelGloballyExcluded(
                                                        entry.model,
                                                        globallyExcludedModelKeys,
                                                    )),
                             [catalogEntries, globallyExcludedModelKeys],
                         )

                         const availableModelNames = useMemo(
                             () => availableModelEntries.map((entry) => entry.model),
                             [availableModelEntries],
                         )

                         const modelLimitCatalogReady = modelCatalogLoaded &&
                                                        !modelCatalogLoading &&
                                                        !modelCatalogError

                         const availableModelsAllBlocked = availableModelNames.length >
                                                           0 &&
                                                           availableModelNames.every((model) => modelLimitMatches(
                                                               draftBlockedModelKeys,
                                                               model,
                                                           ))

                         const hasVisibleBlockedModels = availableModelNames.some((model) => modelLimitMatches(
                             draftBlockedModelKeys,
                             model,
                         ))

                         const allowedModelTree = useMemo(
                             () => buildModelTree(availableModelEntries.filter((entry) => !modelLimitMatches(
                                 draftBlockedModelKeys,
                                 entry.model,
                             ))),
                             [availableModelEntries, draftBlockedModelKeys],
                         )

                         const blockedModelTree = useMemo(
                             () => buildModelTree(availableModelEntries.filter((entry) => modelLimitMatches(
                                 draftBlockedModelKeys,
                                 entry.model,
                             ))),
                             [availableModelEntries, draftBlockedModelKeys],
                         )

                         const filteredAllowedTree = useMemo(
                             () => filterModelTreeWithAliases(
                                 allowedModelTree,
                                 modelLimitQuery,
                                 aliasLabelsByModel,
                             ),
                             [aliasLabelsByModel, allowedModelTree, modelLimitQuery],
                         )

                         const filteredBlockedTree = useMemo(
                             () => filterModelTreeWithAliases(
                                 blockedModelTree,
                                 modelLimitQuery,
                                 aliasLabelsByModel,
                             ),
                             [aliasLabelsByModel, blockedModelTree, modelLimitQuery],
                         )

                         const hasModelLimitQuery = modelLimitQuery.trim().length > 0

                         const expandModelMatches = hasModelLimitQuery

                         const modelLimitBothPanelsEmpty = filteredAllowedTree.length ===
                                                           0 &&
                                                           filteredBlockedTree.length ===
                                                           0

                         const currentModelLimitTitle =
                                   modelLimitKey
                                   ?
                                   aliases[modelLimitKey]
                                   ?
                                   `${
                                       aliases[modelLimitKey]} · ${
                                       (
                                           CONFIG_SECRET_PLACEHOLDER.test(
                                               modelLimitKey) ?
                                           visualT(
                                               'api_keys.saved_key_hidden') :
                                           maskApiKey(
                                               modelLimitKey))}`
                                   :
                                   (CONFIG_SECRET_PLACEHOLDER.test(modelLimitKey) ?
                                    visualT('api_keys.saved_key_hidden') :
                                    maskApiKey(modelLimitKey))
                                   :
                                   ''

                         const currentPolicyTitle =
                                   policyKey
                                   ?
                                   aliases[policyKey]
                                   ?
                                   `${
                                       aliases[policyKey]} · ${
                                       CONFIG_SECRET_PLACEHOLDER.test(
                                           policyKey) ?
                                       visualT(
                                           'api_keys.saved_key_hidden') :
                                       maskApiKey(policyKey)}`
                                   :
                                   (CONFIG_SECRET_PLACEHOLDER.test(policyKey) ?
                                    visualT('api_keys.saved_key_hidden') :
                                    maskApiKey(policyKey))
                                   :
                                   ''

                         const modelLimitAllowedEmptyText = hasModelLimitQuery
                                                            ?
                                                            visualT(
                                                                (
                                                                    'api_keys.model_limit_' +
                                                                    'search_empty_allowed'
                                                                ),
                                                                {
                                                                    defaultValue: '允许列表中没有匹配模型',
                                                                },
                                                            )
                                                            :
                                                            modelCatalogLoading
                                                            ?
                                                            visualT(
                                                                (
                                                                    'api_keys.model_limit_' +
                                                                    'loading'
                                                                ),
                                                                {
                                                                    defaultValue: '模型列表加载中',
                                                                },
                                                            )
                                                            :
                                                            catalogModelNames.length === 0
                                                            ?
                                                            visualT(
                                                                (
                                                                    'api_keys.model_limit_' +
                                                                    'registry_empty'
                                                                ),
                                                                {
                                                                    defaultValue: (
                                                                        '模型列表未加载，请刷新后再配置模型限' +
                                                                        '制'
                                                                    ),
                                                                },
                                                            )
                                                            :
                                                            availableModelNames.length === 0
                                                            ?
                                                            visualT(
                                                                (
                                                                    'api_keys.model_limit_' +
                                                                    'global_empty'
                                                                ),
                                                                {
                                                                    defaultValue: (
                                                                        '当前没有可请求的模型，请检查模型管理' +
                                                                        '中的启用状态和运行支持'
                                                                    ),
                                                                },
                                                            )
                                                            :
                                                            visualT(
                                                                (
                                                                    'api_keys.model_limit_' +
                                                                    'allowed_empty'
                                                                ),
                                                                {
                                                                    defaultValue: (
                                                                        '当前密钥已限制所有模型，将无法发起任' +
                                                                        '何 API 请求'
                                                                    ),
                                                                },
                                                            )

                         const modelLimitAllowedEmptyVariant: 'neutral' | 'warning' = !hasModelLimitQuery &&
                                                                                      !modelCatalogLoading &&
                                                                                      catalogModelNames.length >
                                                                                      0 &&
                                                                                      availableModelNames.length >
                                                                                      0
                                                                                      ? 'warning'
                                                                                      : 'neutral'

                         const modelLimitPrimaryEmptyText = modelLimitBothPanelsEmpty &&
                                                            hasModelLimitQuery
                                                            ?
                                                            visualT(
                                                                (
                                                                    'api_keys.model_limit_' +
                                                                    'search_empty'
                                                                ),
                                                                {
                                                                    defaultValue: '没有匹配模型',
                                                                },
                                                            )
                                                            :
                                                            modelLimitAllowedEmptyText

                         const {
                                   currentItems: pagedKeys,
                                   currentPage,
                                   pageSize,
                                   totalPages,
                                   goToPage,
                                   setPageSize,
                               } = usePagination(filteredKeys, 20)

                         const validateAlias = useCallback(
                             (alias: string): string | null => {
                                 if (!alias) {
                                     return null
                                 }
                                 if (alias.length > 20) {
                                     return visualT('api_keys.alias_error_length')
                                 }
                                 if (!/^[a-zA-Z0-9_-]+$/.test(alias)) {
                                     return visualT('api_keys.alias_error_format')
                                 }
                                 return null
                             },
                             [visualT],
                         )

                         function generateSecureApiKey(alias?: string): string {
                             const random = generateTokenHex(32)
                             return alias ? `sk-${alias}-${random}` : `sk-${random}`
                         }

                         const openAddModal = () => {
                             setEditingApiKeyId(null)
                             setInputValue('')
                             setFormError('')
                             setApiKeyVisible(false)
                             setAliasValue('')
                             setAliasError('')
                             setModalOpen(true)
                         }

                         const openEditModal = (apiKeyId: string) => {
                             const editingIndex = renderApiKeyIds.findIndex((id) => id === apiKeyId)
                             const key          = apiKeys[editingIndex] ?? ''
                             setEditingApiKeyId(apiKeyId)
                             setInputValue(CONFIG_SECRET_PLACEHOLDER.test(key) ? '' : key)
                             setFormError('')
                             setApiKeyVisible(false)
                             setAliasValue(aliases[key] ?? '')
                             setAliasError('')
                             setModalOpen(true)
                         }

                         const openModelLimitModal = (apiKey: string) => {
                             const blockedModels = (modelRules[apiKey]?.blockedModels ?? [])
                                 .map((model) => model.trim())
                                 .filter(Boolean)
                             setModelCatalogRows([])
                             setModelCatalogLoaded(false)
                             setModelCatalogError('')
                             setModelLimitKey(apiKey)
                             setDraftBlockedModels(new Set(blockedModels))
                             setSelectedAllowed(new Set())
                             setSelectedBlocked(new Set())
                             setModelLimitQuery('')
                         }

                         const closeModelLimitModal = () => {
                             setModelLimitKey(null)
                             setDraftBlockedModels(new Set())
                             setSelectedAllowed(new Set())
                             setSelectedBlocked(new Set())
                             setModelLimitQuery('')
                         }

                         const saveModelLimitRules = () => {
                             if (!modelLimitKey || !modelLimitCatalogReady) {
                                 return
                             }
                             const blockedModels = uniqueSorted(draftBlockedModels)
                             const nextRules     = Object.assign(Object.create(null), modelRules)
                             const nextRule      = {
                                 ...EMPTY_API_KEY_MODEL_RULE,
                                 ...modelRules[modelLimitKey],
                                 blockedModels,
                             }
                             if (isApiKeyModelRuleEmpty(nextRule)) {
                                 delete nextRules[modelLimitKey]
                             } else {
                                 nextRules[modelLimitKey] = nextRule
                             }
                             onModelRulesChange(nextRules)
                             closeModelLimitModal()
                         }

                         const savePolicyRule = (rule: ApiKeyModelRule) => {
                             if (!policyKey) {
                                 return
                             }
                             const nextRules = Object.assign(Object.create(null), modelRules)
                             if (isApiKeyModelRuleEmpty(rule)) {
                                 delete nextRules[policyKey]
                             } else {
                                 nextRules[policyKey] = rule
                             }
                             onModelRulesChange(nextRules)
                             setPolicyKey(null)
                         }

                         const closeModal = () => {
                             setModalOpen(false)
                             setInputValue('')
                             setEditingApiKeyId(null)
                             setFormError('')
                             setApiKeyVisible(false)
                             setAliasValue('')
                             setAliasError('')
                             setSearchQuery('')
                         }

                         const updateApiKeys = (nextKeys: string[], nextAliasesText: string) => {
                             onChange(nextKeys.join('\n'), nextAliasesText)
                         }

                         const toggleTreeSelection = (
                             node: ModelTreeNode,
                             selected: Set<string>,
                             setSelected: (next: Set<string>) => void,
                         ) => {
                             const leaves      = modelLeaves(node)
                             const allSelected = leaves.length > 0 && leaves.every((model) => selected.has(model))
                             const next        = new Set(selected)
                             for (const model of leaves) {
                                 if (allSelected) {
                                     next.delete(model)
                                 } else {
                                     next.add(model)
                                 }
                             }
                             setSelected(next)
                         }

                         const moveAllowedToBlocked = (models: Iterable<string>) => {
                             const next = new Set(draftBlockedModels)
                             for (const model of models) {
                                 removeModelLimitMatches(next, model)
                                 next.add(model)
                             }
                             setDraftBlockedModels(next)
                             setSelectedAllowed(new Set())
                         }

                         const moveAllAllowedToBlocked = () => {
                             setDraftBlockedModels(new Set([...draftBlockedModels, ...availableModelNames]))
                             setSelectedAllowed(new Set())
                             setSelectedBlocked(new Set())
                         }

                         const moveBlockedToAllowed = (models: Iterable<string>) => {
                             const next = new Set(draftBlockedModels)
                             for (const model of models) {
                                 removeModelLimitMatches(next, model)
                             }
                             setDraftBlockedModels(next)
                             setSelectedBlocked(new Set())
                         }

                         const handleDelete = (apiKeyId: string) => {
                             if (aliasConfigError) {
                                 return
                             }
                             const index = renderApiKeyIds.findIndex((id) => id === apiKeyId)
                             if (index < 0) {
                                 return
                             }
                             const deletedKey = apiKeys[index]
                             const nextKeys   = apiKeys.filter((_, i) => i !== index)
                             const aliasDraft = aliasDocument.clone()
                             if (deletedKey && !nextKeys.includes(deletedKey)) {
                                 aliasDraft.deleteIn([deletedKey])
                             }
                             setApiKeyIds(renderApiKeyIds.filter((id) => id !== apiKeyId))
                             updateApiKeys(nextKeys, aliasDraft.toString().trimEnd())
                             if (deletedKey && !nextKeys.includes(deletedKey) && modelRules[deletedKey]) {
                                 const nextRules = Object.assign(Object.create(null), modelRules)
                                 delete nextRules[deletedKey]
                                 onModelRulesChange(nextRules)
                             }
                         }

                         const handleSave = () => {
                             if (aliasConfigError) {
                                 setAliasError(aliasConfigError)
                                 return
                             }
                             const editingIndex = editingApiKeyId ?
                                                  renderApiKeyIds.findIndex((id) => id === editingApiKeyId) :
                                                  -1
                             const oldKey       = editingIndex >= 0 ? apiKeys[editingIndex] : undefined
                             const trimmed      = inputValue.trim() ||
                                                  (oldKey && CONFIG_SECRET_PLACEHOLDER.test(oldKey) ? oldKey : '')
                             const trimmedAlias = aliasValue.trim()

                             if (!trimmed) {
                                 setFormError(visualT('api_keys.error_empty'))
                                 return
                             }
                             if (!isValidApiKey(trimmed)) {
                                 setFormError(
                                     trimmed.length < 8
                                     ? visualT('api_keys.error_too_short')
                                     : visualT('api_keys.error_invalid'),
                                 )
                                 return
                             }

                             // 验证别名格式
                             const aliasFormatError = validateAlias(trimmedAlias)
                             if (aliasFormatError) {
                                 setAliasError(aliasFormatError)
                                 return
                             }

                             // 检查别名是否与其他 key 重复
                             if (trimmedAlias) {
                                 const editingIndex = editingApiKeyId ?
                                                      renderApiKeyIds.findIndex((id) => id === editingApiKeyId) :
                                                      -1
                                 const currentKey   = editingIndex >= 0 ? apiKeys[editingIndex] : undefined
                                 const duplicate    = Object.entries(aliases).some(
                                     ([key, alias]) => alias ===
                                                       trimmedAlias &&
                                                       key !==
                                                       currentKey &&
                                                       key !==
                                                       trimmed,
                                 )
                                 if (duplicate) {
                                     setAliasError(visualT('api_keys.alias_error_duplicate'))
                                     return
                                 }
                             }

                             if (editingApiKeyId !== null && !oldKey) {
                                 setFormError(t('config_management.config_changed'))
                                 return
                             }
                             if (trimmed !== oldKey && apiKeys.includes(trimmed)) {
                                 setFormError(visualT('api_keys.error_duplicate'))
                                 return
                             }
                             const nextKeys   =
                                       editingApiKeyId === null
                                       ? [...apiKeys, trimmed]
                                       : apiKeys.map((key, idx) => (idx === editingIndex ? trimmed : key))
                             const aliasDraft = aliasDocument.clone()
                             if (trimmedAlias) {
                                 aliasDraft.setIn([trimmed], trimmedAlias)
                             } else {
                                 aliasDraft.deleteIn([trimmed])
                             }
                             if (oldKey && oldKey !== trimmed && !nextKeys.includes(oldKey)) {
                                 aliasDraft.deleteIn([oldKey])
                             }
                             if (editingApiKeyId === null) {
                                 setApiKeyIds([...renderApiKeyIds, makeClientId()])
                             }
                             updateApiKeys(nextKeys, aliasDraft.toString().trimEnd())
                             if (oldKey && oldKey !== trimmed && modelRules[oldKey]) {
                                 const nextRules = { ...modelRules, [trimmed]: modelRules[oldKey] }
                                 if (!nextKeys.includes(oldKey)) {
                                     delete nextRules[oldKey]
                                 }
                                 onModelRulesChange(nextRules)
                             }
                             closeModal()
                         }

                         const handleCopy = async (apiKey: string) => {
                             const copied = await copyToClipboard(apiKey)
                             showNotification(
                                 t(copied ? 'notification.link_copied' : 'notification.copy_failed'),
                                 copied ? 'success' : 'error',
                             )
                         }

                         const handleGenerate = () => {
                             const trimmedAlias = aliasValue.trim()
                             setInputValue(generateSecureApiKey(trimmedAlias || undefined))
                             setFormError('')
                         }

                         return (
                             <div className='form-group' style={{ marginBottom: 0 }}>
                                 <div className={styles.blockHeaderRow}>
                                     <label style={{ margin: 0 }}>{visualT('api_keys.label')}</label>
                                     <Button size='sm' onClick={openAddModal}
                                             disabled={disabled || Boolean(aliasConfigError)}>
                                         {visualT('api_keys.add')}
                                     </Button>
                                 </div>
                                 {aliasConfigError && <div role='alert'>{aliasConfigError}</div>}

                                 {showSearch && (
                                     <Input
                                         placeholder={visualT('api_keys.search_placeholder')}
                                         value={searchQuery}
                                         onChange={(e) => setSearchQuery(e.target.value)}
                                     />
                                 )}

                                 {apiKeys.length === 0 ? (
                                     <div className={styles.emptyState}>{visualT('api_keys.empty')}</div>
                                 ) : (
                                      <div className='item-list' style={{ marginTop: 4 }}>
                                          {pagedKeys.map(
                                              (item) => {
                                                  const redacted = CONFIG_SECRET_PLACEHOLDER.test(item.key)
                                                  return (
                                                      <div key={renderApiKeyIds[item.index] ??
                                                                `${item.key}-${item.index}`}
                                                           className='item-row'>
                                                          <div className='item-meta'>
                                                              <div className='pill'>#{item.index + 1}</div>
                                                              <div className='item-title'>
                                                                  {highlightText(
                                                                      aliases[item.key] || keyLabel,
                                                                      searchQuery,
                                                                  )}
                                                              </div>
                                                              <div className='item-subtitle'>
                                                                  {highlightText(
                                                                      redacted ? hiddenKeyLabel : maskApiKey(item.key),
                                                                      searchQuery,
                                                                  )}
                                                              </div>
                                                              <div className={styles.apiKeyModelLimitSummary}>
                                                                  {modelRules[item.key]?.blockedModels?.length
                                                                   ?
                                                                   visualT('api_keys.model_limit_blocked_summary', {
                                                                       count: (
                                                                           modelRules[
                                                                               item.key
                                                                               ]?.blockedModels.length
                                                                       ),
                                                                       defaultValue: '模型访问：已禁止 {{count}} 个模型',
                                                                   })
                                                                   :
                                                                   visualT('api_keys.model_limit_all_allowed', {
                                                                       defaultValue: '模型访问：全部允许',
                                                                   })}
                                                              </div>
                                                              <div className={styles.apiKeyPolicySummary}>
                                                                  {isApiKeyPolicyConfigured(modelRules[item.key])
                                                                   ? visualT(
                                                                          'api_keys.policy_summary',
                                                                          {
                                                                              profile: (
                                                                                  modelRules[
                                                                                      item.key
                                                                                      ]?.policyProfile ||
                                                                                  visualT(
                                                                                      (
                                                                                          'api_keys.' +
                                                                                          'policy_' +
                                                                                          'profile_' +
                                                                                          'default'
                                                                                      ),
                                                                                  )
                                                                              ),
                                                                              ttl: (
                                                                                  modelRules[
                                                                                      item.key
                                                                                      ]?.reservationTtl ||
                                                                                  visualT(
                                                                                      (
                                                                                          'api_keys.' +
                                                                                          'policy_ttl_' +
                                                                                          'default'
                                                                                      ))
                                                                              ),
                                                                              providers: (
                                                                                  modelRules[
                                                                                      item.key
                                                                                      ]?.providers.length ??
                                                                                  0
                                                                              ),
                                                                              models: (
                                                                                  modelRules[
                                                                                      item.key
                                                                                      ]?.canonicalModels.length ??
                                                                                  0
                                                                              ),
                                                                              mappings: (
                                                                                  Object.keys(
                                                                                      modelRules[
                                                                                          item.key
                                                                                          ]?.modelMappings ??
                                                                                      {},
                                                                                  ).length
                                                                              ),
                                                                              limits: (
                                                                                  modelRules[
                                                                                      item.key
                                                                                      ]?.limits.length ??
                                                                                  0
                                                                              ),
                                                                              defaultValue:
                                                                                  (
                                                                                      '策略：{{profile}} · ' +
                                                                                      'TTL {{ttl}} · 供应商 ' +
                                                                                      '{{providers}} · ' +
                                                                                      '模型 {{models}} · ' +
                                                                                      '映射 {{mappings}} · ' +
                                                                                      '额度窗口 {{limits}}'
                                                                                  ),
                                                                          },
                                                                      )
                                                                   : visualT('api_keys.policy_unconfigured', {
                                                                          defaultValue: '额度策略：未配置',
                                                                      })}
                                                              </div>
                                                          </div>
                                                          <div className='item-actions'>
                                                              {!redacted && <Button
                                                                  variant='secondary'
                                                                  size='sm'
                                                                  onClick={() => handleCopy(item.key)}
                                                                  disabled={disabled}
                                                              >
                                                                  {t('common.copy')}
                                                              </Button>}
                                                              <Button
                                                                  variant='secondary'
                                                                  size='sm'
                                                                  onClick={() => (
                                                                      openEditModal(renderApiKeyIds[item.index] ??
                                                                                    '')
                                                                  )}
                                                                  disabled={disabled || Boolean(aliasConfigError)}
                                                              >
                                                                  {visualT('common.edit')}
                                                              </Button>
                                                              <Button
                                                                  variant='secondary'
                                                                  size='sm'
                                                                  onClick={() => openModelLimitModal(item.key)}
                                                                  disabled={disabled}
                                                              >
                                                                  {visualT('api_keys.model_limit_button', {
                                                                      defaultValue: '模型限制',
                                                                  })}
                                                              </Button>
                                                              <Button
                                                                  variant='secondary'
                                                                  size='sm'
                                                                  onClick={() => setPolicyKey(item.key)}
                                                                  disabled={disabled}
                                                              >
                                                                  {visualT('api_keys.policy_button')}
                                                              </Button>
                                                              <Button
                                                                  variant='danger'
                                                                  size='sm'
                                                                  onClick={() => {
                                                                      const id         = renderApiKeyIds[item.index] ??
                                                                                         ''
                                                                      const alias      = aliases[item.key]
                                                                      const displayKey = redacted ?
                                                                                         visualT(
                                                                                             (
                                                                                                 'api_keys.' +
                                                                                                 'saved_key_' +
                                                                                                 'hidden'
                                                                                             ),
                                                                                         ) :
                                                                                         maskApiKey(item.key)
                                                                      const display    = alias ?
                                                                                         `${alias} (${displayKey})` :
                                                                                         displayKey
                                                                      useNotificationStore
                                                                          .getState()
                                                                          .showConfirmation(
                                                                              {
                                                                                  title: visualT(
                                                                                      'api_keys.delete_title',
                                                                                      {
                                                                                          defaultValue: (
                                                                                              'Delete API ' +
                                                                                              'key'
                                                                                          ),
                                                                                      },
                                                                                  ),
                                                                                  message: (
                                                                                      visualT(
                                                                                          (
                                                                                              'api_keys.delete_' +
                                                                                              'confirm'
                                                                                          ),
                                                                                          {
                                                                                              key: display,
                                                                                              defaultValue: (
                                                                                                  `Delete API key "${
                                                                                                      display
                                                                                                  }"?`
                                                                                              ),
                                                                                          },
                                                                                      )
                                                                                  ),
                                                                                  variant: 'danger',
                                                                                  confirmText: visualT(
                                                                                      'common.delete'),
                                                                                  onConfirm: () => handleDelete(
                                                                                      id),
                                                                              },
                                                                          )
                                                                  }}
                                                                  disabled={disabled || Boolean(aliasConfigError)}
                                                              >
                                                                  {visualT('common.delete')}
                                                              </Button>
                                                          </div>
                                                      </div>
                                                  )
                                              },
                                          )}
                                      </div>
                                  )}

                                 {totalPages > 1 && (
                                     <Pagination
                                         total={filteredKeys.length}
                                         page={currentPage}
                                         pageSize={pageSize}
                                         onPageChange={goToPage}
                                         onPageSizeChange={setPageSize}
                                     />
                                 )}

                                 <div className='hint'>
                                     {visualT('api_keys.hint')}
                                     {apiKeys.some((key) => CONFIG_SECRET_PLACEHOLDER.test(key)) && (
                                         <div>{visualT('api_keys.saved_key_hint')}</div>
                                     )}
                                 </div>

                                 <Modal
                                     open={modalOpen}
                                     onClose={closeModal}
                                     title={
                                         editingApiKeyId !== null
                                         ? visualT('api_keys.edit_title')
                                         : visualT('api_keys.add_title')
                                     }
                                     footer={
                                         <>
                                             <Button variant='secondary' onClick={closeModal}
                                                     disabled={disabled || Boolean(aliasConfigError)}>
                                                 {visualT('common.cancel')}
                                             </Button>
                                             <Button onClick={handleSave}
                                                     disabled={disabled || Boolean(aliasConfigError)}>
                                                 {editingApiKeyId !== null
                                                  ? visualT('common.update')
                                                  : visualT('common.add')}
                                             </Button>
                                         </>
                                     }
                                 >
                                     <div className='form-group'>
                                         <label htmlFor={aliasInputId}>{visualT('api_keys.alias_label')}</label>
                                         <input
                                             id={aliasInputId}
                                             className='input'
                                             placeholder={visualT('api_keys.alias_placeholder')}
                                             value={aliasValue}
                                             onChange={(e) => {
                                                 setAliasValue(e.target.value)
                                                 setAliasError('')
                                             }}
                                             disabled={disabled || Boolean(aliasConfigError)}
                                             aria-describedby={aliasError ?
                                                               `${aliasErrorId} ${aliasHintId}` :
                                                               aliasHintId}
                                             aria-invalid={Boolean(aliasError)}
                                         />
                                         <div id={aliasHintId} className='hint'>
                                             {visualT('api_keys.alias_hint')}
                                         </div>
                                         {aliasError && (
                                             <div id={aliasErrorId} className='error-box'>
                                                 {aliasError}
                                             </div>
                                         )}
                                     </div>

                                     <div className='form-group'>
                                         <label htmlFor={apiKeyInputId}>{visualT('api_keys.input_label')}</label>
                                         <div className={styles.apiKeyModalInputRow}>
                                             <div className={styles.apiKeyModalSecretInput}>
                                                 <input
                                                     id={apiKeyInputId}
                                                     className='input'
                                                     type={apiKeyVisible ? 'text' : 'password'}
                                                     placeholder={visualT(editingSavedKey ?
                                                                          'api_keys.saved_key_keep' :
                                                                          'api_keys.input_placeholder')}
                                                     value={inputValue}
                                                     onChange={(e) => setInputValue(e.target.value)}
                                                     disabled={disabled || Boolean(aliasConfigError)}
                                                     aria-describedby={`${apiKeyStrengthId} ${apiKeyHintId}${
                                                         formError ? ` ${apiKeyErrorId}` : ''
                                                     }`}
                                                     aria-invalid={Boolean(formError)}
                                                     autoComplete='new-password'
                                                     spellCheck={false}
                                                     autoCapitalize='none'
                                                     autoCorrect='off'
                                                 />
                                                 <button
                                                     type='button'
                                                     className={styles.apiKeyModalVisibilityButton}
                                                     onClick={() => setApiKeyVisible((value) => !value)}
                                                     disabled={disabled || Boolean(aliasConfigError)}
                                                     aria-label={
                                                         apiKeyVisible
                                                         ? t('login.hide_key', { defaultValue: 'Hide key' })
                                                         : t('login.show_key', { defaultValue: 'Show key' })
                                                     }
                                                 >
                                                     {apiKeyVisible ?
                                                      <IconEyeOff size={16} /> :
                                                      <IconEye size={16} />}
                                                 </button>
                                             </div>
                                             <Button
                                                 type='button'
                                                 variant='secondary'
                                                 size='sm'
                                                 onClick={handleGenerate}
                                                 disabled={disabled || Boolean(aliasConfigError)}
                                             >
                                                 {visualT('api_keys.generate')}
                                             </Button>
                                         </div>
                                         <ApiKeyStrengthMeter id={apiKeyStrengthId} value={inputValue} />
                                         <div id={apiKeyHintId} className='hint'>
                                             {visualT(editingSavedKey ?
                                                      'api_keys.saved_key_keep' :
                                                      'api_keys.input_hint')}
                                         </div>
                                         {formError && (
                                             <div id={apiKeyErrorId} className='error-box'>
                                                 {formError}
                                             </div>
                                         )}
                                     </div>
                                 </Modal>

                                 <Modal
                                     open={modelLimitKey !== null}
                                     onClose={closeModelLimitModal}
                                     width='min(1180px, calc(100vw - 48px))'
                                     title={visualT('api_keys.model_limit_title', {
                                         defaultValue: '模型访问限制',
                                     })}
                                     footer={
                                         <>
                                             <Button variant='secondary' onClick={closeModelLimitModal}
                                                     disabled={disabled}>
                                                 {visualT('common.cancel')}
                                             </Button>
                                             <Button onClick={saveModelLimitRules}
                                                     disabled={disabled || !modelLimitCatalogReady}>
                                                 {visualT('common.update')}
                                             </Button>
                                         </>
                                     }
                                 >
                                     <div className={styles.modelLimitModal}>
                                         <div className={styles.modelLimitTarget}>{currentModelLimitTitle}</div>
                                         <div className={styles.modelLimitHint}>
                                             {visualT('api_keys.model_limit_hint', {
                                                 defaultValue: '默认允许全部模型，系统新增模型也会默认允许；移入右侧后该 key 将无法访问',
                                             })}
                                         </div>
                                         {unavailableModelNames.length > 0 ? (
                                             <div className={styles.modelLimitUnavailable}>
                                                 {getModelLimitUnavailableSummary(t, unavailableModelNames)}
                                             </div>
                                         ) : null}
                                         {modelCatalogError ? (
                                             <div className='error-box'>
                                                 {visualT('api_keys.model_catalog_load_failed', {
                                                     error: modelCatalogError,
                                                     defaultValue: `模型目录加载失败：${modelCatalogError}`,
                                                 })}
                                             </div>
                                         ) : null}
                                         <Input
                                             placeholder={visualT('api_keys.model_limit_search', {
                                                 defaultValue: '搜索模型或供应商',
                                             })}
                                             value={modelLimitQuery}
                                             onChange={(event) => setModelLimitQuery(event.target.value)}
                                         />
                                         <div className={styles.modelLimitTransfer}>
                                             <ModelTreePanel
                                                 title={visualT('api_keys.model_limit_allowed', {
                                                     defaultValue: '允许访问（默认）',
                                                 })}
                                                 nodes={filteredAllowedTree}
                                                 selected={selectedAllowed}
                                                 onToggle={(node) => toggleTreeSelection(
                                                     node,
                                                     selectedAllowed,
                                                     setSelectedAllowed,
                                                 )}
                                                 onMoveModel={(model) => moveAllowedToBlocked([model])}
                                                 emptyText={modelLimitPrimaryEmptyText}
                                                 emptyVariant={modelLimitAllowedEmptyVariant}
                                                 expandMatches={expandModelMatches}
                                                 aliasLabelsByModel={aliasLabelsByModel}
                                             />
                                             <div className={styles.modelLimitActions}>
                                                 <Button
                                                     type='button'
                                                     variant='secondary'
                                                     size='sm'
                                                     onClick={() => moveAllowedToBlocked(selectedAllowed)}
                                                     disabled={selectedAllowed.size === 0 || disabled}
                                                 >
                                <span className={styles.modelLimitActionContent}>
                                    {visualT('api_keys.model_limit_move_blocked', {
                                        defaultValue: '移到禁止',
                                    })}
                                    <IconChevronRight size={14} />
                                </span>
                                                 </Button>
                                                 <Button
                                                     type='button'
                                                     variant='secondary'
                                                     size='sm'
                                                     onClick={() => moveBlockedToAllowed(selectedBlocked)}
                                                     disabled={selectedBlocked.size === 0 || disabled}
                                                 >
                                <span className={styles.modelLimitActionContent}>
                                    <IconChevronLeft size={14} />
                                    {visualT('api_keys.model_limit_move_allowed', {
                                        defaultValue: '恢复允许',
                                    })}
                                </span>
                                                 </Button>
                                                 <Button
                                                     type='button'
                                                     variant='ghost'
                                                     size='sm'
                                                     onClick={moveAllAllowedToBlocked}
                                                     disabled={availableModelNames.length ===
                                                               0 ||
                                                               availableModelsAllBlocked ||
                                                               disabled}
                                                 >
                                <span className={styles.modelLimitActionContent}>
                                    {visualT('api_keys.model_limit_block_all', {
                                        defaultValue: '全部禁止',
                                    })}
                                    <IconChevronRight size={14} />
                                </span>
                                                 </Button>
                                                 <Button
                                                     type='button'
                                                     variant='ghost'
                                                     size='sm'
                                                     onClick={() => {
                                                         const next = new Set(draftBlockedModels)
                                                         for (const model of availableModelNames) {
                                                             removeModelLimitMatches(next, model)
                                                         }
                                                         setDraftBlockedModels(next)
                                                         setSelectedAllowed(new Set())
                                                         setSelectedBlocked(new Set())
                                                     }}
                                                     disabled={!hasVisibleBlockedModels || disabled}
                                                 >
                                <span className={styles.modelLimitActionContent}>
                                    <IconChevronLeft size={14} />
                                    {visualT('api_keys.model_limit_allow_all', {
                                        defaultValue: '全部允许',
                                    })}
                                </span>
                                                 </Button>
                                             </div>
                                             <ModelTreePanel
                                                 title={visualT('api_keys.model_limit_blocked', {
                                                     defaultValue: '禁止访问（黑名单）',
                                                 })}
                                                 nodes={filteredBlockedTree}
                                                 selected={selectedBlocked}
                                                 onToggle={(node) => toggleTreeSelection(
                                                     node,
                                                     selectedBlocked,
                                                     setSelectedBlocked,
                                                 )}
                                                 onMoveModel={(model) => moveBlockedToAllowed([model])}
                                                 emptyText={
                                                     hasModelLimitQuery
                                                     ? visualT('api_keys.model_limit_search_empty_blocked', {
                                                         defaultValue: '黑名单中没有匹配模型',
                                                     })
                                                     : visualT('api_keys.model_limit_blocked_empty', {
                                                         defaultValue: '未限制任何模型，从左侧移入后禁止访问',
                                                     })
                                                 }
                                                 expandMatches={expandModelMatches}
                                                 showEmptyState={!modelLimitBothPanelsEmpty}
                                                 aliasLabelsByModel={aliasLabelsByModel}
                                             />
                                         </div>
                                     </div>
                                 </Modal>

                                 {policyKey ? (
                                     <ApiKeyPolicyEditor
                                         key={policyKey}
                                         target={currentPolicyTitle}
                                         rule={modelRules[policyKey]}
                                         disabled={disabled}
                                         onClose={() => setPolicyKey(null)}
                                         onSave={savePolicyRule}
                                     />
                                 ) : null}
                             </div>
                         )
                     })

export const StringListEditor = memo(function StringListEditor({
                                                                   value,
                                                                   disabled,
                                                                   placeholder,
                                                                   inputAriaLabel,
                                                                   onChange,
                                                               }: {
    value: string[]
    disabled?: boolean
    placeholder?: string
    inputAriaLabel?: string
    onChange: (next: string[]) => void
}) {
    const { t }                 = useTranslation()
    const items                 = value.length ? value : []
    const [itemIds, setItemIds] = useState(() => items.map(() => makeClientId()))
    const renderItemIds         = useMemo(() => {
        if (itemIds.length === items.length) {
            return itemIds
        }
        if (itemIds.length > items.length) {
            return itemIds.slice(0, items.length)
        }
        return [...itemIds, ...Array.from({ length: items.length - itemIds.length }, () => makeClientId())]
    }, [itemIds, items.length])

    const updateItem = (index: number, nextValue: string) =>
        onChange(items.map((item, i) => (i === index ? nextValue : item)))
    const addItem    = () => {
        setItemIds([...renderItemIds, makeClientId()])
        onChange([...items, ''])
    }
    const removeItem = (index: number) => {
        setItemIds(renderItemIds.filter((_, i) => i !== index))
        onChange(items.filter((_, i) => i !== index))
    }

    return (
        <div className={styles.stringList}>
            {items.map((item, index) => (
                <div key={renderItemIds[index] ?? `item-${index}`} className={styles.stringListRow}>
                    <input
                        className='input'
                        placeholder={placeholder}
                        aria-label={inputAriaLabel ?? placeholder}
                        value={item}
                        onChange={(e) => updateItem(index, e.target.value)}
                        disabled={disabled}
                        style={{ flex: 1 }}
                    />
                    <Button variant='ghost' size='sm' onClick={() => removeItem(index)} disabled={disabled}>
                        {t('config_management.visual.common.delete')}
                    </Button>
                </div>
            ))}
            <div className={styles.actionRow}>
                <Button variant='secondary' size='sm' onClick={addItem} disabled={disabled}>
                    {t('config_management.visual.common.add')}
                </Button>
            </div>
        </div>
    )
})

export const CodexLiveICEServersEditor = memo(function CodexLiveICEServersEditor({
                                                                                     value,
                                                                                     disabled,
                                                                                     error,
                                                                                     onChange,
                                                                                 }: {
    value: CodexLiveICEServerDraft[]
    disabled?: boolean
    error?: string
    onChange: (next: CodexLiveICEServerDraft[]) => void
}) {
    const { t }        = useTranslation()
    const id           = useId()
    const errorId      = `${id}-error`
    const label        = (key: string, fallback: string, index?: number) =>
        t(`config_management.visual.sections.advanced.${key}`, { defaultValue: fallback, index })
    const update       = (rowId: string, patch: Partial<CodexLiveICEServerDraft>) =>
        onChange(value.map((row) => row.id === rowId ? { ...row, ...patch } : row))
    const cannotRemove = (index: number) => value.slice(index + 1).some((row) =>
                                                                            (row.usernameConfigured &&
                                                                             !row.usernameEdited) ||
                                                                            (row.credentialConfigured &&
                                                                             !row.credentialEdited))

    return (
        <div role='group' aria-label={label('ice_servers', 'ICE servers')}
             aria-describedby={error ? errorId : undefined} className={styles.storeAuthEditor}>
            {value.map((row, index) => (
                <div key={row.id} role='group' aria-label={label('ice_server', 'ICE server {{index}}', index + 1)}
                     className={styles.storeAuthRule}>
                    <div className={styles.storeAuthRuleHeader}>
                        <strong>{label('ice_server', 'ICE server {{index}}', index + 1)}</strong>
                        <Button type='button' variant='ghost' size='sm'
                                disabled={disabled || cannotRemove(index)}
                                aria-label={label('ice_remove', 'Remove ICE server {{index}}', index + 1)}
                                onClick={() => onChange(value.filter((server) => server.id !== row.id))}>
                            {t('config_management.visual.common.delete')}
                        </Button>
                    </div>
                    <div className={styles.storeAuthGrid}>
                        <label className={`${styles.storeAuthField} ${styles.iceUrlsField}`}>
                            <span>{label('ice_urls', 'STUN/TURN URLs, one per line')}</span>
                            <textarea className={`input ${styles.yamlTextArea}`} rows={3} value={row.urlsText}
                                      disabled={disabled} spellCheck={false}
                                      aria-invalid={Boolean(error)} aria-describedby={error ? errorId : undefined}
                                      onChange={(event) => update(row.id, { urlsText: event.target.value })} />
                        </label>
                        <label className={styles.storeAuthField}>
                            <span>{label('ice_username', 'TURN username')}</span>
                            <input className='input' value={row.username} disabled={disabled}
                                   autoComplete='off' aria-describedby={error ? errorId : undefined}
                                   placeholder={row.usernameConfigured && !row.usernameEdited
                                                ? label('ice_username_saved', 'Saved username (unchanged)') : undefined}
                                   onChange={(event) => update(row.id, {
                                       username: event.target.value, usernameEdited: true,
                                   })} />
                        </label>
                        <label className={styles.storeAuthField}>
                            <span>{label('ice_credential', 'TURN credential')}</span>
                            <input className='input' type='password' value={row.credential} disabled={disabled}
                                   autoComplete='new-password' aria-describedby={error ? errorId : undefined}
                                   placeholder={row.credentialConfigured && !row.credentialEdited
                                                ?
                                                label('ice_credential_saved', 'Saved credential (unchanged)') :
                                                undefined}
                                   onChange={(event) => update(row.id, {
                                       credential: event.target.value, credentialEdited: true,
                                   })} />
                        </label>
                    </div>
                    {cannotRemove(index) ? (
                        <div role='note' className={styles.storeAuthEmpty}>
                            {label(
                                'ice_remove_blocked',
                                'Replace saved usernames and credentials in later servers before removing this row',
                            )}
                        </div>
                    ) : null}
                    {row.usernameConfigured ? (
                        <Button type='button' variant='ghost' size='sm' disabled={disabled}
                                onClick={() => update(row.id, row.usernameEdited
                                                              ? { username: '', usernameEdited: false }
                                                              : { username: '', usernameEdited: true })}>
                            {row.usernameEdited
                             ? label('ice_keep_username', 'Keep saved username')
                             : label('ice_clear_username', 'Clear saved username')}
                        </Button>
                    ) : null}
                    {row.credentialConfigured ? (
                        <Button type='button' variant='ghost' size='sm' disabled={disabled}
                                onClick={() => update(row.id, row.credentialEdited
                                                              ? { credential: '', credentialEdited: false }
                                                              : { credential: '', credentialEdited: true })}>
                            {row.credentialEdited
                             ? label('ice_keep_credential', 'Keep saved credential')
                             : label('ice_clear_credential', 'Clear saved credential')}
                        </Button>
                    ) : null}
                </div>
            ))}
            {error ? <div id={errorId} className='error-box'>{error}</div> : null}
            <div className={styles.actionRow}>
                <Button type='button' variant='secondary' size='sm' disabled={disabled}
                        onClick={() => onChange([
                                                    ...value, {
                                id: makeClientId(), urlsText: '', username: '', credential: '',
                                usernameConfigured: false, usernameEdited: false,
                                credentialConfigured: false, credentialEdited: false,
                            },
                                                ])}>
                    {label('ice_add', 'Add ICE server')}
                </Button>
            </div>
        </div>
    )
})

const PLUGIN_STORE_AUTH_TYPE_OPTIONS: Array<{ value: PluginStoreAuthType; labelKey: string; defaultLabel: string }> = [
    {
        value: 'bearer',
        labelKey: 'config_management.visual.sections.system.store_auth_type_bearer',
        defaultLabel: 'Bearer',
    },
    {
        value: 'github-token',
        labelKey: 'config_management.visual.sections.system.store_auth_type_github_token',
        defaultLabel: 'GitHub Token',
    },
    {
        value: 'basic',
        labelKey: 'config_management.visual.sections.system.store_auth_type_basic',
        defaultLabel: 'Basic',
    },
    {
        value: 'header',
        labelKey: 'config_management.visual.sections.system.store_auth_type_header',
        defaultLabel: 'Custom Header',
    },
    {
        value: 'none',
        labelKey: 'config_management.visual.sections.system.store_auth_type_none',
        defaultLabel: 'None',
    },
]

const PLUGIN_STORE_AUTH_APPLY_TO_OPTIONS: Array<{
    value: PluginStoreAuthApplyTo
    labelKey: string
    defaultLabel: string
}> = [
    {
        value: 'registry',
        labelKey: 'config_management.visual.sections.system.store_auth_apply_registry',
        defaultLabel: 'Registry',
    },
    {
        value: 'metadata',
        labelKey: 'config_management.visual.sections.system.store_auth_apply_metadata',
        defaultLabel: 'Metadata',
    },
    {
        value: 'artifact',
        labelKey: 'config_management.visual.sections.system.store_auth_apply_artifact',
        defaultLabel: 'Artifact',
    },
]

const createPluginStoreAuthRule = (): PluginStoreAuthRule => ({
    id: makeClientId(),
    match: '',
    applyTo: [],
    type: 'bearer',
    tokenEnv: '',
    usernameEnv: '',
    passwordEnv: '',
    headerName: '',
    headerValueEnv: '',
    allowInsecure: false,
})

export const PluginStoreAuthEditor = memo(function PluginStoreAuthEditor({
                                                                             value,
                                                                             baseline,
                                                                             disabled,
                                                                             onChange,
                                                                         }: {
    value: PluginStoreAuthRule[]
    baseline?: PluginStoreAuthRule[]
    disabled?: boolean
    onChange: (next: PluginStoreAuthRule[]) => void
}) {
    const { t } = useTranslation()

    const updateRule    = (id: string, patch: Partial<PluginStoreAuthRule>) => {
        onChange(value.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)))
    }
    const addRule       = () => onChange([...value, createPluginStoreAuthRule()])
    const removeRule    = (id: string) => onChange(value.filter((rule) => rule.id !== id))
    const toggleApplyTo = (rule: PluginStoreAuthRule, kind: PluginStoreAuthApplyTo) => {
        const nextApplyTo = rule.applyTo.includes(kind)
                            ? rule.applyTo.filter((item) => item !== kind)
                            : [...rule.applyTo, kind]
        updateRule(rule.id, { applyTo: nextApplyTo })
    }

    return (
        <div className={styles.storeAuthEditor}>
            {value.length === 0 ? (
                <p className={styles.storeAuthEmpty}>
                    {t('config_management.visual.sections.system.store_auth_empty', {
                        defaultValue: 'No auth rules configured. Public plugin sources do not need one.',
                    })}
                </p>
            ) : null}
            {value.map((rule) => {
                const usesToken  = rule.type === 'bearer' || rule.type === 'github-token'
                const usesBasic  = rule.type === 'basic'
                const usesHeader = rule.type === 'header'
                return (
                    <div key={rule.id} className={styles.storeAuthRule}>
                        <div className={styles.storeAuthRuleHeader}>
                            <strong>
                                {rule.match || t('config_management.visual.sections.system.store_auth_rule', {
                                    defaultValue: 'Auth rule',
                                })}
                            </strong>
                            <Button
                                variant='ghost'
                                size='sm'
                                onClick={() => removeRule(rule.id)}
                                disabled={disabled}
                            >
                                {t('config_management.visual.common.delete')}
                            </Button>
                        </div>
                        <div className={styles.storeAuthGrid}>
                            <Input
                                label={t('config_management.visual.sections.system.store_auth_match', {
                                    defaultValue: 'Match URL prefix',
                                })}
                                value={rule.match}
                                placeholder='https://api.github.com/repos/owner/repo/releases/'
                                disabled={disabled}
                                required
                                error={isPluginStoreAuthMatchMissing(rule, baseline?.find(({ id }) => id === rule.id))
                                       ? t('config_management.visual.validation.store_auth_match_required', {
                                        defaultValue: 'Enter a URL prefix or delete the rule.',
                                    }) : undefined}
                                onChange={(event) => updateRule(rule.id, { match: event.target.value })}
                            />
                            <label className={styles.storeAuthField}>
                                <span>{t('config_management.visual.sections.system.store_auth_type', {
                                    defaultValue: 'Auth type',
                                })}</span>
                                <Select
                                    value={rule.type}
                                    options={PLUGIN_STORE_AUTH_TYPE_OPTIONS.map((option) => ({
                                        value: option.value,
                                        label: t(option.labelKey, { defaultValue: option.defaultLabel }),
                                    }))}
                                    disabled={disabled}
                                    onChange={(type) => updateRule(rule.id, { type: type as PluginStoreAuthType })}
                                />
                            </label>
                        </div>

                        <div className={styles.storeAuthApplyTo}>
                            <span>{t('config_management.visual.sections.system.store_auth_apply_to', {
                                defaultValue: 'Apply to',
                            })}</span>
                            <div className={styles.storeAuthCheckboxes}>
                                {PLUGIN_STORE_AUTH_APPLY_TO_OPTIONS.map((option) => (
                                    <label key={option.value} className={styles.storeAuthCheckbox}>
                                        <input
                                            type='checkbox'
                                            checked={rule.applyTo.includes(option.value)}
                                            disabled={disabled}
                                            onChange={() => toggleApplyTo(rule, option.value)}
                                        />
                                        <span>{t(option.labelKey, { defaultValue: option.defaultLabel })}</span>
                                    </label>
                                ))}
                            </div>
                            <small>
                                {t('config_management.visual.sections.system.store_auth_apply_to_hint', {
                                    defaultValue: 'When empty, the rule applies to all plugin store request types.',
                                })}
                            </small>
                        </div>

                        {usesToken ? (
                            <label className={styles.storeAuthField}>
                                <span>{t('config_management.visual.sections.system.store_auth_token_env', {
                                    defaultValue: 'Token environment variable',
                                })}</span>
                                <input
                                    className='input'
                                    value={rule.tokenEnv}
                                    placeholder='CPA_PLUGIN_STORE_TOKEN'
                                    disabled={disabled}
                                    onChange={(event) => updateRule(rule.id, { tokenEnv: event.target.value })}
                                />
                            </label>
                        ) : null}

                        {usesBasic ? (
                            <div className={styles.storeAuthGrid}>
                                <label className={styles.storeAuthField}>
                                    <span>{t('config_management.visual.sections.system.store_auth_username_env', {
                                        defaultValue: 'Username environment variable',
                                    })}</span>
                                    <input
                                        className='input'
                                        value={rule.usernameEnv}
                                        disabled={disabled}
                                        onChange={(event) => updateRule(rule.id, { usernameEnv: event.target.value })}
                                    />
                                </label>
                                <label className={styles.storeAuthField}>
                                    <span>{t('config_management.visual.sections.system.store_auth_password_env', {
                                        defaultValue: 'Password environment variable',
                                    })}</span>
                                    <input
                                        className='input'
                                        value={rule.passwordEnv}
                                        disabled={disabled}
                                        onChange={(event) => updateRule(rule.id, { passwordEnv: event.target.value })}
                                    />
                                </label>
                            </div>
                        ) : null}

                        {usesHeader ? (
                            <div className={styles.storeAuthGrid}>
                                <label className={styles.storeAuthField}>
                                    <span>{t('config_management.visual.sections.system.store_auth_header_name', {
                                        defaultValue: 'Header name',
                                    })}</span>
                                    <input
                                        className='input'
                                        value={rule.headerName}
                                        placeholder='X-Plugin-Token'
                                        disabled={disabled}
                                        onChange={(event) => updateRule(rule.id, { headerName: event.target.value })}
                                    />
                                </label>
                                <label className={styles.storeAuthField}>
                                    <span>{t('config_management.visual.sections.system.store_auth_header_value_env', {
                                        defaultValue: 'Header value environment variable',
                                    })}</span>
                                    <input
                                        className='input'
                                        value={rule.headerValueEnv}
                                        disabled={disabled}
                                        onChange={(event) => updateRule(
                                            rule.id,
                                            { headerValueEnv: event.target.value },
                                        )}
                                    />
                                </label>
                            </div>
                        ) : null}

                        <label className={styles.storeAuthCheckbox}>
                            <input
                                type='checkbox'
                                checked={rule.allowInsecure}
                                disabled={disabled}
                                onChange={(event) => updateRule(rule.id, { allowInsecure: event.target.checked })}
                            />
                            <span>{t('config_management.visual.sections.system.store_auth_allow_insecure', {
                                defaultValue: 'Allow insecure HTTP URLs',
                            })}</span>
                        </label>
                    </div>
                )
            })}
            <div className={styles.actionRow}>
                <Button variant='secondary' size='sm' onClick={addRule} disabled={disabled}>
                    {t('config_management.visual.sections.system.store_auth_add', {
                        defaultValue: 'Add auth rule',
                    })}
                </Button>
            </div>
        </div>
    )
})

function PayloadStringEditor(props: {
    value: string
    disabled?: boolean
    placeholder: string
    'aria-label': string
    onChange: (event: { target: { value: string } }) => void
}) {
    const { t }             = useTranslation()
    const inputId           = useId()
    const [draft, setDraft] = useState<string | null>(null)
    const closeEditor       = () => setDraft(null)
    return (
        <div className={styles.payloadStringEditor}>
            <input {...props} id={inputId} />
            <Button type='button' size='sm' variant='secondary' disabled={props.disabled}
                    aria-label={`${t('config_management.visual.payload_rules.expand_value')}: ${props['aria-label']}`}
                    onClick={() => setDraft(props.value)}>
                {t('config_management.visual.payload_rules.expand_value')}
            </Button>
            <Modal open={draft !== null} onClose={closeEditor} title={props['aria-label']}
                   initialFocusId={`${inputId}-expanded`} returnFocusId={inputId}
                   footer={<>
                       <Button variant='secondary' onClick={closeEditor}>{t('common.cancel')}</Button>
                       <Button disabled={props.disabled} onClick={() => {
                           if (draft === null || props.disabled) {
                               return
                           }
                           props.onChange({ target: { value: draft } })
                           closeEditor()
                       }}>{t('common.confirm')}</Button>
                   </>}>
                <textarea id={`${inputId}-expanded`} className={`input ${styles.payloadJsonInput}`} rows={12}
                          aria-label={props['aria-label']} value={draft ?? ''} disabled={props.disabled}
                          onChange={(event) => setDraft(event.target.value)} />
            </Modal>
        </div>
    )
}

function renderParamValueEditor(
    param: PayloadParamEntry,
    t: ReturnType<typeof useTranslation>['t'],
    disabled: boolean | undefined,
    onChange: (patch: Partial<PayloadParamEntry>) => void,
    rawJsonValues = false,
    ariaLabel     = t('config_management.visual.payload_rules.param_value'),
): ReactNode {
    if (param.valueType === 'boolean' && !rawJsonValues) {
        return (
            <Select
                value={param.value === 'true' || param.value === 'false' ? param.value : ''}
                options={['true', 'false'].map((value) => ({
                    value,
                    label: t(`config_management.visual.payload_rules.boolean_${value}`),
                }))}
                placeholder={t('config_management.visual.payload_rules.value_boolean')}
                disabled={disabled}
                ariaLabel={ariaLabel}
                onChange={(value) => onChange({ value })}
            />
        )
    }
    const props = {
        className: rawJsonValues || param.valueType === 'json' ? `input ${styles.payloadJsonInput}` : 'input',
        placeholder: t(`config_management.visual.payload_rules.value_${rawJsonValues ? 'raw_json' : param.valueType}`),
        'aria-label': ariaLabel,
        value: param.value,
        disabled,
        onChange: (event: { target: { value: string } }) => onChange({
                                                                         value: event.target.value,
                                                                         ...(rawJsonValues ?
                                                                             { valueType: 'json' as const } :
                                                                             {}),
                                                                     }),
    }
    return rawJsonValues || param.valueType === 'json' ?
           <textarea {...props} /> :
           param.valueType === 'string' ? <PayloadStringEditor {...props} /> : <input {...props} />
}

const PayloadConditionsEditor = memo(function PayloadConditionsEditor({ model, disabled, onChange }: {
    model: PayloadModelEntry
    disabled?: boolean
    onChange: (patch: Partial<PayloadModelEntry>) => void
}) {
    const { t }         = useTranslation()
    const valueTypes    = useMemo(() => VISUAL_CONFIG_PAYLOAD_VALUE_TYPE_OPTIONS.map((option) => ({
        value: option.value, label: t(option.labelKey, { defaultValue: option.defaultLabel }),
    })), [t])
    const headerError   = getValidationMessage(t, getPayloadModelHeaderError(model.headers))
    const headerErrorId = useId()
    return (
        <details className={styles.blockStack}>
            <summary>{t('config_management.visual.payload_rules.advanced')}</summary>
            <Input
                label={t('config_management.visual.payload_rules.from_protocol')}
                value={model.fromProtocol ?? ''}
                disabled={disabled}
                onChange={(event) => onChange({ fromProtocol: event.target.value })}
            />
            <fieldset className={styles.payloadConditionGroup} disabled={disabled}>
                <legend className={styles.blockLabel}>{t('config_management.visual.payload_rules.headers')}</legend>
                {(model.headers ?? []).map((header) => (
                    <div key={header.id} className={styles.payloadRuleParamRow}>
                        <input className='input' value={header.name} disabled={disabled}
                               aria-label={t('config_management.visual.payload_rules.header_name')}
                               aria-invalid={Boolean(headerError)}
                               aria-describedby={headerError ? headerErrorId : undefined}
                               onChange={(event) => onChange({
                                                                 headers: model.headers?.map((row) => row.id ===
                                                                                                      header.id ?
                                                                     { ...row, name: event.target.value } :
                                                                                                      row),
                                                             })} />
                        <input className='input' value={header.value} disabled={disabled}
                               aria-label={t('config_management.visual.payload_rules.header_value')}
                               onChange={(event) => onChange({
                                                                 headers: model.headers?.map((row) => row.id ===
                                                                                                      header.id ?
                                                                     { ...row, value: event.target.value } :
                                                                                                      row),
                                                             })} />
                        <Button variant='ghost' size='sm' disabled={disabled}
                                onClick={() => onChange({
                                                            headers: model.headers?.filter((row) => row.id !==
                                                                                                    header.id),
                                                        })}>
                            {t('config_management.visual.common.delete')}
                        </Button>
                    </div>
                ))}
                {headerError && <div id={headerErrorId} className='error-box' role='alert'>{headerError}</div>}
                <Button variant='secondary' size='sm' disabled={disabled}
                        onClick={() => onChange({
                                                    headers: [
                                                        ...(model.headers ?? []),
                                                        { id: makeClientId(), name: '', value: '' },
                                                    ],
                                                })}>
                    {t('config_management.visual.payload_rules.add_header')}
                </Button>
            </fieldset>
            {(['exist', 'notExist'] as const).map((property) => (
                <fieldset key={property} className={styles.payloadConditionGroup} disabled={disabled}>
                    <legend
                        className={styles.blockLabel}>{t(`config_management.visual.payload_rules.${property}`)}</legend>
                    <StringListEditor value={model[property] ?? []} disabled={disabled}
                                      inputAriaLabel={t(`config_management.visual.payload_rules.${property}`)}
                                      onChange={(value) => onChange({ [property]: value })} />
                </fieldset>
            ))}
            {(['match', 'notMatch'] as const).map((property) => {
                const entries = model[property] ?? []
                const update  = (index: number, patch: Partial<PayloadParamEntry>) => onChange(
                    {
                        [property]: entries.map(
                            (
                                entry,
                                i,
                            ) => i ===
                                 index ?
                                { ...entry, ...patch } :
                                 entry),
                    })
                const move    = (index: number, direction: number) => {
                    const next   = [...entries]
                    const target = index + direction
                    if (target < 0 || target >= next.length) {
                        return
                    }
                    const entry  = next[index]!
                    next[index]  = next[target]!
                    next[target] = entry
                    onChange({ [property]: next })
                }
                return (
                    <fieldset key={property} className={styles.payloadConditionGroup} disabled={disabled}>
                        <legend
                            className={styles.blockLabel}>{t(`config_management.visual.payload_rules.${property
                        }`)}</legend>
                        {entries.map((entry, index) => {
                            const error = getValidationMessage(t, getPayloadParamValidationError(entry))
                            return (
                                <div key={entry.id} className={styles.payloadRuleParamGroup}>
                                    <div className={styles.payloadRuleParamRow}>
                                        <input
                                            className='input'
                                            aria-label={t('config_management.visual.payload_rules.condition_path')}
                                            placeholder={t('config_management.visual.payload_rules.json_path')}
                                            value={entry.path}
                                            disabled={disabled}
                                            onChange={(event) => update(index, { path: event.target.value })}
                                        />
                                        <Select
                                            value={entry.valueType}
                                            options={valueTypes}
                                            disabled={disabled}
                                            ariaLabel={t('config_management.visual.payload_rules.param_type')}
                                            onChange={(value) => update(index, {
                                                valueType: value as PayloadParamValueType,
                                                value: value === 'boolean' ?
                                                       'true' :
                                                       value === 'json' && !entry.value.trim() ? '{}' : entry.value,
                                            })}
                                        />
                                        {renderParamValueEditor(
                                            entry,
                                            t,
                                            disabled,
                                            (patch) => update(index, patch),
                                            false,
                                            t('config_management.visual.payload_rules.condition_value'),
                                        )}
                                        <div className={styles.payloadConditionActions}>
                                            <Button variant='ghost' size='sm' disabled={disabled || index === 0}
                                                    aria-label={t('ai_providers.error_rules_move_up')}
                                                    onClick={() => move(index, -1)}>
                                                ↑
                                            </Button>
                                            <Button variant='ghost' size='sm'
                                                    disabled={disabled || index === entries.length - 1}
                                                    aria-label={t('ai_providers.error_rules_move_down')}
                                                    onClick={() => move(index, 1)}>
                                                ↓
                                            </Button>
                                            <Button variant='ghost' size='sm' disabled={disabled}
                                                    onClick={() => onChange({
                                                                                [property]: entries.filter((
                                                                                                               _,
                                                                                                               i,
                                                                                                           ) => i !==
                                                                                                                index),
                                                                            })}>
                                                {t('config_management.visual.common.delete')}
                                            </Button>
                                        </div>
                                    </div>
                                    {error && <div className={`error-box ${styles.payloadParamError}`}>{error}</div>}
                                </div>
                            )
                        })}
                        <Button variant='secondary' size='sm' disabled={disabled} onClick={() => onChange(
                            {
                                [property]: [
                                    ...entries,
                                    {
                                        id: makeClientId(),
                                        path: '',
                                        valueType: 'string',
                                        value: '',
                                    },
                                ],
                            })}>
                            {t('config_management.visual.payload_rules.add_condition')}
                        </Button>
                    </fieldset>
                )
            })}
        </details>
    )
})

export const PayloadRulesEditor = memo(function PayloadRulesEditor({
                                                                       value,
                                                                       disabled,
                                                                       protocolFirst = false,
                                                                       rawJsonValues = false,
                                                                       onChange,
                                                                   }: {
    value: PayloadRule[]
    disabled?: boolean
    protocolFirst?: boolean
    rawJsonValues?: boolean
    onChange: (next: PayloadRule[]) => void
}) {
    const { t }                   = useTranslation()
    const rules                   = value
    const protocolOptions         = useMemo(() => buildProtocolOptions(t, rules), [rules, t])
    const payloadValueTypeOptions = useMemo(
        () =>
            VISUAL_CONFIG_PAYLOAD_VALUE_TYPE_OPTIONS.map((option) => ({
                value: option.value,
                label: t(option.labelKey, { defaultValue: option.defaultLabel }),
            })),
        [t],
    )
    const addRule                 = () => onChange([...rules, { id: makeClientId(), models: [], params: [] }])
    const removeRule              = (ruleIndex: number) => onChange(rules.filter((_, i) => i !== ruleIndex))

    const updateRule = (ruleIndex: number, patch: Partial<PayloadRule>) =>
        onChange(rules.map((rule, i) => (i === ruleIndex ? { ...rule, ...patch } : rule)))

    const addModel = (ruleIndex: number) => {
        const rule                         = rules[ruleIndex]
        const nextModel: PayloadModelEntry = { id: makeClientId(), name: '', protocol: undefined }
        updateRule(ruleIndex, { models: [...rule.models, nextModel] })
    }

    const removeModel = (ruleIndex: number, modelIndex: number) => {
        const rule = rules[ruleIndex]
        updateRule(ruleIndex, { models: rule.models.filter((_, i) => i !== modelIndex) })
    }

    const updateModel = (ruleIndex: number, modelIndex: number, patch: Partial<PayloadModelEntry>) => {
        const rule = rules[ruleIndex]
        updateRule(ruleIndex, {
            models: rule.models.map((m, i) => (i === modelIndex ? { ...m, ...patch } : m)),
        })
    }

    const addParam = (ruleIndex: number) => {
        const rule                         = rules[ruleIndex]
        const nextParam: PayloadParamEntry = {
            id: makeClientId(),
            path: '',
            valueType: rawJsonValues ? 'json' : 'string',
            value: '',
        }
        updateRule(ruleIndex, { params: [...rule.params, nextParam] })
    }

    const removeParam = (ruleIndex: number, paramIndex: number) => {
        const rule = rules[ruleIndex]
        updateRule(ruleIndex, { params: rule.params.filter((_, i) => i !== paramIndex) })
    }

    const updateParam = (ruleIndex: number, paramIndex: number, patch: Partial<PayloadParamEntry>) => {
        const rule = rules[ruleIndex]
        updateRule(ruleIndex, {
            params: rule.params.map((p, i) => (i === paramIndex ? { ...p, ...patch } : p)),
        })
    }

    const getParamErrorMessage = (param: PayloadParamEntry) => {
        const errorCode = getPayloadParamValidationError(rawJsonValues ? { ...param, valueType: 'json' } : param)
        return getValidationMessage(t, errorCode)
    }

    return (
        <div className={styles.blockStack}>
            {rules.map((rule, ruleIndex) => (
                <div key={rule.id} className={styles.ruleCard}>
                    <div className={styles.ruleCardHeader}>
                        <div className={styles.ruleCardTitle}>
                            {t('config_management.visual.payload_rules.rule')} {ruleIndex + 1}
                        </div>
                        <Button variant='ghost' size='sm' onClick={() => removeRule(ruleIndex)} disabled={disabled}>
                            {t('config_management.visual.common.delete')}
                        </Button>
                    </div>

                    <div className={styles.blockStack}>
                        <div className={styles.blockLabel}>{t('config_management.visual.payload_rules.models')}</div>
                        {(rule.models.length ? rule.models : []).map((model, modelIndex) => (
                            <div key={model.id} className={styles.blockStack}>
                                <div
                                    className={[
                                        styles.payloadRuleModelRow,
                                        protocolFirst ? styles.payloadRuleModelRowProtocolFirst : '',
                                    ]
                                        .filter(Boolean)
                                        .join(' ')}
                                >
                                    {protocolFirst ? (
                                        <>
                                            <Select
                                                value={model.protocol ?? ''}
                                                options={protocolOptions}
                                                disabled={disabled}
                                                ariaLabel={t('config_management.visual.payload_rules.provider_type')}
                                                onChange={(nextValue) =>
                                                    updateModel(ruleIndex, modelIndex, {
                                                        protocol: (nextValue ||
                                                                   undefined) as PayloadModelEntry['protocol'],
                                                    })
                                                }
                                            />
                                            <input
                                                className='input'
                                                placeholder={t('config_management.visual.payload_rules.model_name')}
                                                aria-label={t('config_management.visual.payload_rules.model_name')}
                                                value={model.name}
                                                onChange={(e) =>
                                                    updateModel(ruleIndex, modelIndex, { name: e.target.value })
                                                }
                                                disabled={disabled}
                                            />
                                        </>
                                    ) : (
                                         <>
                                             <input
                                                 className='input'
                                                 placeholder={t('config_management.visual.payload_rules.model_name')}
                                                 aria-label={t('config_management.visual.payload_rules.model_name')}
                                                 value={model.name}
                                                 onChange={(e) =>
                                                     updateModel(ruleIndex, modelIndex, { name: e.target.value })
                                                 }
                                                 disabled={disabled}
                                             />
                                             <Select
                                                 value={model.protocol ?? ''}
                                                 options={protocolOptions}
                                                 disabled={disabled}
                                                 ariaLabel={t('config_management.visual.payload_rules.provider_type')}
                                                 onChange={(nextValue) =>
                                                     updateModel(ruleIndex, modelIndex, {
                                                         protocol: (nextValue ||
                                                                    undefined) as PayloadModelEntry['protocol'],
                                                     })
                                                 }
                                             />
                                         </>
                                     )}
                                    <Button
                                        variant='ghost'
                                        size='sm'
                                        className={styles.payloadRowActionButton}
                                        onClick={() => removeModel(ruleIndex, modelIndex)}
                                        disabled={disabled}
                                    >
                                        {t('config_management.visual.common.delete')}
                                    </Button>
                                </div>
                                <PayloadConditionsEditor model={model} disabled={disabled}
                                                         onChange={(patch) => updateModel(
                                                             ruleIndex,
                                                             modelIndex,
                                                             patch,
                                                         )} />
                            </div>
                        ))}
                        <div className={styles.actionRow}>
                            <Button
                                variant='secondary'
                                size='sm'
                                onClick={() => addModel(ruleIndex)}
                                disabled={disabled}
                            >
                                {t('config_management.visual.payload_rules.add_model')}
                            </Button>
                        </div>
                    </div>

                    <div className={styles.blockStack}>
                        <div className={styles.blockLabel}>{t('config_management.visual.payload_rules.params')}</div>
                        {(rule.params.length ? rule.params : []).map((param, paramIndex) => {
                            const paramError = getParamErrorMessage(param)

                            return (
                                <div key={param.id} className={styles.payloadRuleParamGroup}>
                                    <div
                                        className={[
                                            styles.payloadRuleParamRow,
                                            rawJsonValues ? styles.payloadRuleParamRowRaw : '',
                                        ]
                                            .filter(Boolean)
                                            .join(' ')}
                                    >
                                        <input
                                            className='input'
                                            placeholder={t('config_management.visual.payload_rules.json_path')}
                                            aria-label={t('config_management.visual.payload_rules.json_path')}
                                            value={param.path}
                                            onChange={(e) =>
                                                updateParam(ruleIndex, paramIndex, { path: e.target.value })
                                            }
                                            disabled={disabled}
                                        />
                                        {rawJsonValues ? null : (
                                            <Select
                                                value={param.valueType}
                                                options={payloadValueTypeOptions}
                                                disabled={disabled}
                                                ariaLabel={t('config_management.visual.payload_rules.param_type')}
                                                onChange={(nextValue) =>
                                                    updateParam(ruleIndex, paramIndex, {
                                                        valueType: nextValue as PayloadParamValueType,
                                                        value:
                                                            nextValue === 'boolean'
                                                            ? 'true'
                                                            : nextValue === 'json' && param.value.trim() === ''
                                                              ? '{}'
                                                              : param.value,
                                                    })
                                                }
                                            />
                                        )}
                                        {renderParamValueEditor(
                                            param,
                                            t,
                                            disabled,
                                            (patch) => updateParam(ruleIndex, paramIndex, patch),
                                            rawJsonValues,
                                        )}
                                        <Button
                                            variant='ghost'
                                            size='md'
                                            className={styles.payloadRowActionButton}
                                            onClick={() => removeParam(ruleIndex, paramIndex)}
                                            disabled={disabled}
                                        >
                                            {t('config_management.visual.common.delete')}
                                        </Button>
                                    </div>
                                    {paramError && (
                                        <div className={`error-box ${styles.payloadParamError}`}>{paramError}</div>
                                    )}
                                </div>
                            )
                        })}
                        <div className={styles.actionRow}>
                            <Button
                                variant='secondary'
                                size='sm'
                                onClick={() => addParam(ruleIndex)}
                                disabled={disabled}
                            >
                                {t('config_management.visual.payload_rules.add_param')}
                            </Button>
                        </div>
                    </div>
                </div>
            ))}

            {rules.length === 0 && (
                <div className={styles.emptyState}>{t('config_management.visual.payload_rules.no_rules')}</div>
            )}

            <div className={styles.actionRow}>
                <Button variant='secondary' size='sm' onClick={addRule} disabled={disabled}>
                    {t('config_management.visual.payload_rules.add_rule')}
                </Button>
            </div>
        </div>
    )
})

export const PayloadFilterRulesEditor = memo(function PayloadFilterRulesEditor({
                                                                                   value,
                                                                                   disabled,
                                                                                   onChange,
                                                                               }: {
    value: PayloadFilterRule[]
    disabled?: boolean
    onChange: (next: PayloadFilterRule[]) => void
}) {
    const { t }           = useTranslation()
    const rules           = value
    const protocolOptions = useMemo(() => buildProtocolOptions(t, rules), [rules, t])

    const addRule    = () => onChange([...rules, { id: makeClientId(), models: [], params: [] }])
    const removeRule = (ruleIndex: number) => onChange(rules.filter((_, i) => i !== ruleIndex))

    const updateRule = (ruleIndex: number, patch: Partial<PayloadFilterRule>) =>
        onChange(rules.map((rule, i) => (i === ruleIndex ? { ...rule, ...patch } : rule)))

    const addModel = (ruleIndex: number) => {
        const rule                         = rules[ruleIndex]
        const nextModel: PayloadModelEntry = { id: makeClientId(), name: '', protocol: undefined }
        updateRule(ruleIndex, { models: [...rule.models, nextModel] })
    }

    const removeModel = (ruleIndex: number, modelIndex: number) => {
        const rule = rules[ruleIndex]
        updateRule(ruleIndex, { models: rule.models.filter((_, i) => i !== modelIndex) })
    }

    const updateModel = (ruleIndex: number, modelIndex: number, patch: Partial<PayloadModelEntry>) => {
        const rule = rules[ruleIndex]
        updateRule(ruleIndex, {
            models: rule.models.map((m, i) => (i === modelIndex ? { ...m, ...patch } : m)),
        })
    }

    return (
        <div className={styles.blockStack}>
            {rules.map((rule, ruleIndex) => (
                <div key={rule.id} className={styles.ruleCard}>
                    <div className={styles.ruleCardHeader}>
                        <div className={styles.ruleCardTitle}>
                            {t('config_management.visual.payload_rules.rule')} {ruleIndex + 1}
                        </div>
                        <Button variant='ghost' size='sm' onClick={() => removeRule(ruleIndex)} disabled={disabled}>
                            {t('config_management.visual.common.delete')}
                        </Button>
                    </div>

                    <div className={styles.blockStack}>
                        <div className={styles.blockLabel}>{t('config_management.visual.payload_rules.models')}</div>
                        {rule.models.map((model, modelIndex) => (
                            <div key={model.id} className={styles.blockStack}>
                                <div className={styles.payloadFilterModelRow}>
                                    <input
                                        className='input'
                                        placeholder={t('config_management.visual.payload_rules.model_name')}
                                        aria-label={t('config_management.visual.payload_rules.model_name')}
                                        value={model.name}
                                        onChange={(e) => updateModel(ruleIndex, modelIndex, { name: e.target.value })}
                                        disabled={disabled}
                                    />
                                    <Select
                                        value={model.protocol ?? ''}
                                        options={protocolOptions}
                                        disabled={disabled}
                                        ariaLabel={t('config_management.visual.payload_rules.provider_type')}
                                        onChange={(nextValue) =>
                                            updateModel(ruleIndex, modelIndex, {
                                                protocol: (nextValue || undefined) as PayloadModelEntry['protocol'],
                                            })
                                        }
                                    />
                                    <Button
                                        variant='ghost'
                                        size='sm'
                                        className={styles.payloadRowActionButton}
                                        onClick={() => removeModel(ruleIndex, modelIndex)}
                                        disabled={disabled}
                                    >
                                        {t('config_management.visual.common.delete')}
                                    </Button>
                                </div>
                                <PayloadConditionsEditor model={model} disabled={disabled}
                                                         onChange={(patch) => updateModel(
                                                             ruleIndex,
                                                             modelIndex,
                                                             patch,
                                                         )} />
                            </div>
                        ))}
                        <div className={styles.actionRow}>
                            <Button
                                variant='secondary'
                                size='sm'
                                onClick={() => addModel(ruleIndex)}
                                disabled={disabled}
                            >
                                {t('config_management.visual.payload_rules.add_model')}
                            </Button>
                        </div>
                    </div>

                    <div className={styles.blockStack}>
                        <div className={styles.blockLabel}>
                            {t('config_management.visual.payload_rules.remove_params')}
                        </div>
                        <StringListEditor
                            value={rule.params}
                            disabled={disabled}
                            placeholder={t('config_management.visual.payload_rules.json_path_filter')}
                            inputAriaLabel={t('config_management.visual.payload_rules.json_path_filter')}
                            onChange={(params) => updateRule(ruleIndex, { params })}
                        />
                    </div>
                </div>
            ))}

            {rules.length === 0 && (
                <div className={styles.emptyState}>{t('config_management.visual.payload_rules.no_rules')}</div>
            )}

            <div className={styles.actionRow}>
                <Button variant='secondary' size='sm' onClick={addRule} disabled={disabled}>
                    {t('config_management.visual.payload_rules.add_rule')}
                </Button>
            </div>
        </div>
    )
})

const newReplacement = (): PayloadReplacement => ({ id: makeClientId(), regex: false, source: '', replacement: '' })
const newReplaceRule = (id = makeClientId()): PayloadReplaceRule => ({
    id,
    models: [{ id: makeClientId(), name: '' }],
    target: { kind: 'role', role: 'user', all: true, positions: '' },
    replacements: [newReplacement()],
})

function moveEntry<T>(items: T[], index: number, offset: -1 | 1): T[] {
    const next        = items.slice()
    const destination = index + offset
    if (destination >= 0 && destination < next.length) {
        const item        = next[index]!
        next[index]       = next[destination]!
        next[destination] = item
    }
    return next
}

export const PayloadReplaceRulesEditor = memo(function PayloadReplaceRulesEditor({
                                                                                     value, disabled, onChange,
                                                                                 }: {
    value: PayloadReplaceRule[];
    disabled?: boolean;
    onChange: (value: PayloadReplaceRule[]) => void
}) {
    const { t }           = useTranslation()
    const hintPrefix      = useId()
    const copy            = (key: string) => t(`config_management.visual.payload_replace.${key}`)
    const rules           = (key: string) => t(`config_management.visual.payload_rules.${key}`)
    const deletion        = t('config_management.visual.common.delete')
    const replaceRule     = (id: string, patch: Partial<PayloadReplaceRule>) =>
        onChange(value.map((entry) => entry.id === id ? { ...entry, ...patch } : entry))
    const orderActions    = (index: number, count: number, move: (offset: -1 | 1) => void) => (
        <>
            <Button type='button' size='sm' variant='ghost' disabled={disabled || index === 0}
                    onClick={() => move(-1)}>{copy('move_earlier')}</Button>
            <Button type='button' size='sm' variant='ghost' disabled={disabled || index === count - 1}
                    onClick={() => move(1)}>{copy('move_later')}</Button>
        </>
    )
    const sectionReadOnly = value.some((rule) => rule.unsupported === 'section')
    return (
        <div className={styles.blockStack}>
            <p className='hint'>{copy('ordered_hint')}</p>
            {value.map((rule, ruleIndex) => {
                const { target }        = rule
                const error             = payloadReplaceRuleError(rule)
                const updateModel       = (id: string, patch: Partial<PayloadModelEntry>) => replaceRule(rule.id, {
                    models: rule.models.map((model) => model.id === id ? { ...model, ...patch } : model),
                })
                const updateReplacement = (id: string, patch: Partial<PayloadReplacement>) => replaceRule(rule.id, {
                    replacements: rule.replacements.map((item) => item.id === id ? { ...item, ...patch } : item),
                })
                return (
                    <div key={rule.id} className={styles.ruleCard}>
                        <div className={styles.ruleCardHeader}>
                            <div className={styles.ruleCardTitle}>{rules('rule')} {ruleIndex + 1}</div>
                            {!sectionReadOnly && <div className={styles.actionRow}>
                                {orderActions(
                                    ruleIndex,
                                    value.length,
                                    (offset) => onChange(moveEntry(value, ruleIndex, offset)),
                                )}
                                <Button type='button' size='sm' variant='ghost' disabled={disabled}
                                        onClick={() => onChange(value.filter((entry) => entry.id !==
                                                                                        rule.id))}>{deletion}</Button>
                            </div>}
                        </div>
                        {rule.unsupported ? (
                            <div className={styles.blockStack}>
                                <p className='error-box' role='status'>{copy('unsupported')}</p>
                                {!sectionReadOnly &&
                                 <Button type='button' size='sm' variant='secondary' disabled={disabled}
                                         onClick={() => onChange(value.map((entry) => entry.id === rule.id ?
                                                                                      newReplaceRule(rule.id) :
                                                                                      entry))}>
                                     {copy('reset_rule')}
                                 </Button>}
                            </div>
                        ) : (
                             <>
                                 <div className={styles.blockLabel}>{rules('models')}</div>
                                 {rule.models.map((model) => (
                                     <div key={model.id} className={styles.blockStack}>
                                         <div className={styles.payloadFilterModelRow}>
                                             <Input value={model.name}
                                                    onChange={(e) => updateModel(model.id, { name: e.target.value })}
                                                    aria-label={rules('model_name')} placeholder={rules('model_name')}
                                                    disabled={disabled} />
                                             <Select value={model.protocol ?? ''} disabled={disabled}
                                                     ariaLabel={rules('provider_type')}
                                                     options={VISUAL_CONFIG_PROTOCOL_OPTIONS.map(({
                                                                                                      value,
                                                                                                      labelKey,
                                                                                                      defaultLabel,
                                                                                                  }) => ({
                                                         value, label: t(labelKey, { defaultValue: defaultLabel }),
                                                     }))}
                                                     onChange={(protocol) => updateModel(
                                                         model.id,
                                                         {
                                                             protocol: protocol ||
                                                                       undefined,
                                                         },
                                                     )} />
                                             <Button type='button' size='sm' variant='ghost' disabled={disabled}
                                                     onClick={() => replaceRule(
                                                         rule.id,
                                                         {
                                                             models: rule.models.filter((m) => m.id !==
                                                                                               model.id),
                                                         },
                                                     )}>
                                                 {deletion}
                                             </Button>
                                         </div>
                                         <PayloadConditionsEditor model={model} disabled={Boolean(disabled)}
                                                                  onChange={(patch) => updateModel(model.id, patch)} />
                                     </div>
                                 ))}
                                 <div className={styles.actionRow}>
                                     <Button type='button' size='sm' variant='secondary' disabled={disabled}
                                             onClick={() => replaceRule(
                                                 rule.id,
                                                 {
                                                     models: [
                                                         ...rule.models,
                                                         { id: makeClientId(), name: '' },
                                                     ],
                                                 },
                                             )}>
                                         {rules('add_model')}
                                     </Button>
                                 </div>
                                 <Select value={target.kind} disabled={disabled} ariaLabel={copy('target')}
                                         options={['role', 'paths'].map((type) => ({ value: type, label: copy(type) }))}
                                         onChange={(kind) => replaceRule(rule.id, {
                                             target: kind === 'paths' ?
                                                 { kind, paths: [] } :
                                                 { kind: 'role', role: 'user', all: true, positions: '' },
                                         })} />
                                 {target.kind === 'role' ? (
                                     <>
                                         <div className={styles.payloadFilterModelRow}>
                                             <Select value={target.role} disabled={disabled} ariaLabel={copy('role')}
                                                     options={PAYLOAD_REPLACE_ROLES.map((role) => ({
                                                         value: role,
                                                         label: copy(role),
                                                     }))}
                                                     onChange={(value) => {
                                        const role = PAYLOAD_REPLACE_ROLES.find((candidate) => candidate ===
                                                                                                                value)
                                                         if (role) {
                                                             replaceRule(rule.id, { target: { ...target, role } })
                                                         }
                                                     }} />
                                             <Select value={target.all ? 'all' : 'positions'} disabled={disabled}
                                                     ariaLabel={copy('scope')}
                                                     options={['all', 'positions'].map((scope) => ({
                                                         value: scope,
                                                         label: copy(scope),
                                                     }))}
                                                     onChange={(scope) => replaceRule(
                                                         rule.id,
                                                         {
                                                             target: {
                                                                 ...target,
                                                                 all: scope === 'all',
                                                             },
                                                         },
                                                     )} />
                                         </div>
                                         {!target.all &&
                                          <Input label={copy('positions')} hint={copy('positions_hint')}
                                                 disabled={disabled}
                                                 value={target.positions} onChange={(e) => replaceRule(rule.id, {
                                              target: { ...target, positions: e.target.value },
                                          })} />}
                                     </>
                                 ) : (
                                      <StringListEditor disabled={disabled} value={target.paths}
                                                        placeholder={copy('paths')}
                                                        onChange={(paths) => replaceRule(
                                                            rule.id,
                                                            {
                                                                target: {
                                                                    ...target,
                                                                    paths,
                                                                },
                                                            },
                                                        )} />
                                  )}
                                 <div className={styles.blockLabel}>{copy('replacements')}</div>
                                 {rule.replacements.map((item, index) => (
                                     <div key={item.id} className={styles.blockStack}>
                                         <Select value={item.regex ? 'regex' : 'literal'} disabled={disabled}
                                                 ariaLabel={copy('match_type')}
                                                 options={['literal', 'regex'].map((type) => ({
                                                     value: type,
                                                     label: copy(type),
                                                 }))}
                                                 onChange={(kind) => updateReplacement(
                                                     item.id,
                                                     { regex: kind === 'regex' },
                                                 )} />
                                         <label className={styles.blockStack}>
                                             <span className={styles.blockLabel}>{copy(item.regex ?
                                                                                       'regex' :
                                                                                       'source')}</span>
                                             <textarea className={`input ${styles.payloadJsonInput}`} rows={2}
                                                       value={item.source}
                                                       disabled={disabled} onChange={(e) => updateReplacement(
                                                 item.id,
                                                 { source: e.target.value },
                                             )} />
                                         </label>
                                         <label className={styles.blockStack}>
                                             <span className={styles.blockLabel}>{copy('replacement')}</span>
                                             <textarea className={`input ${styles.payloadJsonInput}`} rows={2}
                                                       value={item.replacement}
                                                       disabled={disabled} aria-describedby={`${hintPrefix}-${item.id}`}
                                                       onChange={(e) => updateReplacement(
                                                           item.id,
                                                           { replacement: e.target.value },
                                                       )} />
                                         </label>
                                         <span className='hint'
                                               id={`${hintPrefix}-${item.id}`}>{copy('empty_hint')}</span>
                                         <div className={styles.actionRow}>
                                             {orderActions(
                                                 index,
                                                 rule.replacements.length,
                                                 (offset) => replaceRule(rule.id, {
                                                     replacements: moveEntry(
                                                         rule.replacements,
                                                         index,
                                                         offset,
                                                     ),
                                                 }),
                                             )}
                                             <Button type='button' size='sm' variant='ghost' disabled={disabled}
                                                     onClick={() => replaceRule(
                                                         rule.id,
                                                         {
                                                replacements: rule.replacements.filter((entry) => entry.id !==
                                                                                                               item.id),
                                                         },
                                                     )}>
                                                 {deletion}
                                             </Button>
                                         </div>
                                     </div>
                                 ))}
                                 <div className={styles.actionRow}>
                                     <Button type='button' size='sm' variant='secondary' disabled={disabled}
                                             onClick={() => replaceRule(
                                                 rule.id,
                                                 {
                                                     replacements: [
                                                         ...rule.replacements,
                                                         newReplacement(),
                                                     ],
                                                 },
                                             )}>
                                         {copy('add_replacement')}
                                     </Button>
                                 </div>
                                 {error && <p className='error-box' role='status'>{copy(error)}</p>}
                             </>
                         )}
                    </div>
                )
            })}
            {!sectionReadOnly && <div className={styles.actionRow}>
                <Button type='button' size='sm' variant='secondary'
                        onClick={() => onChange([...value, newReplaceRule()])} disabled={disabled}>
                    {rules('add_rule')}
                </Button>
            </div>}
        </div>
    )
})

import { Button } from '@/components/ui/Button'
import { Collapsible } from '@/components/ui/Collapsible'
import { Input } from '@/components/ui/Input'
import { readVisualYamlFieldCatalog } from '@/hooks/visualConfigCodec'
import {
    canEditYamlConfigField,
    isYamlConfigFieldAvailable,
    listYamlConfigFields,
    type YamlConfigField,
} from '@/hooks/visualConfigFields'
import type { ServerFeatureFlags } from '@/services/api/version'
import type {
    YamlConfigFieldEdits,
    YamlConfigFieldState,
    YamlConfigFieldStates,
    YamlConfigFieldValue,
} from '@/types/visualConfig'
import { type ReactNode, useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import {
    configFieldDomId,
    type ConfigFieldSearchEntry,
    getYamlConfigFieldEntry,
    matchesYamlConfigField,
} from './configSearchIndex'
import styles from './VisualConfigEditor.module.scss'
import { StringListEditor } from './VisualConfigEditorBlocks'

const prefix = 'config_management.yaml_fields.'
const sourceLabels = {
    yaml: 'In the YAML file',
    inherited: 'From a YAML alias or merge',
    default: 'Default',
    unset: 'Not set',
    unsupported: 'Unsupported YAML value',
    legacy: 'From a compatibility key',
    redacted: 'Value hidden by the server',
    fallback: 'Inherited setting',
} as const
const ownerLabels = {
    home: 'Managed by Home',
    managed: 'Managed on a dedicated page',
    legacy: 'Compatibility field',
    ignored: 'Ignored by CPA',
    runtime: 'Runtime setting, not stored in YAML',
    catalog: 'Current setting in models.json',
} as const

const displayValue = (value: YamlConfigFieldValue) =>
    typeof value === 'string' ? value || '""' : JSON.stringify(value)

function fieldSourceLabel(
    t: ReturnType<typeof useTranslation>['t'],
    field: YamlConfigField | undefined,
    source: YamlConfigFieldState['source'],
    pending: boolean
) {
    if (pending) {
        return t(prefix + 'draft', { defaultValue: 'Unsaved change' })
    }
    if (field?.template) {
        return t(prefix + 'per_entry')
    }
    if (source === 'legacy') {
        return field?.id === 'remote-management.auto-update-panel'
            ? t(prefix + 'legacy_panel', { defaultValue: 'From disable-auto-update-panel' })
            : t(prefix + 'compatibility_source')
    }
    if (field?.owner === 'catalog') {
        return t(prefix + 'legacy_file')
    }
    return t(prefix + source, { defaultValue: sourceLabels[source] })
}

export function YamlConfigFieldMeta({
    field,
    state,
    pending = false,
    compact = false,
}: {
    field?: YamlConfigField
    state?: YamlConfigFieldState
    pending?: boolean
    compact?: boolean
}) {
    const { t } = useTranslation()
    const source = state?.source ?? (field?.defaultValue === undefined ? 'unset' : 'default')
    const owner = field?.owner
    const template = field?.template
    const isDefaultOrUnset = source === 'default' || source === 'unset'
    const catalogWithoutValue = owner === 'catalog' && !template && isDefaultOrUnset
    if (owner === 'runtime' || catalogWithoutValue) {
        return <span className={styles.fieldHint}>{t(prefix + owner, { defaultValue: ownerLabels[owner] })}</span>
    }

    const status = fieldSourceLabel(t, field, source, pending)

    let ownerText: string | undefined
    if (owner && owner !== 'managed') {
        ownerText = t(prefix + owner, { defaultValue: ownerLabels[owner] })
    } else if (field?.editable && !canEditYamlConfigField(field, state)) {
        ownerText = t(prefix + 'read_only', { defaultValue: 'Read-only in the form' })
    }

    const showCurrentValue = !pending && !template
    let display: string | undefined
    if (showCurrentValue) {
        const value = state?.value ?? (source === 'default' ? field?.defaultValue : undefined)
        if (value !== undefined) {
            display = displayValue(value)
        } else if (state?.size !== undefined) {
            display = t(prefix + 'item_count', { total: state.size })
        } else if (source === 'yaml' || source === 'inherited') {
            display = t(prefix + 'configured', { defaultValue: 'Configured (value hidden)' })
        }
    }
    const showAlternateDefault = pending || template || source !== 'default'
    const showDefault = !compact && showAlternateDefault
    const defaultValue = field?.defaultValue
    const defaultNote = field?.defaultNote && t(prefix + field.defaultNote)
    const inheritedFrom = template ? field?.inherits : undefined
    const showFallback = !compact && (defaultNote || inheritedFrom)
    return (
        <span className={styles.fieldHint}>
            {ownerText !== undefined && <>{ownerText} · </>}
            {status}
            {display !== undefined && (
                <>
                    : <code>{display}</code>
                </>
            )}
            {!pending && state?.from && (
                <>
                    {' '}
                    · <code>{state.from}</code>
                </>
            )}
            {!pending && state?.effective !== undefined && (
                <> · {t(prefix + 'effective_value_hint', { value: displayValue(state.effective) })}</>
            )}
            {showDefault && defaultValue !== undefined && (
                <>
                    {' '}
                    · {t(prefix + 'default')}: <code>{displayValue(defaultValue)}</code>
                </>
            )}
            {showFallback && (
                <>
                    {' '}
                    · {defaultNote ?? t(prefix + 'fallback')} {inheritedFrom && <code>{inheritedFrom}</code>}
                </>
            )}
        </span>
    )
}

function YamlConfigFieldAction({
    field,
    entry,
    onSelect,
    disabled,
}: {
    field: YamlConfigField
    entry: ConfigFieldSearchEntry
    onSelect?: (entry: ConfigFieldSearchEntry) => void
    disabled?: boolean
}) {
    const { t } = useTranslation()
    const destination = entry.destination ?? (entry.path && `${entry.path}?field=${encodeURIComponent(entry.fieldId)}`)
    let action = 'open_field'
    if (entry.sourceField) {
        action = 'open_source'
    } else if (destination) {
        action = 'open_owner'
    }
    const label = t(prefix + action)
    const ariaLabel = `${label}: ${field.id}`
    if (destination && !disabled) {
        return (
            <div>
                <Link to={destination} aria-label={ariaLabel}>
                    {label}
                </Link>
            </div>
        )
    }
    if (!onSelect) {
        return null
    }
    return (
        <div>
            <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={disabled}
                aria-label={ariaLabel}
                onClick={() => onSelect(entry)}
            >
                {label}
            </Button>
        </div>
    )
}

type YamlConfigFieldInputProps = {
    label: string
    hint?: ReactNode
    disabled?: boolean
} & (
    | {
          kind: 'list'
          value: string[]
          placeholder?: string
          onChange: (value: string[]) => void
      }
    | {
          kind: 'boolean'
          value: boolean | null
          onChange: (value: boolean | null) => void
      }
    | {
          kind: 'choice'
          value: string
          options: { value: string; label: string }[]
          onChange: (value: string) => void
      }
    | {
          kind: 'string' | 'integer'
          value: string
          range?: YamlConfigField['integerRange']
          inputMode?: YamlConfigField['integerInputMode']
          placeholder?: string
          error?: string
          onChange: (value: string) => void
      }
)

export function YamlConfigFieldInput(props: YamlConfigFieldInputProps) {
    const { t } = useTranslation()
    const id = useId()
    if (props.kind === 'list') {
        return (
            <div className={styles.fieldShell} role="group" aria-label={props.label} aria-describedby={`${id}-hint`}>
                <StringListEditor
                    value={props.value}
                    disabled={props.disabled}
                    placeholder={props.placeholder}
                    inputAriaLabel={props.label}
                    onChange={props.onChange}
                />
                <div id={`${id}-hint`} className={styles.fieldHint}>
                    {props.hint}
                </div>
            </div>
        )
    }
    if (props.kind === 'boolean' || props.kind === 'choice') {
        return (
            <div className={styles.fieldShell}>
                <label htmlFor={id} className={styles.fieldLabel}>
                    {props.label}
                </label>
                <select
                    id={id}
                    className="input"
                    value={String(props.value ?? '')}
                    aria-describedby={`${id}-hint`}
                    disabled={props.disabled}
                    onChange={event => {
                        const value = event.target.value
                        if (props.kind === 'choice') {
                            props.onChange(value)
                        } else {
                            props.onChange(value ? value === 'true' : null)
                        }
                    }}
                >
                    {props.kind === 'choice' ? (
                        props.options.map(({ value, label }) => (
                            <option key={value} value={value}>
                                {label}
                            </option>
                        ))
                    ) : (
                        <>
                            <option value="">{t(prefix + 'default', { defaultValue: 'Default' })}</option>
                            <option value="true">true</option>
                            <option value="false">false</option>
                        </>
                    )}
                </select>
                <div id={`${id}-hint`}>{props.hint}</div>
            </div>
        )
    }
    // Text input keeps malformed drafts distinct from an intentionally empty field.
    const numeric = props.kind === 'integer' && !props.inputMode
    return (
        <Input
            label={props.label}
            type={numeric ? 'number' : 'text'}
            value={props.value}
            inputMode={props.inputMode}
            min={numeric ? props.range?.[0] : undefined}
            max={numeric ? props.range?.[1] : undefined}
            disabled={props.disabled}
            placeholder={props.placeholder}
            hint={props.hint}
            error={props.error}
            onChange={event => props.onChange(event.target.value)}
        />
    )
}

export function YamlConfigFieldRows({
    fields,
    states,
    edits,
    disabled,
    onChange,
    anchored,
    onSelect,
    pluginsAvailable,
    translate,
}: {
    fields: YamlConfigField[]
    states: YamlConfigFieldStates
    edits?: YamlConfigFieldEdits
    disabled?: boolean
    onChange?: (edits: YamlConfigFieldEdits) => void
    anchored?: boolean
    onSelect?: (entry: ConfigFieldSearchEntry) => void
    pluginsAvailable?: boolean
    translate?: (key: string) => string
}) {
    return (
        <div className={styles.sectionGrid}>
            {fields.map(field => {
                const state = states[field.id]
                const draft = edits?.[field.id]
                const deploymentKey = field.deploymentSetting ? `${prefix}${field.deploymentSetting}` : ''
                const label = deploymentKey && translate ? translate(`${deploymentKey}_label`) : field.id
                const meta = <YamlConfigFieldMeta field={field} state={state} pending={draft !== undefined} />
                const hint =
                    deploymentKey && translate ? (
                        <>
                            <span>{translate(`${deploymentKey}_hint`)} </span>
                            {meta}
                        </>
                    ) : (
                        meta
                    )
                const stored = state?.source === 'yaml' ? state.value : undefined
                const apply = (value: boolean | string | null) => {
                    let initial: YamlConfigFieldValue | null | undefined = null
                    if (state?.source === 'yaml') {
                        initial = stored
                    } else if (field.choices) {
                        initial = field.defaultValue
                    } else if (field.kind === 'string' && !field.deploymentSetting) {
                        initial = ''
                    }
                    const next = { ...edits }
                    if (value === initial) {
                        delete next[field.id]
                    } else {
                        next[field.id] = value
                    }
                    onChange?.(next)
                }
                const editable = onChange && canEditYamlConfigField(field, state)
                const inputProps = { label, disabled, hint, onChange: apply }
                let content: ReactNode
                if (editable && field.kind === 'boolean') {
                    let value: boolean | null = null
                    if (draft === null || typeof draft === 'boolean') {
                        value = draft
                    } else if (typeof stored === 'boolean') {
                        value = stored
                    }
                    content = <YamlConfigFieldInput {...inputProps} kind="boolean" value={value} />
                } else if (editable && field.statusOnly && field.kind === 'string') {
                    content = (
                        <Input
                            label={label}
                            type="password"
                            autoComplete="new-password"
                            spellCheck={false}
                            disabled={disabled}
                            hint={hint}
                            value={typeof draft === 'string' ? draft : ''}
                            onChange={event => {
                                const value = event.target.value
                                if (value) {
                                    apply(value)
                                } else {
                                    const next = { ...edits }
                                    delete next[field.id]
                                    onChange?.(next)
                                }
                            }}
                        />
                    )
                } else if (editable && field.choices) {
                    content = (
                        <YamlConfigFieldInput
                            {...inputProps}
                            kind="choice"
                            value={String(draft ?? state?.value ?? field.defaultValue ?? '')}
                            options={field.choices.map(value => ({
                                value,
                                label: translate?.(`${prefix}${field.deploymentSetting}_${value}`) ?? value,
                            }))}
                        />
                    )
                } else if (editable && (field.kind === 'string' || field.kind === 'integer')) {
                    let value = ''
                    if (typeof draft === 'string') {
                        value = draft
                    } else if (draft !== null && typeof stored === 'string') {
                        value = stored
                    }
                    const placeholder = typeof field.defaultValue === 'string' ? field.defaultValue : undefined
                    const applyText = (text: string) => apply(field.deploymentSetting && !text.trim() ? null : text)
                    content = (
                        <YamlConfigFieldInput
                            {...inputProps}
                            kind={field.kind}
                            range={field.integerRange}
                            inputMode={field.integerInputMode}
                            placeholder={placeholder}
                            value={value}
                            onChange={applyText}
                        />
                    )
                } else {
                    const showAction = onSelect && field.editable && !editable
                    const entry =
                        !anchored || showAction ? getYamlConfigFieldEntry(field, state, pluginsAvailable) : undefined
                    content = (
                        <div className={styles.fieldShell}>
                            <code className={styles.fieldLabel}>{field.id}</code>
                            {hint}
                            {entry && (
                                <YamlConfigFieldAction
                                    field={field}
                                    entry={entry}
                                    onSelect={onSelect}
                                    disabled={disabled}
                                />
                            )}
                        </div>
                    )
                }
                return (
                    <div
                        key={field.id}
                        id={anchored ? configFieldDomId(field.id) : undefined}
                        className={styles.fieldAnchor}
                        tabIndex={anchored && !editable ? -1 : undefined}
                        style={{ overflowWrap: 'anywhere' }}
                    >
                        {content}
                    </div>
                )
            })}
        </div>
    )
}

const PAGE_SIZE = 48

export function ConfigYamlFieldCatalog({
    yaml,
    snapshot,
    onSelect,
    disabled,
    pluginsAvailable,
    serverFeatures,
}: (
    | { yaml: string; snapshot?: never }
    | {
          snapshot: YamlConfigFieldStates
          yaml?: never
      }
) & {
    onSelect?: (entry: ConfigFieldSearchEntry) => void
    disabled?: boolean
    pluginsAvailable?: boolean
    serverFeatures?: ServerFeatureFlags
}) {
    const { t } = useTranslation()
    const [open, setOpen] = useState(false)
    const [query, setQuery] = useState('')
    const [limit, setLimit] = useState(PAGE_SIZE)
    const states = useMemo(() => {
        if (open && yaml !== undefined) {
            try {
                return readVisualYamlFieldCatalog(yaml)
            } catch {
                return null
            }
        }
        return snapshot
    }, [open, snapshot, yaml])
    const q = query.trim().toLowerCase()
    const fields = open
        ? listYamlConfigFields(states ?? {}).filter(field => {
              if (!isYamlConfigFieldAvailable(field, serverFeatures)) {
                  return false
              }
              if (!q) {
                  return field.path.length === 1
              }
              return matchesYamlConfigField(field.id, q)
          })
        : []
    const rank = (field: YamlConfigField) => {
        if (field.id.toLowerCase() === q) {
            return 0
        }
        return field.template ? 2 : 1
    }
    if (q) {
        fields.sort((left, right) => rank(left) - rank(right))
    }
    const renderRows = () => {
        if (states === null) {
            return <p role="status">{t(prefix + 'invalid', { defaultValue: 'This YAML cannot be read yet.' })}</p>
        }
        if (fields.length === 0) {
            return <p role="status">{t(prefix + 'empty', { defaultValue: 'No matching fields.' })}</p>
        }
        return (
            <YamlConfigFieldRows
                fields={fields.slice(0, limit)}
                states={states ?? {}}
                onSelect={onSelect}
                disabled={disabled}
                pluginsAvailable={pluginsAvailable}
                translate={t}
            />
        )
    }
    return (
        <Collapsible
            label={t(prefix + 'title', { defaultValue: 'YAML fields and defaults' })}
            hint={t(prefix + 'description', { defaultValue: 'View settings, defaults and ownership.' })}
            open={open}
            onToggle={event => setOpen(event.currentTarget.open)}
        >
            {open && (
                <div className={styles.sectionStack}>
                    <Input
                        type="search"
                        value={query}
                        onChange={event => {
                            setQuery(event.target.value)
                            setLimit(PAGE_SIZE)
                        }}
                        label={t(prefix + 'search', { defaultValue: 'Find a YAML path' })}
                        hint={t(prefix + 'search_hint')}
                    />
                    {renderRows()}
                    {states !== null && fields.length > limit && (
                        <div>
                            <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                onClick={() => setLimit(limit + PAGE_SIZE)}
                            >
                                {t(prefix + 'show_more', { count: fields.length - limit })}
                            </Button>
                        </div>
                    )}
                </div>
            )}
        </Collapsible>
    )
}

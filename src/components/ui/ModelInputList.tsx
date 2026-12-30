import { usePageViewport } from '@/hooks/usePagination'
import { normalizeModelThinking } from '@/utils/modelMetadata'
import { Fragment, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from './Button'
import { IconX } from './icons'
import { Input } from './Input'
import styles from './ModelInputList.module.scss'
import {
    getModelEntriesValidationKey,
    type ModelEntry,
    parseThinkingLevelsInput,
    updateModelNumericField,
} from './modelInputListUtils'
import { Pagination } from './Pagination'
import { Select } from './Select'

const MODEL_PAGE_SIZE = 20

const THINKING_BOOLEAN_FIELDS = [
    { field: 'zeroAllowed', label: 'ai_providers.model_thinking_zero_allowed_label' },
    { field: 'dynamicAllowed', label: 'ai_providers.model_thinking_dynamic_allowed_label' },
] as const

const ADVANCED_BOOLEAN_FIELDS = [
    { field: 'isCompat', label: 'ai_providers.model_is_compat_label' },
    { field: 'forceMapping', label: 'ai_providers.model_force_mapping_label' },
    { field: 'supportConfigurationUpdate', label: 'ai_providers.model_configuration_update_label' },
    { field: 'image', label: 'ai_providers.model_image_label' },
    { field: 'openapi', label: 'ai_providers.vertex_openapi_label' },
] as const

export type ModelProvider = 'gemini' | 'interactions' | 'claude' | 'codex' | 'xai' | 'meta' | 'vertex' | 'openai'

export interface ModelInputListViewState {
    search: string
    page: number
    scrollTop: number
    expanded: number[]
    advanced: number[]
}

interface ModelInputListProps {
    entries: ModelEntry[]
    viewStateRef?: RefObject<ModelInputListViewState | undefined>
    onChange: (entries: ModelEntry[]) => void
    addLabel?: string
    disabled?: boolean
    namePlaceholder?: string
    aliasPlaceholder?: string
    hideAddButton?: boolean
    onAdd?: () => void
    className?: string
    rowClassName?: string
    inputClassName?: string
    removeButtonClassName?: string
    removeButtonTitle?: string
    removeButtonAriaLabel?: string
    metadataEditing?: boolean
    vertexOpenAPIAvailable?: boolean
    vertexContextAvailable?: boolean
    provider: ModelProvider
}

export function ModelInputList({
    entries,
    viewStateRef,
    onChange,
    addLabel,
    disabled = false,
    namePlaceholder = 'model-name',
    aliasPlaceholder = 'alias (optional)',
    hideAddButton = false,
    onAdd,
    className = '',
    rowClassName = '',
    inputClassName = '',
    removeButtonClassName = '',
    removeButtonTitle = 'Remove',
    removeButtonAriaLabel = 'Remove',
    metadataEditing = false,
    vertexOpenAPIAvailable = false,
    vertexContextAvailable = false,
    provider,
}: ModelInputListProps) {
    const { t } = useTranslation()
    const tokenLimitFieldLabel = t('ai_providers.model_token_limit_field_label')
    const [search, setSearch] = useState(viewStateRef?.current?.search ?? '')
    const [page, setPage] = useState(viewStateRef?.current?.page ?? 1)
    const [expanded, setExpanded] = useState<number[]>(viewStateRef?.current?.expanded ?? [])
    const [advanced, setAdvanced] = useState<number[]>(viewStateRef?.current?.advanced ?? [])
    const positionRef = useRef(viewStateRef?.current)
    const [focusedIndex, setFocusedIndex] = useState<number | null>(null)
    const [modalityDraft, setModalityDraft] = useState<{ values: string[]; text: string }>()
    const [previousCount, setPreviousCount] = useState(entries.length)
    const lastEntryRef = useRef<HTMLInputElement>(null)
    const previousLengthRef = useRef(entries.length)
    const currentEntries = entries.length ? entries : [{ name: '', alias: '' }]
    const filter = search.trim().toLowerCase()
    const filteredEntries = currentEntries
        .map((entry, index) => ({ entry, index }))
        .filter(
            ({ entry, index }) =>
                !filter ||
                index === focusedIndex ||
                [entry.name, entry.alias, entry.displayName, entry.description].some(
                    value => typeof value === 'string' && value.toLowerCase().includes(filter)
                )
        )
    const currentPage = Math.min(page, Math.max(1, Math.ceil(filteredEntries.length / MODEL_PAGE_SIZE)))
    const paged = filteredEntries.length > MODEL_PAGE_SIZE
    const { viewportRef, viewportProps, rememberPage } = usePageViewport(currentPage, MODEL_PAGE_SIZE, paged, filter)
    const visibleEntries = filteredEntries.slice((currentPage - 1) * MODEL_PAGE_SIZE, currentPage * MODEL_PAGE_SIZE)
    const containerClassName = ['header-input-list', className].filter(Boolean).join(' ')
    const inputClassNames = ['input', inputClassName].filter(Boolean).join(' ')
    const rowClassNames = ['header-input-row', styles.row, rowClassName].filter(Boolean).join(' ')

    if (entries.length !== previousCount) {
        setPreviousCount(entries.length)
        if (entries.length > previousCount && entries[entries.length - 1]?.name === '') {
            setSearch('')
            setPage(Math.ceil(entries.length / MODEL_PAGE_SIZE))
        }
    } else if (currentPage !== page) {
        setPage(currentPage)
    }

    useLayoutEffect(() => {
        const list = viewportRef.current
        if (!list) {
            return undefined
        }
        const previous = positionRef.current
        if (previous?.search === search && previous.page === currentPage) {
            list.scrollTop = previous.scrollTop
        } else if (!paged) {
            list.scrollTop = 0
        }
        return () => {
            const view = { search, page: currentPage, scrollTop: list.scrollTop, expanded, advanced }
            positionRef.current = view
            if (viewStateRef) {
                viewStateRef.current = view
            }
        }
    }, [advanced, currentPage, expanded, paged, search, viewStateRef, viewportRef])

    useEffect(() => {
        const added = entries.length > previousLengthRef.current
        previousLengthRef.current = entries.length
        if (added && entries[entries.length - 1]?.name === '') {
            lastEntryRef.current?.focus()
        }
    }, [entries])
    const availableFlags = {
        forceMapping: true,
        isCompat: provider !== 'vertex',
        supportConfigurationUpdate: provider === 'codex',
        image: provider === 'openai',
        openapi: provider === 'vertex' && vertexOpenAPIAvailable,
    }
    const advancedFlags = ADVANCED_BOOLEAN_FIELDS.filter(({ field }) => availableFlags[field])
    const toggleRow = (index: number, open: boolean) => (previous: number[]) => {
        if (previous.includes(index) === open) {
            return previous
        }
        return open ? [...previous, index] : previous.filter(value => value !== index)
    }

    const updateMetadata = (index: number, patch: Partial<ModelEntry>) => {
        onChange(currentEntries.map((entry, idx) => (idx === index ? { ...entry, ...patch } : entry)))
    }

    const updateModalities = (index: number, field: 'inputModalities' | 'outputModalities', text: string) => {
        const values = text
            .split(',')
            .map(value => value.trim())
            .filter(Boolean)
        setModalityDraft({ values, text })
        updateMetadata(index, { [field]: values })
    }

    const updateMaxContextLength = (index: number, value: string) => {
        onChange(
            currentEntries.map((entry, idx) =>
                idx === index ? updateModelNumericField(entry, 'maxContextLength', value) : entry
            )
        )
    }

    const updateThinking = (
        index: number,
        field: 'min' | 'max' | 'zeroAllowed' | 'dynamicAllowed' | 'levels',
        value: unknown
    ) => {
        const next = currentEntries.map((entry, idx) => {
            if (idx !== index) {
                return entry
            }
            if (field === 'levels') {
                const levels = Array.isArray(value) ? value.map(String) : []
                return { ...entry, thinking: { ...entry.thinking, levels } }
            }
            const updated = { ...entry }
            const thinking = normalizeModelThinking({ ...entry.thinking, [field]: value })
            if (thinking) {
                updated.thinking = thinking
            } else {
                delete updated.thinking
            }
            return updated
        })
        onChange(next)
    }

    const updateThinkingMode = (index: number, mode: string) => {
        onChange(
            currentEntries.map((entry, position) => {
                if (position !== index) {
                    return entry
                }
                const next = { ...entry }
                delete next.thinkingMinDraft
                delete next.thinkingMaxDraft
                delete next.preserveImportedThinkingRange
                if (mode === 'inherit') {
                    delete next.thinking
                } else if (mode === 'empty') {
                    next.thinking = {}
                } else {
                    const hasBudget = entry.thinking && Object.keys(entry.thinking).length > 0
                    next.thinking = hasBudget ? { ...entry.thinking } : { min: 0, max: 0 }
                }
                return next
            })
        )
    }

    const updateThinkingInteger = (index: number, field: 'min' | 'max', value: string) => {
        onChange(
            currentEntries.map((entry, idx) => (idx === index ? updateModelNumericField(entry, field, value) : entry))
        )
    }

    const addEntry = () => {
        if (onAdd) {
            onAdd()
        } else {
            onChange([...currentEntries, { name: '', alias: '' }])
        }
    }

    const removeEntry = (index: number) => {
        setFocusedIndex(null)
        const shiftExpanded = (indices: number[]) =>
            indices.filter(value => value !== index).map(value => (value > index ? value - 1 : value))
        setExpanded(shiftExpanded)
        setAdvanced(shiftExpanded)
        const next = currentEntries.filter((_, idx) => idx !== index)
        onChange(next.length ? next : [{ name: '', alias: '' }])
    }

    return (
        <div className={containerClassName}>
            <div className={styles.toolbar}>
                <Input
                    label={t('ai_providers.configured_models_search_label')}
                    placeholder={t('ai_providers.configured_models_search_placeholder')}
                    value={search}
                    onChange={event => {
                        setSearch(event.target.value)
                        setFocusedIndex(null)
                        setPage(1)
                    }}
                />
                <span className={styles.count} role="status">
                    {t('ai_providers.models_match_count', {
                        matching: filteredEntries.filter(({ entry }) => entry.name.trim()).length,
                        total: currentEntries.filter(entry => entry.name.trim()).length,
                    })}
                </span>
            </div>
            <div className={styles.entryList} {...viewportProps}>
                {filteredEntries.length === 0 && (
                    <div className={styles.empty}>{t('ai_providers.configured_models_search_empty')}</div>
                )}
                {visibleEntries.map(({ entry, index }) => {
                    const validationKey = getModelEntriesValidationKey([entry])
                    const hasOverrides = entry.thinking && Object.keys(entry.thinking).length > 0
                    const explicitMode = hasOverrides ? 'override' : 'empty'
                    const thinkingMode = entry.thinking === undefined ? 'inherit' : explicitMode
                    return (
                        <Fragment key={index}>
                            <div
                                className={rowClassNames}
                                onFocusCapture={() => setFocusedIndex(index)}
                                onBlurCapture={event => {
                                    if (!event.currentTarget.contains(event.relatedTarget)) {
                                        setFocusedIndex(null)
                                    }
                                }}
                            >
                                <input
                                    ref={index === currentEntries.length - 1 ? lastEntryRef : undefined}
                                    className={inputClassNames}
                                    placeholder={namePlaceholder}
                                    aria-label={namePlaceholder}
                                    value={entry.name}
                                    onChange={e => updateMetadata(index, { name: e.target.value })}
                                    disabled={disabled}
                                />
                                <span className="header-separator">→</span>
                                <input
                                    className={inputClassNames}
                                    placeholder={aliasPlaceholder}
                                    aria-label={aliasPlaceholder}
                                    value={entry.alias}
                                    onChange={e => updateMetadata(index, { alias: e.target.value })}
                                    disabled={disabled}
                                />
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => removeEntry(index)}
                                    disabled={disabled}
                                    className={removeButtonClassName}
                                    title={removeButtonTitle}
                                    aria-label={removeButtonAriaLabel}
                                >
                                    <IconX size={14} />
                                </Button>
                                {metadataEditing && provider === 'openai' && (
                                    <div className={styles.metadataFields}>
                                        <label className={styles.metadataField}>
                                            <span>{t('channels_tools.model_protocol')}</span>
                                            <Select
                                                ariaLabel={`${t('channels_tools.model_protocol')}: ${entry.name}`}
                                                options={[
                                                    { value: '', label: t('channels_tools.inherit') },
                                                    { value: 'chat', label: 'Chat Completions' },
                                                    { value: 'responses', label: 'Responses' },
                                                ]}
                                                value={entry.apiFormat ?? ''}
                                                onChange={value =>
                                                    updateMetadata(index, {
                                                        apiFormat:
                                                            value === 'chat' || value === 'responses'
                                                                ? value
                                                                : undefined,
                                                    })
                                                }
                                                disabled={disabled}
                                            />
                                        </label>
                                        <label className={styles.metadataField}>
                                            <span>{tokenLimitFieldLabel}</span>
                                            <Select
                                                ariaLabel={
                                                    entry.name
                                                        ? `${tokenLimitFieldLabel}: ${entry.name}`
                                                        : tokenLimitFieldLabel
                                                }
                                                options={[
                                                    { value: 'max_tokens', label: 'max_tokens' },
                                                    { value: 'max_completion_tokens', label: 'max_completion_tokens' },
                                                ]}
                                                value={
                                                    entry.useMaxCompletionTokens
                                                        ? 'max_completion_tokens'
                                                        : 'max_tokens'
                                                }
                                                onChange={value =>
                                                    updateMetadata(index, {
                                                        useMaxCompletionTokens: value === 'max_completion_tokens',
                                                    })
                                                }
                                                disabled={disabled}
                                            />
                                        </label>
                                    </div>
                                )}
                                {metadataEditing && (
                                    <details
                                        className={styles.entryDetails}
                                        open={Boolean(validationKey) || expanded.includes(index)}
                                        onToggle={event => {
                                            if (event.target !== event.currentTarget) {
                                                return
                                            }
                                            setExpanded(toggleRow(index, event.currentTarget.open))
                                        }}
                                    >
                                        <summary>{t('ai_providers.model_details_label')}</summary>
                                        <div className={styles.metadataFields}>
                                            {(provider !== 'vertex' || vertexContextAvailable) && (
                                                <label className={styles.metadataField}>
                                                    <span>{t('ai_providers.model_max_context_length_label')}</span>
                                                    <input
                                                        className={inputClassNames}
                                                        type="text"
                                                        inputMode="numeric"
                                                        value={
                                                            entry.maxContextLengthDraft ?? entry.maxContextLength ?? ''
                                                        }
                                                        aria-invalid={
                                                            validationKey === 'ai_providers.model_context_invalid'
                                                        }
                                                        onChange={event =>
                                                            updateMaxContextLength(index, event.target.value)
                                                        }
                                                        disabled={disabled}
                                                    />
                                                </label>
                                            )}
                                            <label className={styles.metadataField}>
                                                <span>{t('ai_providers.model_thinking_mode')}</span>
                                                <Select
                                                    value={thinkingMode}
                                                    options={[
                                                        {
                                                            value: 'inherit',
                                                            label: t('ai_providers.model_thinking_inherit'),
                                                        },
                                                        {
                                                            value: 'empty',
                                                            label: t('ai_providers.model_thinking_empty'),
                                                        },
                                                        {
                                                            value: 'override',
                                                            label: t('ai_providers.model_thinking_override'),
                                                        },
                                                    ]}
                                                    ariaLabel={t('ai_providers.model_thinking_mode')}
                                                    disabled={disabled}
                                                    onChange={value => updateThinkingMode(index, value)}
                                                />
                                            </label>
                                            <label className={styles.metadataField}>
                                                <span>{t('ai_providers.model_thinking_min_label')}</span>
                                                <input
                                                    className={inputClassNames}
                                                    type="text"
                                                    inputMode="numeric"
                                                    value={entry.thinkingMinDraft ?? entry.thinking?.min ?? ''}
                                                    aria-invalid={
                                                        validationKey ===
                                                            'ai_providers.model_thinking_budget_invalid' ||
                                                        validationKey === 'ai_providers.model_thinking_budget_range'
                                                    }
                                                    onChange={event =>
                                                        updateThinkingInteger(index, 'min', event.target.value)
                                                    }
                                                    disabled={disabled}
                                                />
                                            </label>
                                            <label className={styles.metadataField}>
                                                <span>{t('ai_providers.model_thinking_max_label')}</span>
                                                <input
                                                    className={inputClassNames}
                                                    type="text"
                                                    inputMode="numeric"
                                                    value={entry.thinkingMaxDraft ?? entry.thinking?.max ?? ''}
                                                    aria-invalid={
                                                        validationKey ===
                                                            'ai_providers.model_thinking_budget_invalid' ||
                                                        validationKey === 'ai_providers.model_thinking_budget_range'
                                                    }
                                                    onChange={event =>
                                                        updateThinkingInteger(index, 'max', event.target.value)
                                                    }
                                                    disabled={disabled}
                                                />
                                            </label>
                                            {validationKey && (
                                                <span className={styles.metadataError} role="alert">
                                                    {t(validationKey)}
                                                </span>
                                            )}
                                            {THINKING_BOOLEAN_FIELDS.map(({ field, label }) => {
                                                const value = entry.thinking?.[field]
                                                return (
                                                    <label className={styles.metadataField} key={field}>
                                                        <span>{t(label)}</span>
                                                        <Select
                                                            ariaLabel={t(label)}
                                                            options={[
                                                                { value: '', label: t('common.not_set') },
                                                                { value: 'true', label: t('common.yes') },
                                                                { value: 'false', label: t('common.no') },
                                                            ]}
                                                            value={value === undefined ? '' : String(value)}
                                                            onChange={value =>
                                                                updateThinking(
                                                                    index,
                                                                    field,
                                                                    value === '' ? undefined : value === 'true'
                                                                )
                                                            }
                                                            disabled={disabled}
                                                        />
                                                    </label>
                                                )
                                            })}
                                            <label className={styles.metadataField}>
                                                <span>{t('ai_providers.model_thinking_levels_label')}</span>
                                                <input
                                                    className={inputClassNames}
                                                    value={entry.thinking?.levels?.join(', ') ?? ''}
                                                    placeholder={t('ai_providers.model_thinking_levels_placeholder')}
                                                    onChange={event =>
                                                        updateThinking(
                                                            index,
                                                            'levels',
                                                            parseThinkingLevelsInput(event.target.value)
                                                        )
                                                    }
                                                    disabled={disabled}
                                                />
                                            </label>
                                            <details
                                                className={styles.advancedOptions}
                                                open={advanced.includes(index)}
                                                onToggle={event => {
                                                    setAdvanced(toggleRow(index, event.currentTarget.open))
                                                }}
                                            >
                                                <summary>{t('ai_providers.model_advanced_options_label')}</summary>
                                                <div className={styles.metadataFields}>
                                                    <label className={styles.metadataField}>
                                                        <span>{t('ai_providers.model_display_name_label')}</span>
                                                        <input
                                                            className={inputClassNames}
                                                            value={entry.displayName ?? ''}
                                                            onChange={event =>
                                                                updateMetadata(index, {
                                                                    displayName: event.target.value,
                                                                })
                                                            }
                                                            disabled={disabled}
                                                        />
                                                    </label>
                                                    {advancedFlags.map(({ field, label }) => (
                                                        <label className={styles.metadataField} key={field}>
                                                            <span>{t(label)}</span>
                                                            <Select
                                                                ariaLabel={t(label)}
                                                                options={[
                                                                    { value: '', label: t('common.not_set') },
                                                                    { value: 'true', label: t('common.yes') },
                                                                    { value: 'false', label: t('common.no') },
                                                                ]}
                                                                value={
                                                                    entry[field] === undefined
                                                                        ? ''
                                                                        : String(entry[field])
                                                                }
                                                                onChange={value =>
                                                                    updateMetadata(index, {
                                                                        [field]:
                                                                            value === '' ? undefined : value === 'true',
                                                                    })
                                                                }
                                                                disabled={disabled}
                                                            />
                                                        </label>
                                                    ))}
                                                    {provider === 'openai' &&
                                                        (
                                                            [
                                                                {
                                                                    field: 'inputModalities',
                                                                    label: 'ai_providers.model_input_modalities_label',
                                                                },
                                                                {
                                                                    field: 'outputModalities',
                                                                    label: 'ai_providers.model_output_modalities_label',
                                                                },
                                                            ] as const
                                                        ).map(({ field, label }) => (
                                                            <label className={styles.metadataField} key={field}>
                                                                <span>{t(label)}</span>
                                                                <input
                                                                    className={inputClassNames}
                                                                    value={
                                                                        modalityDraft &&
                                                                        modalityDraft.values === entry[field]
                                                                            ? modalityDraft.text
                                                                            : (entry[field]?.join(', ') ?? '')
                                                                    }
                                                                    onChange={event =>
                                                                        updateModalities(
                                                                            index,
                                                                            field,
                                                                            event.target.value
                                                                        )
                                                                    }
                                                                    onBlur={() => setModalityDraft(undefined)}
                                                                    disabled={disabled}
                                                                />
                                                            </label>
                                                        ))}
                                                </div>
                                            </details>
                                        </div>
                                    </details>
                                )}
                            </div>
                        </Fragment>
                    )
                })}
            </div>
            {paged && (
                <Pagination
                    total={filteredEntries.length}
                    page={currentPage}
                    pageSize={MODEL_PAGE_SIZE}
                    onPageChange={nextPage => {
                        rememberPage()
                        setPage(nextPage)
                    }}
                />
            )}
            {!hideAddButton && addLabel && (
                <Button variant="secondary" size="sm" onClick={addEntry} disabled={disabled} className="align-start">
                    {addLabel}
                </Button>
            )}
        </div>
    )
}

import { toLocalDateTimeSecondsString } from '@/utils/format'
import { DAY_MS } from '@/utils/time/durations'
import { useCallback, useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styles from './DateRangePicker.module.scss'

interface DateRangePreset {
    key: string
    label: string
    from: Date
    to: Date
}

interface DateRangePickerProps {
    from: string
    to: string
    onChange: (from: string, to: string, presetKey?: string) => void
    presets?: DateRangePreset[]
    activePreset?: string
}

function buildDefaultPresets(t: (key: string) => string): DateRangePreset[] {
    const now = new Date()
    return [
        {
            key: '24h',
            label: t('usage_stats.range_24h'),
            from: new Date(now.getTime() - DAY_MS),
            to: now,
        },
        {
            key: '7d',
            label: t('usage_stats.range_7d'),
            from: new Date(now.getTime() - 7 * DAY_MS),
            to: now,
        },
        {
            key: '30d',
            label: t('usage_stats.range_30d'),
            from: new Date(now.getTime() - 30 * DAY_MS),
            to: now,
        },
        {
            key: 'all',
            label: t('usage_stats.range_all'),
            from: now,
            to: now,
        },
    ]
}

function asDateTimeInputValue(value: string): string {
    const date = new Date(value)
    if (!value || !Number.isFinite(date.getTime())) {
        return ''
    }
    const ms = date.getMilliseconds()
    return toLocalDateTimeSecondsString(date) + (ms ? `.${String(ms).padStart(3, '0')}` : '')
}

function parseDateTimeInputValue(date: string, time: string): string | null {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?$/.test(time)) {
        return null
    }
    const value = `${date}T${time}`
    // Date normalizes impossible dates and local times skipped by daylight saving.
    return asDateTimeInputValue(value).startsWith(value.split('.')[0]) ? value : null
}

function DateTimeField({
    value,
    label,
    hintId,
    onChange,
}: {
    value: string
    label: string
    hintId: string
    onChange: (value: string) => void
}) {
    const { t } = useTranslation()
    const errorId = useId()
    const [draft, setDraft] = useState<{ source: string; date: string; time: string; invalid: boolean } | null>(null)
    const display = asDateTimeInputValue(value)
    const [displayDate = '', displayTime = ''] = display.split('T')
    const editing = draft?.source === value ? draft : null
    if (draft && !editing) {
        setDraft(null)
    }
    const date = editing?.date ?? displayDate
    const time = editing?.time ?? displayTime
    const invalid = editing?.invalid || undefined
    const describedBy = invalid ? `${hintId} ${errorId}` : hintId

    const commit = (nextDate: string, nextTime: string) => {
        const next = parseDateTimeInputValue(nextDate, nextTime)
        if (!next) {
            setDraft({ source: value, date: nextDate, time: nextTime, invalid: true })
            return
        }
        setDraft(null)
        if (asDateTimeInputValue(next) !== display) {
            onChange(next)
        }
    }

    return (
        <div className={styles.dateField}>
            <span className={styles.dateFieldLabel}>{label}</span>
            <input
                type="date"
                className={styles.dateInput}
                value={date}
                onChange={event => commit(event.currentTarget.value, time)}
                aria-label={t('usage_stats.range_date_part', { bound: label })}
                aria-invalid={invalid}
                aria-describedby={invalid ? errorId : undefined}
            />
            <input
                type="text"
                className={styles.dateInput}
                value={time}
                placeholder="HH:mm:ss"
                onChange={event => setDraft({ source: value, date, time: event.currentTarget.value, invalid: false })}
                onBlur={() => {
                    if (editing) {
                        commit(date, time)
                    }
                }}
                onKeyDown={event => {
                    if (event.key === 'Enter') {
                        event.preventDefault()
                        commit(date, time)
                    }
                }}
                aria-label={t('usage_stats.range_time_part', { bound: label })}
                aria-invalid={invalid}
                aria-describedby={describedBy}
            />
            {invalid && (
                <span className={styles.dateError} id={errorId} role="alert">
                    {t('usage_stats.range_date_time_invalid')}
                </span>
            )}
        </div>
    )
}

export function DateRangePicker({ from, to, onChange, presets, activePreset }: DateRangePickerProps) {
    const { t } = useTranslation()
    const hintId = useId()

    const defaultPresets = useMemo(() => buildDefaultPresets(t), [t])
    const effectivePresets = presets ?? defaultPresets

    const handlePreset = useCallback(
        (preset: DateRangePreset) => {
            const current = presets ? preset : buildDefaultPresets(t).find(entry => entry.key === preset.key)!
            onChange(current.key === 'all' ? '' : current.from.toISOString(), current.to.toISOString(), current.key)
        },
        [onChange, presets, t]
    )

    const displayFrom = asDateTimeInputValue(from)
    const displayTo = asDateTimeInputValue(to)

    return (
        <div className={styles.container}>
            <div className={styles.dateInputs}>
                <DateTimeField
                    value={from}
                    label={t('usage_stats.range_from')}
                    hintId={hintId}
                    onChange={value => onChange(value, to)}
                />
                <DateTimeField
                    value={to}
                    label={t('usage_stats.range_to')}
                    hintId={hintId}
                    onChange={value => onChange(from, value)}
                />
            </div>
            <div className={styles.presets}>
                {effectivePresets.map(preset => {
                    const isActive = activePreset === preset.key
                    let title = preset.label
                    if (isActive && displayFrom) {
                        title = `${displayFrom} ~ ${displayTo}`
                    } else if (!isActive && preset.key !== 'all') {
                        const from = toLocalDateTimeSecondsString(preset.from)
                        const to = toLocalDateTimeSecondsString(preset.to)
                        title = `${from} ~ ${to}`
                    }
                    return (
                        <button
                            key={preset.key}
                            type="button"
                            className={isActive ? styles.presetActive : styles.preset}
                            onClick={() => handlePreset(preset)}
                            title={title}
                        >
                            {preset.label}
                        </button>
                    )
                })}
            </div>
            <span className={styles.dateHint} id={hintId}>
                {t('usage_stats.range_date_time_hint')}
            </span>
        </div>
    )
}

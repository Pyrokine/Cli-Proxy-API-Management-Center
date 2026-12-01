import { toLocalDateTimeSecondsString } from '@/utils/format'
import { DAY_MS } from '@/utils/time/durations'
import { type ChangeEvent, useCallback, useMemo } from 'react'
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
    if (!/(?:Z|[+-]\d{2}:?\d{2})$/.test(value)) {
        return value
    }
    const date = new Date(value)
    return Number.isFinite(date.getTime()) ? toLocalDateTimeSecondsString(date) : ''
}

export function DateRangePicker({ from, to, onChange, presets, activePreset }: DateRangePickerProps) {
    const { t } = useTranslation()

    const defaultPresets = useMemo(() => buildDefaultPresets(t), [t])
    const effectivePresets = presets ?? defaultPresets

    const handleFromChange = useCallback(
        (e: ChangeEvent<HTMLInputElement>) => {
            onChange(e.target.value, to)
        },
        [onChange, to]
    )

    const handleToChange = useCallback(
        (e: ChangeEvent<HTMLInputElement>) => {
            onChange(from, e.target.value)
        },
        [onChange, from]
    )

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
                <input
                    type="datetime-local"
                    className={styles.dateInput}
                    value={displayFrom}
                    step={1}
                    onChange={handleFromChange}
                    aria-label={t('usage_stats.range_from')}
                />
                <span className={styles.separator}>–</span>
                <input
                    type="datetime-local"
                    className={styles.dateInput}
                    value={displayTo}
                    step={1}
                    onChange={handleToChange}
                    aria-label={t('usage_stats.range_to')}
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
        </div>
    )
}

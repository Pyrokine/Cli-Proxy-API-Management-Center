import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Input } from '@/components/ui/Input'
import { ToggleSwitch } from '@/components/ui/ToggleSwitch'
import { parseVisualConfigInteger, VISUAL_INTEGER_FIELDS } from '@/hooks/visualConfigCodec'
import { apiClient } from '@/services/api/client'
import { usageApi, type UsageDBSize, type UsageRetention } from '@/services/api/usage'
import { useNotificationStore } from '@/stores'
import { formatDateTime, formatFileSize } from '@/utils/format'
import { useCallback, useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styles from './UsageRetentionCard.module.scss'

interface RetentionDraft {
    daysEnabled: boolean
    days: string
    maxDbSizeMb: string
    warningThresholdPct: string
}

const RETENTION_PRESETS = [7, 30, 90, 365]
const DISABLED_RETENTION_DAYS = -1
const DEFAULT_WARNING_THRESHOLD_PCT = 80

function toDraft(r: UsageRetention): RetentionDraft {
    return {
        daysEnabled: r.days > 0,
        days: r.days > 0 ? String(r.days) : '30',
        maxDbSizeMb: String(r.max_db_size_mb ?? 0),
        warningThresholdPct: String(r.warning_threshold_pct ?? DEFAULT_WARNING_THRESHOLD_PCT),
    }
}

function toPayload(d: RetentionDraft): Partial<UsageRetention> | null {
    const missingDays = d.daysEnabled && !d.days.trim()
    const missingCapacity = !d.maxDbSizeMb.trim() || !d.warningThresholdPct.trim()
    if (missingDays || missingCapacity) {
        return null
    }
    try {
        const limit = VISUAL_INTEGER_FIELDS.usageRetentionMaxDbSizeMb
        return {
            days: d.daysEnabled
                ? parseVisualConfigInteger(d.days, 1, Number.MAX_SAFE_INTEGER)
                : DISABLED_RETENTION_DAYS,
            max_db_size_mb: parseVisualConfigInteger(d.maxDbSizeMb, limit.minimum, limit.maximum),
            warning_threshold_pct: parseVisualConfigInteger(d.warningThresholdPct, 1, 100),
        }
    } catch {
        return null
    }
}

function hasChanged(payload: Partial<UsageRetention>, retention: UsageRetention): boolean {
    const retentionDays = retention.days > 0 ? retention.days : DISABLED_RETENTION_DAYS
    return (
        payload.days !== retentionDays ||
        payload.max_db_size_mb !== (retention.max_db_size_mb ?? 0) ||
        payload.warning_threshold_pct !== (retention.warning_threshold_pct ?? DEFAULT_WARNING_THRESHOLD_PCT)
    )
}

export function UsageStorageStatus() {
    const { t, i18n } = useTranslation()
    const [size, setSize] = useState<UsageDBSize | null>()
    const [refresh, setRefresh] = useState(0)
    useEffect(() => {
        const controller = new AbortController()
        const { signal } = controller
        usageApi.getDBSize({ signal }).then(
            result => {
                if (!signal.aborted) {
                    setSize(result)
                }
            },
            () => {
                if (!signal.aborted) {
                    setSize(null)
                }
            }
        )
        return () => controller.abort()
    }, [refresh])

    const storage = size?.storage
    const unavailable = !storage?.persistent
    const unhealthy = storage?.state === 'error' || storage?.state === 'capped'
    const memoryFallback = storage?.state === 'error' && unavailable && storage.statistics_enabled
    const memoryClass = storage?.state === 'memory' ? styles.warning : undefined

    const refreshButton = (
        <Button
            variant="ghost"
            size="sm"
            disabled={size === undefined}
            onClick={() => {
                setSize(undefined)
                setRefresh(value => value + 1)
            }}
        >
            {t('common.refresh')}
        </Button>
    )
    return (
        <Card title={t('storage_tools.title')} extra={refreshButton}>
            <div className={styles.form} role="status">
                {size === undefined && t('common.loading')}
                {size !== undefined && !storage && (
                    <div className={styles.warning}>
                        {t(size ? 'storage_tools.unknown' : 'storage_tools.read_failed')}
                    </div>
                )}
                {storage && (
                    <>
                        <div className={unhealthy ? styles.warningDanger : memoryClass}>
                            {t(`storage_tools.${storage.state}`)}
                            {memoryFallback && <> · {t('storage_tools.memory')}</>}
                        </div>
                        {size && storage.persistent && (
                            <div className={styles.dbSizeRow}>
                                <span className={styles.dbSizeLabel}>{t('usage_stats.retention_db_size')}</span>
                                <span className={styles.dbSizeValue}>
                                    {formatFileSize(size.size_bytes)}
                                    {size.max_size_bytes ? ` / ${formatFileSize(size.max_size_bytes)}` : ''}
                                </span>
                            </div>
                        )}
                        {storage.last_write_failure && (
                            <div className={styles.warning}>
                                {t('storage_tools.failure', {
                                    time: formatDateTime(storage.last_write_failure, i18n.language),
                                    count: storage.rejected_events,
                                })}
                            </div>
                        )}
                        {storage.pending_events > 0 && (
                            <div className={styles.hint}>
                                {t('storage_tools.pending', { count: storage.pending_events })}
                            </div>
                        )}
                        {(unavailable || unhealthy) && (
                            <div className={styles.hint}>
                                {t(unavailable ? 'storage_tools.limit_unavailable' : 'storage_tools.limit_warning')}
                            </div>
                        )}
                    </>
                )}
            </div>
        </Card>
    )
}

export function UsageRetentionCard() {
    const { t } = useTranslation()
    const { showNotification, showConfirmation } = useNotificationStore()
    const fieldId = useId()
    const [retention, setRetention] = useState<UsageRetention | null>(null)
    const [dbSize, setDbSize] = useState<number | null>(null)
    const [dbMaxSize, setDbMaxSize] = useState<number | null>(null)
    const [dbSizeWarning, setDbSizeWarning] = useState(false)
    const [dbSizeCapped, setDbSizeCapped] = useState(false)
    const [loadError, setLoadError] = useState<string | null>(null)
    const [loading, setLoading] = useState(false)
    const [saving, setSaving] = useState(false)
    const [trimming, setTrimming] = useState(false)
    const [draft, setDraft] = useState<RetentionDraft>({
        daysEnabled: false,
        days: '30',
        maxDbSizeMb: '0',
        warningThresholdPct: String(DEFAULT_WARNING_THRESHOLD_PCT),
    })

    const validPayload = toPayload(draft)
    const canTrim = retention && validPayload && !hasChanged(validPayload, retention)

    const loadRetention = useCallback(async () => {
        setLoading(true)
        setLoadError(null)
        try {
            const [data, sizeRes] = await Promise.all([
                usageApi.getRetention(),
                usageApi.getDBSize().catch((error: unknown) => {
                    setLoadError(
                        `${t('notification.load_failed')}: ${error instanceof Error ? error.message : String(error)}`
                    )
                    return null
                }),
            ])
            setRetention(sizeRes?.storage?.persistent === false ? null : data)
            setDraft(toDraft(data))
            setDbSize(sizeRes?.size_bytes ?? null)
            setDbMaxSize(sizeRes?.max_size_bytes ?? null)
            setDbSizeWarning(Boolean(sizeRes?.warning))
            setDbSizeCapped(Boolean(sizeRes?.capped))
        } catch (error: unknown) {
            setLoadError(`${t('notification.load_failed')}: ${error instanceof Error ? error.message : String(error)}`)
        } finally {
            setLoading(false)
        }
    }, [t])

    useEffect(() => {
        queueMicrotask(loadRetention)
    }, [loadRetention])

    const handleSave = async () => {
        if (!validPayload) {
            showNotification(t('usage_stats.retention_invalid'), 'error')
            return
        }
        setSaving(true)
        try {
            const result = await usageApi.putRetention(validPayload)
            const updated: UsageRetention = {
                days: result.days ?? retention?.days ?? 0,
                max_db_size_mb: result.max_db_size_mb ?? retention?.max_db_size_mb ?? 0,
                warning_threshold_pct:
                    result.warning_threshold_pct ?? retention?.warning_threshold_pct ?? DEFAULT_WARNING_THRESHOLD_PCT,
            }
            setRetention(updated)
            setDraft(current => (current === draft ? toDraft(updated) : current))
            showNotification(t('usage_stats.retention_saved'), 'success')
            try {
                const size = await usageApi.getDBSize()
                setDbSize(size.size_bytes)
                setDbMaxSize(size.max_size_bytes ?? null)
                setDbSizeWarning(Boolean(size.warning))
                setDbSizeCapped(Boolean(size.capped))
                setLoadError(null)
            } catch (error: unknown) {
                setDbSize(null)
                setDbMaxSize(null)
                setDbSizeWarning(false)
                setDbSizeCapped(false)
                setLoadError(
                    t('usage_stats.retention_saved_size_failed', {
                        error: error instanceof Error ? error.message : String(error),
                    })
                )
            }
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : ''
            showNotification(`${t('usage_stats.retention_save_failed')}${message ? `: ${message}` : ''}`, 'error')
        } finally {
            setSaving(false)
        }
    }

    const handleTrim = async () => {
        const generation = apiClient.getAuthGeneration()
        const previewChanged = (error: unknown) =>
            (error as { data?: { error?: string } } | null)?.data?.error === 'usage_trim_preview_changed'
        setTrimming(true)
        try {
            const preview = await usageApi.trimPreview()
            if (generation !== apiClient.getAuthGeneration()) {
                return
            }
            if (preview.files_count === 0) {
                showNotification(t('usage_stats.trim_confirm_empty'), 'info')
                return
            }

            const previewId = preview.preview_id
            const validCutoff = preview.cutoff && Number.isFinite(Date.parse(preview.cutoff))
            const positiveCount = (value: number | undefined) =>
                typeof value === 'number' && Number.isSafeInteger(value) && value > 0
            const validScope = validCutoff && positiveCount(preview.days) && positiveCount(preview.event_count)
            if (!previewId?.trim() || !validScope) {
                showNotification(t('storage_tools.trim_unsupported'), 'error')
                return
            }
            const dates = t('usage_stats.trim_confirm_message', {
                count: preview.files_count,
                size: formatFileSize(preview.total_size_bytes),
                from: preview.date_range?.oldest ?? '—',
                to: preview.date_range?.newest ?? '—',
            })
            const scope = t('storage_tools.trim_scope', {
                count: preview.event_count,
                days: preview.days,
                cutoff: preview.cutoff,
            })

            showConfirmation({
                title: t('usage_stats.trim_confirm_title'),
                message: `${scope}\n${dates}`,
                variant: 'danger',
                confirmText: t('usage_stats.retention_trim'),
                cancelText: t('common.cancel'),
                onConfirm: async () => {
                    if (generation !== apiClient.getAuthGeneration()) {
                        return
                    }
                    try {
                        const result = await usageApi.triggerTrim(previewId, readback => {
                            if (generation !== apiClient.getAuthGeneration()) {
                                return
                            }
                            const size = 'data' in readback ? readback.data : null
                            setDbSize(size?.size_bytes ?? null)
                            setDbMaxSize(size?.max_size_bytes ?? null)
                            setDbSizeWarning(Boolean(size?.warning))
                            setDbSizeCapped(Boolean(size?.capped))
                            setLoadError(
                                'error' in readback
                                    ? t('usage_stats.trim_size_failed', {
                                          error: readback.error,
                                      })
                                    : null
                            )
                        })
                        if (generation !== apiClient.getAuthGeneration()) {
                            return
                        }
                        const message =
                            typeof result.deleted === 'number'
                                ? t('usage_stats.trim_success_deleted', { count: result.deleted })
                                : t('usage_stats.trim_success')
                        showNotification(message, 'success')
                    } catch (error: unknown) {
                        if (generation === apiClient.getAuthGeneration()) {
                            if (previewChanged(error)) {
                                showNotification(t('storage_tools.trim_changed'), 'warning')
                                return
                            }
                            const detail = error instanceof Error ? error.message : String(error)
                            showNotification(`${t('usage_stats.trim_failed')}: ${detail}`, 'error')
                            throw error
                        }
                    }
                },
            })
        } catch (err: unknown) {
            if (generation !== apiClient.getAuthGeneration()) {
                return
            }
            if (previewChanged(err)) {
                showNotification(t('storage_tools.trim_changed'), 'warning')
                return
            }
            const message = err instanceof Error ? err.message : ''
            showNotification(`${t('usage_stats.trim_preview_failed')}${message ? `: ${message}` : ''}`, 'error')
        } finally {
            setTrimming(false)
        }
    }

    return (
        <Card
            title={t('usage_stats.retention_title')}
            extra={
                <Button
                    variant="secondary"
                    size="sm"
                    onClick={handleTrim}
                    loading={trimming}
                    disabled={loading || saving || !canTrim}
                >
                    {t('usage_stats.retention_trim')}
                </Button>
            }
        >
            {loadError && (
                <div className="error-box" role="alert">
                    {loadError}
                </div>
            )}
            {retention && !validPayload && (
                <div className="error-box" role="alert">
                    {t('usage_stats.retention_invalid')}
                </div>
            )}
            {loading && <div className={styles.hint}>{t('common.loading')}</div>}
            {!loading && !retention && <div className={styles.hint}>{t('usage_stats.retention_unavailable')}</div>}
            {!loading && retention && (
                <div className={styles.form}>
                    {dbSize !== null && (
                        <div className={styles.dbSizeRow}>
                            <span className={styles.dbSizeLabel}>{t('usage_stats.retention_db_size')}</span>
                            <span className={styles.dbSizeValue}>
                                {formatFileSize(dbSize)}
                                {dbMaxSize !== null && dbMaxSize > 0 ? ` / ${formatFileSize(dbMaxSize)}` : ''}
                            </span>
                        </div>
                    )}
                    {dbSizeCapped && (
                        <div className={styles.warningDanger}>{t('usage_stats.retention_db_size_capped')}</div>
                    )}
                    {!dbSizeCapped && dbSizeWarning && (
                        <div className={styles.warning}>{t('usage_stats.retention_db_size_warning')}</div>
                    )}
                    <div className={styles.field}>
                        <div className={styles.fieldHeader}>
                            <label
                                id={`${fieldId}-days-label`}
                                htmlFor={`${fieldId}-days-enabled`}
                                className={styles.label}
                            >
                                {t('usage_stats.retention_days')}
                            </label>
                            <ToggleSwitch
                                id={`${fieldId}-days-enabled`}
                                checked={draft.daysEnabled}
                                onChange={enabled => setDraft(d => ({ ...d, daysEnabled: enabled }))}
                            />
                        </div>
                        {draft.daysEnabled ? (
                            <>
                                <div className={styles.presets}>
                                    {RETENTION_PRESETS.map(preset => (
                                        <Button
                                            key={preset}
                                            variant={parseInt(draft.days, 10) === preset ? 'primary' : 'secondary'}
                                            size="sm"
                                            onClick={() => setDraft(d => ({ ...d, days: String(preset) }))}
                                        >
                                            {t('usage_stats.retention_preset_days', { count: preset })}
                                        </Button>
                                    ))}
                                </div>
                                <Input
                                    aria-labelledby={`${fieldId}-days-label`}
                                    aria-describedby={`${fieldId}-days-hint`}
                                    type="number"
                                    min={1}
                                    step={1}
                                    value={draft.days}
                                    onChange={e => setDraft(d => ({ ...d, days: e.target.value }))}
                                    className={styles.input}
                                />
                            </>
                        ) : (
                            <span className={styles.disabledHint}>{t('usage_stats.retention_days_disabled')}</span>
                        )}
                        <span id={`${fieldId}-days-hint`} className={styles.hint}>
                            {t('usage_stats.retention_days_hint')}
                        </span>
                    </div>

                    {!draft.daysEnabled && (
                        <div className={styles.warning}>{t('usage_stats.retention_no_trim_warning')}</div>
                    )}

                    <div className={styles.field}>
                        <label htmlFor={`${fieldId}-max-size`} className={styles.label}>
                            {t('usage_stats.retention_max_db_size')}
                        </label>
                        <Input
                            id={`${fieldId}-max-size`}
                            aria-describedby={`${fieldId}-max-size-hint`}
                            type="number"
                            min={0}
                            step={1}
                            value={draft.maxDbSizeMb}
                            onChange={e => setDraft(d => ({ ...d, maxDbSizeMb: e.target.value }))}
                            className={styles.input}
                        />
                        <span id={`${fieldId}-max-size-hint`} className={styles.hint}>
                            {t('usage_stats.retention_max_db_size_hint')}
                        </span>
                    </div>

                    <div className={styles.field}>
                        <label htmlFor={`${fieldId}-warning-threshold`} className={styles.label}>
                            {t('usage_stats.retention_warning_threshold')}
                        </label>
                        <Input
                            id={`${fieldId}-warning-threshold`}
                            aria-describedby={`${fieldId}-warning-threshold-hint`}
                            type="number"
                            min={1}
                            max={100}
                            step={1}
                            value={draft.warningThresholdPct}
                            onChange={e => setDraft(d => ({ ...d, warningThresholdPct: e.target.value }))}
                            className={styles.input}
                        />
                        <span id={`${fieldId}-warning-threshold-hint`} className={styles.hint}>
                            {t('usage_stats.retention_warning_threshold_hint')}
                        </span>
                    </div>

                    <div className={styles.actions}>
                        <Button
                            variant="primary"
                            size="sm"
                            onClick={handleSave}
                            loading={saving}
                            disabled={!validPayload || !hasChanged(validPayload, retention) || trimming}
                        >
                            {t('usage_stats.retention_save')}
                        </Button>
                    </div>
                </div>
            )}
        </Card>
    )
}

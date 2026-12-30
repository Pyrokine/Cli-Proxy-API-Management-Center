import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { type CostRecalculationStatus, modelPricesApi } from '@/services/api/modelPrices'
import { type CostReview, modelsApi } from '@/services/api/models'
import type { ApiError } from '@/types/api'
import { formatUsd } from '@/utils/usage'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styles from './CostRecalculationCard.module.scss'
import { CostRecalculationReview } from './CostRecalculationReview'
import { MaintenanceTaskTimes } from './MaintenanceTaskTimes'

interface CostRecalculationCardProps {
    refreshKey?: number
    embedded?: boolean
}

function progressValue(status: CostRecalculationStatus): number {
    const value = status.percent ?? 0
    return Math.max(0, Math.min(100, value))
}

function phaseLabel(status: CostRecalculationStatus, t: ReturnType<typeof useTranslation>['t']): string {
    if (status.status === 'ok') {
        return t('usage_stats.recalculate_complete')
    }
    if (status.status === 'error' || status.status === 'interrupted') {
        return t('usage_stats.recalculate_interrupted')
    }
    if (status.phase === 'day_rollup' || status.status === 'rolling_up') {
        return t('usage_stats.recalculate_phase_rollup')
    }
    return t('usage_stats.recalculate_phase_events')
}

export function CostRecalculationCard({ refreshKey = 0, embedded = false }: CostRecalculationCardProps) {
    const { t } = useTranslation()
    const [status, setStatus] = useState<CostRecalculationStatus | null>(null)
    const [loading, setLoading] = useState(true)
    const [starting, setStarting] = useState(false)
    const [requestError, setRequestError] = useState('')
    const [localRefreshKey, setLocalRefresh] = useState(0)
    const [startError, setStartError] = useState('')
    const [reviewing, setReviewing] = useState(false)

    useEffect(() => {
        const controller = new AbortController()
        let timer: ReturnType<typeof setTimeout> | null = null
        const activeIntervalMs = 1500
        const idleIntervalMs = 5000

        const poll = async () => {
            let interval = idleIntervalMs
            try {
                const next = await modelPricesApi.getRecalculationStatus({ signal: controller.signal })
                if (controller.signal.aborted) {
                    return
                }
                setStatus(next)
                setRequestError('')
                interval = next.running ? activeIntervalMs : idleIntervalMs
            } catch (err: unknown) {
                if (!controller.signal.aborted) {
                    setRequestError(
                        t('usage_stats.maintenance_status_failed', {
                            error: err instanceof Error ? err.message : String(err),
                        })
                    )
                }
            } finally {
                if (!controller.signal.aborted) {
                    setLoading(false)
                    timer = setTimeout(poll, interval)
                }
            }
        }

        void poll()
        return () => {
            controller.abort()
            if (timer !== null) {
                clearTimeout(timer)
            }
        }
    }, [localRefreshKey, refreshKey, t])

    const start = async (review?: CostReview) => {
        setStarting(true)
        setStartError('')
        try {
            const next = review ? await modelsApi.confirmCosts(review) : await modelPricesApi.startRecalculation()
            setStatus(next)
            setLocalRefresh(value => value + 1)
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err)
            setStartError(
                (err as ApiError)?.status === 412
                    ? t('prices_tools.stale')
                    : `${t('usage_stats.recalculate_failed')}: ${message}`
            )
        } finally {
            setStarting(false)
            if (review) {
                setReviewing(false)
            }
        }
    }

    const running = Boolean(status?.running)
    const resumable = status?.resumable || status?.status === 'interrupted' || status?.status === 'error'
    const totalEvents = status?.total_events ?? 0
    const processedEvents = status?.processed_events ?? 0
    const progress = progressValue(status ?? { status: 'idle', running: false })
    const taskHeading = running ? 'usage_stats.recalculate_current_task' : 'usage_stats.recalculate_latest_task'
    const isRollup = status?.phase === 'day_rollup' || status?.status === 'rolling_up'
    const isComplete = status?.status === 'ok'
    const compact = !embedded && !running && !requestError && !startError && (isComplete || status?.status === 'idle')
    const result = isComplete
        ? t('usage_stats.recalculate_success', {
              days: status.recalculated_days ?? 0,
              cost: formatUsd(status.total_cost ?? 0),
          })
        : t('usage_stats.recalculate_idle')

    const action = (
        <Button
            variant="secondary"
            size="sm"
            onClick={() => setReviewing(true)}
            loading={starting}
            disabled={running || loading}
        >
            {resumable ? t('prices_tools.review_again') : t('prices_tools.preview')}
        </Button>
    )
    const content = (
        <div className={styles.content}>
            <p className={styles.description}>{t('prices_tools.review_all')}</p>
            {requestError && (
                <span className={styles.error} role="alert">
                    {requestError}
                </span>
            )}
            {startError && (
                <span className={styles.error} role="alert">
                    {startError}
                </span>
            )}
            {loading && !status && <span className={styles.hint}>{t('common.loading')}</span>}
            {status && status.status !== 'idle' && (
                <>
                    <div className={styles.progress} role="status">
                        <div className={styles.progressHeader}>
                            <span>
                                {t(taskHeading)} · {phaseLabel(status, t)}
                            </span>
                            <strong>{progress.toFixed(1)}%</strong>
                        </div>
                        <div
                            className={styles.progressBar}
                            role="progressbar"
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={progress}
                            aria-label={t('usage_stats.recalculate_title')}
                        >
                            <div className={styles.progressFill} style={{ width: `${progress}%` }} />
                        </div>
                        {isRollup ? (
                            <span className={styles.hint}>
                                {t('usage_stats.recalculate_days_progress', {
                                    done: status.rollup_done_days ?? 0,
                                    total: status.rollup_total_days ?? 0,
                                })}
                            </span>
                        ) : (
                            <span className={styles.hint}>
                                {t('usage_stats.recalculate_events_progress', {
                                    done: processedEvents,
                                    total: totalEvents,
                                    changed: status.changed_events ?? 0,
                                })}
                            </span>
                        )}
                        {isComplete && !compact && <span className={styles.complete}>{result}</span>}
                        {!isComplete && status.error && <span className={styles.error}>{status.error}</span>}
                        {status.resumed && <span className={styles.hint}>{t('usage_stats.recalculate_resumed')}</span>}
                        {!isComplete && status.restart_reason && (
                            <span className={styles.hint}>{status.restart_reason}</span>
                        )}
                    </div>
                    <MaintenanceTaskTimes
                        running={running}
                        startedAt={status.started_at}
                        completedAt={status.completed_at}
                    />
                </>
            )}
            {!compact && status?.status === 'idle' && <span className={styles.hint}>{result}</span>}
        </div>
    )

    const task = compact ? (
        <Card className={styles.compactTask}>
            <details>
                <summary>
                    <strong>{t('usage_stats.recalculate_title')}</strong>
                    <span role="status" className={isComplete ? styles.complete : styles.hint}>
                        {result}
                    </span>
                </summary>
                {content}
            </details>
            {action}
        </Card>
    ) : embedded ? (
        <section className={styles.taskSection}>
            <div className={styles.taskHeader}>
                <h3 className={styles.taskTitle}>{t('usage_stats.recalculate_title')}</h3>
                {action}
            </div>
            {content}
        </section>
    ) : (
        <Card title={t('usage_stats.recalculate_title')} extra={action}>
            {content}
        </Card>
    )
    return (
        <>
            {task}
            {reviewing && (
                <CostRecalculationReview
                    saving={starting}
                    onClose={() => setReviewing(false)}
                    onConfirm={start}
                    onLegacy={async () => {
                        await start()
                        setReviewing(false)
                    }}
                />
            )}
        </>
    )
}

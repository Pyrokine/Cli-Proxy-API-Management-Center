import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { apiClient } from '@/services/api/client'
import {
    type CostRecalculationScope,
    type CostReview,
    type ModelCatalogPatchRequest,
    modelsApi,
} from '@/services/api/models'
import { formatDateTime } from '@/utils/format'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styles from './CostRecalculationCard.module.scss'

interface Props {
    candidate?: ModelCatalogPatchRequest
    onClose: () => void
    onConfirm: (review: CostReview) => Promise<void>
    onLegacy?: () => Promise<void>
    saving: boolean
}

const PRICE_REVISION_PREFIX_LENGTH = 12

function matchesCostScope(requested: CostRecalculationScope, reported: CostRecalculationScope) {
    if (!reported || reported.model !== requested.model) {
        return false
    }
    return (['from', 'to'] as const).every(key => {
        const fromRequest = requested[key]
        const fromPreview = reported[key]
        return fromRequest && fromPreview
            ? Date.parse(fromRequest) === Date.parse(fromPreview)
            : fromRequest === fromPreview
    })
}

function microUsd(value: string) {
    const digits = value.replace(/^-/, '').padStart(7, '0')
    return `${value.startsWith('-') ? '−' : ''}$${digits.slice(0, -6)}.${digits.slice(-6)}`
}

export function CostRecalculationReview({ candidate, onClose, onConfirm, onLegacy, saving }: Props) {
    const { t, i18n } = useTranslation()
    const [from, setFrom] = useState('')
    const [to, setTo] = useState('')
    const [loading, setLoading] = useState(false)
    const [review, setReview] = useState<CostReview>()
    const [error, setError] = useState('')
    const [legacy, setLegacy] = useState(false)
    const current = useRef<AbortController | null>(null)
    const [generation] = useState(() => apiClient.getAuthGeneration())
    const result = review?.preview
    useEffect(() => () => current.current?.abort(), [])

    const preview = async () => {
        setReview(undefined)
        setError('')
        setLegacy(false)
        if (generation !== apiClient.getAuthGeneration()) {
            setError(t('common.connection_changed'))
            return
        }
        if (from && to && Date.parse(from) >= Date.parse(to)) {
            setError(t('prices_tools.range_invalid'))
            return
        }
        const controller = new AbortController()
        current.current = controller
        setLoading(true)
        try {
            const scope = {
                model: candidate?.name,
                from: from ? new Date(from).toISOString() : undefined,
                to: to ? new Date(to).toISOString() : undefined,
            }
            const response = await modelsApi.previewCosts(
                { scope, price: candidate?.price, clear_price: candidate?.clear_price },
                candidate?.revision,
                controller.signal
            )
            if (controller.signal.aborted) {
                return
            }
            if (generation !== apiClient.getAuthGeneration()) {
                setError(t('common.connection_changed'))
                return
            }
            if (!response?.preview?.revision || !response.catalog_revision || !response.preview.price_revision) {
                setError(t('model_management.default_update_revision_missing'))
                return
            }
            const revisionChanged = candidate && response.catalog_revision !== candidate.revision
            if (revisionChanged || !matchesCostScope(scope, response.preview.scope)) {
                setError(t('prices_tools.stale'))
                return
            }
            setReview(response)
        } catch (err: unknown) {
            const status = err && typeof err === 'object' && 'status' in err ? err.status : undefined
            const unsupported = status === 404 || status === 405
            const fullHistory = !from && !to && !candidate
            if (unsupported && onLegacy && fullHistory) {
                setLegacy(true)
                setError(t('prices_tools.legacy'))
            } else if (status === 412) {
                setError(t('prices_tools.stale'))
            } else {
                setError(`${t('prices_tools.preview_failed')}: ${err instanceof Error ? err.message : String(err)}`)
            }
        } finally {
            setLoading(false)
        }
    }

    const confirm = async () => {
        if (generation !== apiClient.getAuthGeneration()) {
            setError(t('common.connection_changed'))
            return
        }
        if (review) {
            await onConfirm(review)
        } else if (legacy && onLegacy) {
            await onLegacy()
        }
    }
    const saveOnly = result?.changed_events === 0
    const saveLabel = saveOnly ? 'common.save' : 'prices_tools.save_recalculate'
    const recalculateLabel = legacy ? 'prices_tools.confirm_all' : 'prices_tools.confirm'
    return (
        <Modal
            open
            title={t('prices_tools.review_title')}
            width={650}
            onClose={onClose}
            closeDisabled={saving}
            footer={
                <div className={styles.reviewActions}>
                    <Button variant="secondary" onClick={onClose} disabled={saving}>
                        {t('common.cancel')}
                    </Button>
                    <Button
                        variant={review || legacy ? 'secondary' : 'primary'}
                        onClick={preview}
                        disabled={saving}
                        loading={loading}
                    >
                        {t('prices_tools.preview')}
                    </Button>
                    {(review || legacy) && (
                        <Button onClick={confirm} loading={saving} disabled={loading || (!candidate && saveOnly)}>
                            {t(candidate ? saveLabel : recalculateLabel)}
                        </Button>
                    )}
                </div>
            }
        >
            <div className={styles.content}>
                <span className={styles.description}>
                    {candidate
                        ? t('prices_tools.review_model', { model: candidate.name })
                        : t('prices_tools.review_all')}
                </span>
                <div className={styles.reviewRange}>
                    <Input
                        type="datetime-local"
                        label={t('prices_tools.from')}
                        disabled={loading || saving}
                        value={from}
                        onChange={event => {
                            setFrom(event.target.value)
                            setReview(undefined)
                            setLegacy(false)
                            setError('')
                        }}
                    />
                    <Input
                        type="datetime-local"
                        label={t('prices_tools.to')}
                        disabled={loading || saving}
                        value={to}
                        onChange={event => {
                            setTo(event.target.value)
                            setReview(undefined)
                            setLegacy(false)
                            setError('')
                        }}
                    />
                </div>
                <span className={styles.hint}>{t('prices_tools.receipts')}</span>
                {error && (
                    <span className={styles.error} role="alert">
                        {error}
                    </span>
                )}
                {result && (
                    <div className={styles.content} role="status">
                        <strong>
                            {t('prices_tools.changes', { total: result.event_count, changed: result.changed_events })}
                        </strong>
                        {result.first_request && result.last_request && (
                            <span className={styles.hint}>
                                {formatDateTime(result.first_request, i18n.language)} –{' '}
                                {formatDateTime(result.last_request, i18n.language)}
                                {' · '}ID {result.min_event_id} – {result.max_event_id}
                            </span>
                        )}
                        <dl className={styles.taskTimes}>
                            <div>
                                <dt>{t('prices_tools.known_cost')}</dt>
                                <dd>
                                    {microUsd(result.before_micro)} → {microUsd(result.after_micro)}
                                </dd>
                            </div>
                            <div>
                                <dt>{t('prices_tools.delta')}</dt>
                                <dd>{microUsd(result.delta_micro)}</dd>
                            </div>
                            <div>
                                <dt>{t('model_management.price_status_unpriced')}</dt>
                                <dd>
                                    {result.unpriced_before} → {result.unpriced_after}
                                </dd>
                            </div>
                            <div>
                                <dt>{t('prices_tools.partial')}</dt>
                                <dd>
                                    {result.partial_before} → {result.partial_after}
                                </dd>
                            </div>
                        </dl>
                        <span className={styles.hint} title={result.price_revision}>
                            {t('usage_stats.request_events_pricing_revision')}:{' '}
                            {result.price_revision.slice(0, PRICE_REVISION_PREFIX_LENGTH)}
                        </span>
                    </div>
                )}
            </div>
        </Modal>
    )
}

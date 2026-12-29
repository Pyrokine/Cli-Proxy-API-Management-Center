import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { apiClient } from '@/services/api/client'
import { useAuthStore } from '@/stores'
import { formatDateTime } from '@/utils/format'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import styles from './SpeedObservations.module.scss'

type Group = {
    provider: string
    speed: 'fast' | 'ultrafast'
    sent: number
    confirmed: number
    different: number
    missing: number
    unrecognized: number
    reference: number
    min_multiplier?: number
    max_multiplier?: number
}

type Report = { available: false } | { available: true; model: string; from: string; to: string; groups: Group[] }

export function SpeedObservations({ model }: { model: string }) {
    const { t } = useTranslation()
    const generation = useAuthStore(() => apiClient.getAuthGeneration())
    const [active, setActive] = useState<number>()
    return (
        <>
            <Button type="button" size="xs" variant="ghost" onClick={() => setActive(generation)}>
                {t('speed_tools.open')}
            </Button>
            {active !== undefined && active === generation && (
                <SpeedReport key={model} model={model} close={() => setActive(undefined)} />
            )}
        </>
    )
}

function SpeedReport({ model, close }: { model: string; close: () => void }) {
    const { t, i18n } = useTranslation()
    const [report, setReport] = useState<Report | null>()
    const [reload, setReload] = useState(0)
    useEffect(() => {
        const controller = new AbortController()
        const { signal } = controller
        const generation = apiClient.getAuthGeneration()
        const current = () => !signal.aborted && generation === apiClient.getAuthGeneration()
        apiClient.get<Report>('/usage/speed-observations', { params: { model }, signal }).then(
            result => {
                if (!current()) {
                    return
                }
                if (result?.available === false) {
                    setReport(result)
                    return
                }
                if (result?.available !== true || result.model !== model) {
                    setReport(null)
                    return
                }
                const validRange = Date.parse(result.from) < Date.parse(result.to)
                const validGroups =
                    Array.isArray(result.groups) &&
                    result.groups.every(row => {
                        if (typeof row?.provider !== 'string' || (row.speed !== 'fast' && row.speed !== 'ultrafast')) {
                            return false
                        }
                        const counts = [
                            row.sent,
                            row.confirmed,
                            row.different,
                            row.missing,
                            row.unrecognized,
                            row.reference,
                        ]
                        return counts.every(count => Number.isSafeInteger(count) && count >= 0)
                    })
                setReport(validRange && validGroups ? result : null)
            },
            () => {
                if (current()) {
                    setReport(null)
                }
            }
        )
        return () => controller.abort()
    }, [model, reload])

    const renderReport = () => {
        if (report === undefined) {
            return t('common.loading')
        }
        if (report === null) {
            return <div role="alert">{t('speed_tools.error')}</div>
        }
        if (!report.available) {
            return t('speed_tools.unavailable')
        }
        return (
            <>
                <div>
                    {formatDateTime(report.from, i18n.language)} – {formatDateTime(report.to, i18n.language)}
                </div>
                {report.groups.length === 0 ? (
                    t('speed_tools.empty')
                ) : (
                    <>
                        <p>{t('speed_tools.scope')}</p>
                        <div className={styles.scroll} tabIndex={0} role="region" aria-label={t('speed_tools.open')}>
                            <table>
                                <thead>
                                    <tr>
                                        {[
                                            'channel',
                                            'sent',
                                            'confirmed',
                                            'different',
                                            'missing',
                                            'unrecognized',
                                            'reference',
                                        ].map(key => (
                                            <th key={key} scope="col">
                                                {t(`speed_tools.${key}`)}
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {report.groups.map(row => (
                                        <tr key={`${row.provider}:${row.speed}`}>
                                            <th scope="row">
                                                {row.provider || '—'} · {row.speed === 'fast' ? 'Fast' : 'Ultrafast'}
                                            </th>
                                            <td>{row.sent}</td>
                                            <td>{row.confirmed}</td>
                                            <td>{row.different}</td>
                                            <td>{row.missing}</td>
                                            <td>{row.unrecognized}</td>
                                            <td>
                                                {row.reference}
                                                {row.min_multiplier && (
                                                    <span>
                                                        {' '}
                                                        · ×{row.min_multiplier}
                                                        {row.max_multiplier !== row.min_multiplier &&
                                                            `–${row.max_multiplier}`}
                                                    </span>
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        <p>{t('speed_tools.reference_hint')}</p>
                    </>
                )}
                {!model.includes(',') && (
                    <Link
                        onClick={close}
                        to={`/usage?${new URLSearchParams({
                            model,
                            from: report.from,
                            to: new Date(Date.parse(report.to) - 1).toISOString().replace('Z', '999999Z'),
                            status: 'success',
                        })}`}
                    >
                        {t('speed_tools.details')}
                    </Link>
                )}
            </>
        )
    }

    return (
        <Modal open title={t('speed_tools.title', { model })} onClose={close} width={860}>
            <div className={styles.report} role="status">
                {renderReport()}
                {report !== undefined && (
                    <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                            setReport(undefined)
                            setReload(value => value + 1)
                        }}
                    >
                        {t(report === null ? 'common.retry' : 'common.refresh')}
                    </Button>
                )}
            </div>
        </Modal>
    )
}

import { apiClient } from '@/services/api/client'
import { type InFlightSnapshot, updateApi } from '@/services/api/update'
import type { ApiError } from '@/types'
import { formatDurationMs } from '@/utils/usage'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styles from './VersionHistoryModal.module.scss'

type Observation = InFlightSnapshot | 'loading' | 'unknown' | 'timeout' | 'failed'

export function VersionHistoryModalInFlight({ authGeneration }: { authGeneration: number }) {
    const { t, i18n } = useTranslation()
    const [observation, setObservation] = useState<Observation>('loading')

    useEffect(() => {
        const controller = new AbortController()
        const current = () => !controller.signal.aborted && authGeneration === apiClient.getAuthGeneration()
        let timer: ReturnType<typeof setTimeout>
        const refresh = async () => {
            if (!current()) {
                return
            }
            try {
                const snapshot = await updateApi.inFlight(controller.signal)
                if (!current()) {
                    return
                }
                setObservation(snapshot ?? 'unknown')
                if (!snapshot) {
                    return
                }
            } catch (error) {
                if (!current()) {
                    return
                }
                const { status, code } = (error ?? {}) as Partial<ApiError>
                if (status === 401 || status === 403 || status === 404) {
                    setObservation('unknown')
                    return
                }
                const clientTimeout = code === 'ECONNABORTED' || code === 'ETIMEDOUT'
                const serverTimeout = status === 408 || status === 504
                setObservation(clientTimeout || serverTimeout ? 'timeout' : 'failed')
            }
            timer = setTimeout(refresh, 2000)
        }
        void refresh()
        return () => {
            controller.abort()
            clearTimeout(timer)
        }
    }, [authGeneration])

    return (
        <div className={styles.inFlight} role="status">
            <strong>{t('daily_tools.in_flight')}</strong>
            {typeof observation === 'string' ? (
                <span>{t(`daily_tools.in_flight_${observation}`)}</span>
            ) : (
                <>
                    <span>{observation.count}</span>
                    {observation.count > 0 && (
                        <>
                            <span>
                                {t('daily_tools.longest', {
                                    duration: formatDurationMs(observation.longestMs, {
                                        locale: i18n.language,
                                        invalidText: t('system_info.version_unknown'),
                                    }),
                                })}
                            </span>
                            <span>
                                {observation.providers
                                    .map(([name, count]) => `${name || t('daily_tools.awaiting_route')}: ${count}`)
                                    .join(' · ')}
                            </span>
                        </>
                    )}
                </>
            )}
        </div>
    )
}

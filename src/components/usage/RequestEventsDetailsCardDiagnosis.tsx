import { formatDurationMs } from '@/utils/usage'
import styles from './RequestEventsDetailsCard.module.scss'
import {
    attemptTarget,
    type Diagnosis,
    diagnosisSummary,
    failureText,
    knownTime,
    positiveOrZero,
    responseSources,
    type Translate,
} from './RequestEventsDetailsCardMetrics'

export function RequestDiagnosisDetails({
    diagnosis,
    failed,
    lang,
    t,
}: {
    diagnosis: Diagnosis
    failed: boolean
    lang: string
    t: Translate
}) {
    const attempts = Array.isArray(diagnosis.attempts) ? diagnosis.attempts : []
    const omitted = positiveOrZero(diagnosis.omitted) ? diagnosis.omitted : 0
    const received = knownTime(diagnosis.received_at, lang)
    const duration = (value?: number) => (positiveOrZero(value) ? formatDurationMs(value, { locale: lang }) : '')
    return (
        <section className={styles.requestDiagnosis}>
            <h3>{t('diagnosis_tools.title')}</h3>
            <strong>
                {t(failed ? 'stats.failure' : 'stats.success')} · {diagnosisSummary(diagnosis, failed, lang, t)}
            </strong>
            <div className={styles.attemptMetrics}>
                {received && (
                    <span>
                        {t('diagnosis_tools.received')}: {received}
                    </span>
                )}
                {positiveOrZero(diagnosis.routing_ms) && (
                    <span>
                        {t('diagnosis_tools.before_dispatch')}: {duration(diagnosis.routing_ms)}
                    </span>
                )}
            </div>
            {omitted > 0 && <p>{t('diagnosis_tools.omitted', { count: omitted })}</p>}
            {attempts.length > 0 && (
                <ol start={omitted + 1}>
                    {attempts.map((attempt, index) => {
                        if (!attempt || typeof attempt !== 'object') {
                            return <li key={index}>{t('diagnosis_tools.unknown')}</li>
                        }
                        const attemptFailed = attempt.outcome === 'failed'
                        const result = attemptFailed ? 'stats.failure' : 'diagnosis_tools.unknown'
                        const outcome = t(attempt.outcome === 'completed' ? 'stats.success' : result)
                        let transport = ''
                        if (attempt.transport === 'http') {
                            transport = 'HTTP'
                        } else if (attempt.transport === 'websocket') {
                            transport = 'WebSocket'
                        } else if (attempt.transport === 'websocket_relay') {
                            transport = t('speed_tools.relay')
                        }
                        const speed =
                            attempt.sent_speed && ['fast', 'standard', 'ultrafast'].includes(attempt.sent_speed)
                                ? t(`usage_stats.request_events_speed_${attempt.sent_speed}`)
                                : ''
                        const label = [
                            attempt.provider,
                            attempt.model,
                            transport,
                            ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(attempt.method ?? '')
                                ? attempt.method
                                : '',
                            speed ? `${t('usage_stats.request_events_sent_tier')}: ${speed}` : '',
                            outcome,
                            failureText(attempt, attemptFailed, lang, t),
                        ]
                            .filter(value => typeof value === 'string' && value)
                            .join(' · ')
                        const initial = attemptTarget(attempt.upstream_url)
                        const response = attemptTarget(attempt.response_url)
                        const source = attempt.response_url_source
                        return (
                            <li key={index}>
                                <strong>{label}</strong>
                                <div className={styles.attemptMetrics}>
                                    {knownTime(attempt.started_at, lang)}
                                    {positiveOrZero(attempt.headers_ms) && (
                                        <span>
                                            {t('diagnosis_tools.headers')}: {duration(attempt.headers_ms)}
                                        </span>
                                    )}
                                    {positiveOrZero(attempt.first_output_ms) && (
                                        <span>
                                            {t('diagnosis_tools.output')}: {duration(attempt.first_output_ms)}
                                        </span>
                                    )}
                                    {positiveOrZero(attempt.generation_ms) && (
                                        <span>
                                            {t('diagnosis_tools.generation')}: {duration(attempt.generation_ms)}
                                        </span>
                                    )}
                                    {positiveOrZero(attempt.duration_ms) && (
                                        <span>
                                            {t('diagnosis_tools.attempt_duration')}: {duration(attempt.duration_ms)}
                                        </span>
                                    )}
                                </div>
                                {initial && (
                                    <div>
                                        {t('usage_stats.request_events_upstream_url')}: {initial}
                                    </div>
                                )}
                                {response && (
                                    <div>
                                        {t('usage_stats.request_events_redirect_target')}: {response}
                                        {source &&
                                            Object.prototype.hasOwnProperty.call(responseSources, source) &&
                                            ` · ${t(responseSources[source])}`}
                                    </div>
                                )}
                            </li>
                        )
                    })}
                </ol>
            )}
        </section>
    )
}

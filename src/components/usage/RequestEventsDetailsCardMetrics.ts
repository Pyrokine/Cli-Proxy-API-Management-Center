import type { UsageEvent } from '@/services/api/usage'
import { formatDateTime } from '@/utils/format'
import { formatDurationMs } from '@/utils/usage'
import type { useTranslation } from 'react-i18next'

export type Diagnosis = NonNullable<UsageEvent['diagnosis']>
type Attempt = NonNullable<Diagnosis['attempts']>[number]
export type Translate = ReturnType<typeof useTranslation>['t']

const categories: Record<string, string> = {
    canceled: 'diagnosis_tools.canceled',
    timeout: 'diagnosis_tools.timeout',
    cooldown: 'diagnosis_tools.cooldown',
    missing_terminal: 'diagnosis_tools.missing_terminal',
    read_error: 'diagnosis_tools.read_error',
    unauthorized: 'diagnosis_tools.unauthorized',
    payment_required: 'diagnosis_tools.payment_required',
    forbidden: 'diagnosis_tools.forbidden',
    rate_limited: 'diagnosis_tools.rate_limited',
    rejected: 'diagnosis_tools.rejected',
    upstream_error: 'diagnosis_tools.upstream_error',
    no_route: 'diagnosis_tools.no_route',
    connection: 'diagnosis_tools.connection',
    delivery: 'diagnosis_tools.delivery',
}
const stages: Record<string, string> = {
    routing: 'diagnosis_tools.routing',
    prepare: 'diagnosis_tools.prepare',
    connect: 'diagnosis_tools.connect',
    response: 'diagnosis_tools.response',
    stream: 'diagnosis_tools.stream',
    delivery: 'diagnosis_tools.downstream',
}
export const responseSources: Record<string, string> = {
    http_response_request_url: 'usage_stats.request_events_response_url_source_http',
    ws_handshake_request_url: 'usage_stats.request_events_response_url_source_websocket',
    ws_connection_handshake_url: 'usage_stats.request_events_response_url_source_connection',
    bridge_final_url: 'usage_stats.request_events_response_url_source_bridge',
}

export const positiveOrZero = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

export function knownTime(value: string | undefined, lang: string) {
    return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? formatDateTime(new Date(value), lang) : ''
}

export function attemptTarget(value: string | undefined) {
    if (!value) {
        return ''
    }
    try {
        const url = new URL(value)
        return ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) ? url.origin + url.pathname : ''
    } catch {
        return ''
    }
}

export function failureText(summary: Diagnosis | Attempt, failed: boolean, lang: string, t: Translate) {
    const { category, stage, status_code: status, retry_after_ms: wait } = summary
    const parts: string[] = []
    if (failed) {
        parts.push(
            category && Object.prototype.hasOwnProperty.call(categories, category)
                ? t(categories[category])
                : t('diagnosis_tools.unknown_failure')
        )
        if (stage && Object.prototype.hasOwnProperty.call(stages, stage)) {
            parts.push(t(stages[stage]))
        }
    }
    if (positiveOrZero(status) && status >= 100 && status <= 599) {
        parts.push(`HTTP ${status}`)
    }
    if (failed && positiveOrZero(wait)) {
        parts.push(t('diagnosis_tools.wait', { duration: formatDurationMs(wait, { locale: lang }) }))
        const retryAt = knownTime(summary.retry_at, lang)
        if (retryAt) {
            parts.push(t('diagnosis_tools.retry_at', { time: retryAt }))
        }
    }
    return parts.join(' · ')
}

export function diagnosisSummary(diagnosis: Diagnosis, failed: boolean, lang: string, t: Translate) {
    const count = Array.isArray(diagnosis.attempts) ? diagnosis.attempts.length : 0
    const omitted = positiveOrZero(diagnosis.omitted) ? diagnosis.omitted : 0
    const summary = failureText(diagnosis, failed, lang, t)
    const attempts = count + omitted
    let label = ''
    if (attempts > 0) {
        label = t('diagnosis_tools.attempt_count', { count: attempts })
    } else if (diagnosis.not_dispatched === true) {
        label = t('diagnosis_tools.not_dispatched')
    }
    return [label, summary].filter(Boolean).join(' · ')
}

export function generationSpeed(diagnosis: Diagnosis, output: number | null): number | null {
    const last = Array.isArray(diagnosis.attempts) ? diagnosis.attempts[diagnosis.attempts.length - 1] : null
    const ms = last?.generation_ms
    if (last?.outcome !== 'completed' || !positiveOrZero(last.first_output_ms)) {
        return null
    }
    if (!positiveOrZero(ms) || ms === 0) {
        return null
    }
    if (!positiveOrZero(output) || output === 0) {
        return null
    }
    if (positiveOrZero(last.duration_ms) && last.first_output_ms + ms > last.duration_ms) {
        return null
    }
    return (output * 1000) / ms
}

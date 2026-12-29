import type { QuotaCacheMetadata, QuotaObservation } from '@/types/quota'
import { SECOND_MS, MINUTE_MS, HOUR_MS } from '@/utils/time/durations'

const lowPercent = 5

export function quotaSnapshotExpired(meta: QuotaCacheMetadata | undefined, now: number): boolean {
    if (!meta?.lastSuccessAt) {
        return false
    }
    return meta.freshness === 'stale' || meta.freshness === 'outdated' || Date.parse(meta.nextRefreshAt ?? '') <= now
}

export function isQuotaStale(meta: QuotaCacheMetadata | undefined, now: number): boolean {
    const history = meta?.history ?? []
    const latest = history[history.length - 1]
    return (
        quotaSnapshotExpired(meta, now) ||
        Boolean(
            meta?.lastSuccessAt &&
            Object.values(latest?.windows ?? {}).some(window => window.reset_at_ms && window.reset_at_ms <= now)
        )
    )
}

function windowKey(point: QuotaObservation, id: string) {
    if (Object.prototype.hasOwnProperty.call(point.windows, id)) {
        return id
    }
    const [, bucket] = id.split(':')
    return bucket && Object.prototype.hasOwnProperty.call(point.windows, bucket) ? bucket : id
}

function consumptionPace(history: QuotaObservation[], key: string, resetAt: number) {
    const latest = history[history.length - 1]
    let first = latest
    for (let i = history.length - 2; i >= 0; i--) {
        const older = history[i]
        const reading = older.windows[key]
        const sameWindow = reading?.reset_at_ms && Math.abs(reading.reset_at_ms - resetAt) <= SECOND_MS
        if (first.break || !sameWindow) {
            break
        }
        if (reading.remaining < first.windows[key].remaining || Date.parse(older.at) >= Date.parse(first.at)) {
            break
        }
        first = older
    }
    const elapsed = Date.parse(latest.at) - Date.parse(first.at)
    const consumed = first.windows[key].remaining - latest.windows[key].remaining
    return elapsed >= MINUTE_MS && consumed > 0 ? (consumed * HOUR_MS) / elapsed : undefined
}

function isLow(remaining: number) {
    return remaining > 0 && remaining <= lowPercent
}

export function quotaWindowTrend(meta: QuotaCacheMetadata | undefined, id: string, now: number) {
    const history = meta?.history ?? []
    const latest = history[history.length - 1]
    const previous = history[history.length - 2]
    if (!latest) {
        return null
    }
    const key = windowKey(latest, id)
    const current = latest.windows[key]
    if (!current || !Number.isFinite(current.remaining)) {
        return null
    }
    const prior = previous?.windows[key]
    const continuous = !latest.break && prior
    const stayedFull = continuous && current.remaining === 100 && prior.remaining === 100
    const resetAdvanced = current.reset_at_ms && prior?.reset_at_ms && current.reset_at_ms > prior.reset_at_ms
    const idle = Boolean(stayedFull && resetAdvanced)
    const active = !current.reset_at_ms || current.reset_at_ms > now
    const ready = meta?.status !== 'loading' && meta?.status !== 'error'
    const fresh = active && ready && !quotaSnapshotExpired(meta, now)
    const low = fresh && isLow(current.remaining)
    const aboveThreshold = continuous && prior.remaining <= lowPercent && current.remaining > lowPercent
    const recovered = fresh && aboveThreshold
    const pace = fresh && !idle && current.reset_at_ms ? consumptionPace(history, key, current.reset_at_ms) : undefined
    return { idle, low, recovered, pace, key }
}

export function quotaNeedsRefresh(meta: QuotaCacheMetadata | undefined, now: number) {
    return meta?.status !== 'loading' && (!meta?.lastSuccessAt || isQuotaStale(meta, now))
}

export function hasLowQuota(meta: QuotaCacheMetadata | undefined, now: number) {
    if (meta?.status !== 'success' || quotaSnapshotExpired(meta, now)) {
        return false
    }
    const history = meta.history ?? []
    return Object.values(history[history.length - 1]?.windows ?? {}).some(
        reading => (!reading.reset_at_ms || reading.reset_at_ms > now) && isLow(reading.remaining)
    )
}

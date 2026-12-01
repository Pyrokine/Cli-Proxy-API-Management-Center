import { SECOND_MS } from '@/utils/time/durations'

const MIN_MILLISECOND_EPOCH = 100_000_000_000

export function parseIsoToMs(value: unknown): number | null {
    if (typeof value !== 'string') {
        return null
    }
    const trimmed = value.trim()
    if (!trimmed) {
        return null
    }
    const normalized = trimmed.replace(/(?<fraction>\.\d{3})\d+/, '$1')
    const parsed = new Date(normalized).getTime()
    return Number.isFinite(parsed) ? parsed : null
}

function parsePositiveNumber(value: unknown): number | null {
    if (typeof value !== 'number' && typeof value !== 'string') {
        return null
    }
    const parsed = Number(value)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function parseUnixToMs(value: unknown): number | null {
    const timestamp = parsePositiveNumber(value)
    if (timestamp === null) {
        return null
    }
    return timestamp < MIN_MILLISECOND_EPOCH ? timestamp * SECOND_MS : timestamp
}

export function parseOffsetSecondsToMs(value: unknown, nowMs: number): number | null {
    const seconds = parsePositiveNumber(value)
    return seconds === null ? null : nowMs + seconds * SECOND_MS
}

export function resolveResetMs(candidates: readonly unknown[]): number | null {
    for (const candidate of candidates) {
        const iso = parseIsoToMs(candidate)
        if (iso !== null) {
            return iso
        }
        const unix = parseUnixToMs(candidate)
        if (unix !== null) {
            return unix
        }
    }
    return null
}

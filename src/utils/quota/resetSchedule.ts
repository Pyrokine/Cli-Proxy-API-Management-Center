import { HOUR_MS } from '@/utils/time/durations'

interface QuotaRecoveryCandidate {
    rowId: string
    atMs: number
}

export function pickUrgentRecoveryRowId(candidates: readonly QuotaRecoveryCandidate[], nowMs: number): string | null {
    let selected: QuotaRecoveryCandidate | null = null
    for (const candidate of candidates) {
        const delay = candidate.atMs - nowMs
        if (!(delay > 0 && delay < HOUR_MS)) {
            continue
        }
        const winsTie = selected && candidate.atMs === selected.atMs && candidate.rowId < selected.rowId
        if (selected === null || candidate.atMs < selected.atMs || winsTie) {
            selected = candidate
        }
    }
    return selected?.rowId ?? null
}

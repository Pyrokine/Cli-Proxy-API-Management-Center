import type { DevinQuotaState, DevinQuotaWindow } from '@/types'
import { DAY_MS, HOUR_MS } from '@/utils/time/durations'
import { parseQuotaRecord as asRecord } from './parsers'
import { resolveResetMs } from './resetInstants'

const parsePercent = (value: unknown): number | null => {
    const candidate = typeof value === 'string' ? value.trim() : value
    if (typeof candidate !== 'number' && (typeof candidate !== 'string' || candidate === '')) {
        return null
    }
    const number = Number(candidate)
    return Number.isFinite(number) && number >= 0 && number <= 100 ? number : null
}

const optionalString = (value: unknown): string | null =>
    typeof value === 'string' && value.trim() ? value.trim() : null

export function parseDevinQuotaPayload(data: unknown): DevinQuotaState | null {
    const record = asRecord(data)
    if (!record) {
        return null
    }

    const windows: DevinQuotaWindow[] = []
    for (const id of ['daily', 'weekly'] as const) {
        const present = record[`${id}_quota_present`] ?? record[`${id}QuotaPresent`]
        if (typeof present !== 'boolean') {
            return null
        }
        const remainingPercent = parsePercent(
            record[`${id}_quota_remaining_percent`] ?? record[`${id}QuotaRemainingPercent`]
        )
        if (present && remainingPercent === null) {
            return null
        }
        const resetAt = optionalString(record[`${id}_quota_reset_at`] ?? record[`${id}QuotaResetAt`])
        windows.push({
            id,
            remainingPercent: present ? remainingPercent : null,
            resetAtMs: present ? resolveResetMs([resetAt]) : null,
            periodHours: (id === 'daily' ? DAY_MS : 7 * DAY_MS) / HOUR_MS,
        })
    }

    return {
        status: 'success',
        windows,
        planType: optionalString(record.plan),
        planStart: optionalString(record.plan_start ?? record.planStart),
        planEnd: optionalString(record.plan_end ?? record.planEnd),
    }
}

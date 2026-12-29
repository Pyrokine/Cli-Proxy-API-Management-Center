import { isRecord } from '@/utils/helpers'

export interface MetaSubscriptionSnapshot {
    planName: string | null
    isSubscriptionActive: boolean | null
}

export function parseMetaSubscriptionSnapshot(data: unknown): MetaSubscriptionSnapshot | null {
    if (!isRecord(data) || data.available !== false || data.reason !== 'usage_not_provided') {
        return null
    }
    if (!Array.isArray(data.windows) || data.windows.length !== 0) {
        return null
    }
    return {
        planName: typeof data.planName === 'string' && data.planName.trim() ? data.planName.trim() : null,
        isSubscriptionActive: typeof data.isSubscriptionActive === 'boolean' ? data.isSubscriptionActive : null,
    }
}

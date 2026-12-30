import type { UsageSummaryParams } from '@/services/api/usage'
import { sourceCallback } from '../sourceCallbacks'

export function usageFilters(selection: Record<string, unknown> = {}) {
    return sourceCallback<() => UsageSummaryParams>('pages/UsagePage.tsx', 'requestFilters', {
        selectedModels: [],
        selectedApiKeys: [],
        selectedCredentials: [],
        selectedEventStatus: '',
        selectedEventSpeeds: [],
        selectedEventRequestedSpeeds: [],
        ...selection,
    })()
}

import { invalidateAuthFileModelsCache } from '@/features/authFiles/authFileModelsCache'
import { normalizeAuthFileNames } from '@/features/authFiles/identity'
import { useQuotaStore } from '@/stores/useQuotaStore'

export function invalidateAuthFileDerivedCaches(names?: string[], quotaKeys?: string[]): void {
    if (names === undefined) {
        invalidateAuthFileModelsCache()
        useQuotaStore.getState().clearQuotaCache()
        return
    }

    const normalized = normalizeAuthFileNames(names)
    if (normalized.length > 0) {
        invalidateAuthFileModelsCache(normalized)
    }
    useQuotaStore.getState().clearQuotaSubjects(quotaKeys ?? [])
}

import { fileNeedsRecoverySignIn } from '@/features/authFiles/constants'
import { authFilesApi } from '@/services/api/authFiles'
import { apiClient } from '@/services/api/client'
import type { AuthFileItem } from '@/types/authFile'
import { create } from 'zustand'

interface AuthFilesSummaryState {
    count: number | null
    signInCount: number | null
    loading: boolean
    error: string | null
    setCount: (value: number | readonly AuthFileItem[]) => void
    refresh: () => Promise<void>
    clear: () => void
}

function summarize(files: readonly AuthFileItem[]) {
    const signInCount = files.filter(
        file => !file.disabled && file.status?.trim().toLowerCase() !== 'disabled' && fileNeedsRecoverySignIn(file)
    ).length
    return { count: files.length, signInCount }
}

let summaryRequestId = 0

export const useAuthFilesSummaryStore = create<AuthFilesSummaryState>(set => ({
    count: null,
    signInCount: null,
    loading: false,
    error: null,
    setCount: value => {
        summaryRequestId += 1
        const summary =
            typeof value === 'number' ? { count: Math.max(0, Math.trunc(value)), signInCount: null } : summarize(value)
        set({ ...summary, loading: false, error: null })
    },
    refresh: async () => {
        summaryRequestId += 1
        const requestId = summaryRequestId
        const authGeneration = apiClient.getAuthGeneration()
        const isCurrent = () => requestId === summaryRequestId && authGeneration === apiClient.getAuthGeneration()
        set({ loading: true, error: null })
        try {
            const response = await authFilesApi.list()
            if (!isCurrent()) {
                return
            }
            set({ ...summarize(response.files), loading: false, error: null })
        } catch (error: unknown) {
            if (!isCurrent()) {
                return
            }
            set({
                count: null,
                signInCount: null,
                loading: false,
                error: error instanceof Error ? error.message : 'Failed to load credential count',
            })
        }
    },
    clear: () => {
        summaryRequestId += 1
        set({ count: null, signInCount: null, loading: false, error: null })
    },
}))

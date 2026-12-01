import { apiClient } from '@/services/api/client'

const listeners = new Set<() => void>()
let owner: { generation: number } | undefined

export function subscribePluginOperations(listener: () => void): () => void {
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
    }
}

export function isPluginOperationBusy(generation: number): boolean {
    return owner?.generation === generation
}

export function beginPluginOperation(generation: number): (() => void) | undefined {
    if (generation !== apiClient.getAuthGeneration() || isPluginOperationBusy(generation)) {
        return undefined
    }
    const operation = { generation }
    owner = operation
    listeners.forEach(listener => listener())
    return () => {
        if (owner === operation) {
            owner = undefined
            listeners.forEach(listener => listener())
        }
    }
}

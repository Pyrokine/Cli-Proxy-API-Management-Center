import { apiClient } from '@/services/api/client'

type PluginOperation = 'write' | 'refresh'

const listeners = new Set<() => void>()
let owner: { generation: number; kind: PluginOperation } | undefined

export function subscribePluginOperations(listener: () => void): () => void {
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
    }
}

export function currentPluginOperation(generation: number): PluginOperation | undefined {
    return owner?.generation === generation ? owner.kind : undefined
}

export function isPluginOperationBusy(generation: number): boolean {
    return currentPluginOperation(generation) !== undefined
}

export function beginPluginOperation(generation: number, kind: PluginOperation = 'write'): (() => void) | undefined {
    if (generation !== apiClient.getAuthGeneration() || isPluginOperationBusy(generation)) {
        return undefined
    }
    const operation = { generation, kind }
    owner = operation
    listeners.forEach(listener => listener())
    return () => {
        if (owner === operation) {
            owner = undefined
            listeners.forEach(listener => listener())
        }
    }
}

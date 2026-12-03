import type { StateStorage } from 'zustand/middleware'

function readOrWrite<T>(operation: (storage: Storage) => T, unavailable: T): T {
    try {
        const storage = globalThis.localStorage
        return storage ? operation(storage) : unavailable
    } catch (error) {
        if (!(error instanceof DOMException) || !['SecurityError', 'QuotaExceededError'].includes(error.name)) {
            throw error
        }
        console.warn('Browser preference storage is unavailable:', error.name)
        return unavailable
    }
}

export const optionalLocalStorage = {
    getItem: name => readOrWrite(storage => storage.getItem(name), null),
    setItem: (name, value) => readOrWrite(storage => storage.setItem(name, value), undefined),
    removeItem: name => readOrWrite(storage => storage.removeItem(name), undefined),
} satisfies StateStorage

import { DEFAULT_API_PORT, MANAGEMENT_API_PREFIX } from './constants'
import { containsEncodedStorageValue } from './encryption'

export const normalizeApiBase = (input: string | null | undefined): string => {
    let base = (input || '').trim()
    if (!base || containsEncodedStorageValue(base)) {
        return ''
    }
    base = base.replace(/\/+$/i, '')
    base = base.replace(/\/v0\/management$/i, '')
    base = base.replace(/\/+$/i, '')
    if (!/^https?:\/\//i.test(base)) {
        // noinspection HttpUrlsUsage
        base = `http://${base}`
    }
    return base
}

export const resolveApiBase = (...inputs: Array<string | null | undefined>): string => {
    for (const input of inputs) {
        const normalized = normalizeApiBase(input)
        if (normalized) {
            return normalized
        }
    }
    return ''
}

export const computeApiUrl = (base: string): string => {
    const normalized = normalizeApiBase(base)
    if (!normalized) {
        return ''
    }
    return `${normalized}${MANAGEMENT_API_PREFIX}`
}

export function normalizeManagementBase(input: string): string {
    const value = input.trim()
    if (!value || containsEncodedStorageValue(value)) {
        return ''
    }
    if (/[\\\s]/.test(value) || /^(?:\/|https?:(?!\/\/))/i.test(value)) {
        return ''
    }
    try {
        const address = /^[a-z][\w+.-]*:\/\//i.test(value) ? value : `http://${value}`
        if (!/^https?:\/\/[^/]/i.test(address)) {
            return ''
        }
        const url = new URL(address)
        if (url.username || url.password) {
            return ''
        }
        const path = url.pathname.replace(/\/+$/, '').replace(/\/(?:management|index)\.html$/i, '')
        return normalizeApiBase(`${url.origin}${path}`)
    } catch {
        return ''
    }
}

export const detectApiBaseFromLocation = (): string => {
    try {
        const { protocol, hostname, port, pathname } = window.location
        const normalizedPort = port ? `:${port}` : ''
        const base = normalizeManagementBase(`${protocol}//${hostname}${normalizedPort}${pathname || ''}`)
        if (base) {
            return base
        }
        console.warn('No HTTP(S) panel address, fallback to default')
    } catch (error) {
        console.warn('Failed to detect api base from location, fallback to default', error)
    }
    return normalizeApiBase(`http://localhost:${DEFAULT_API_PORT}`)
}

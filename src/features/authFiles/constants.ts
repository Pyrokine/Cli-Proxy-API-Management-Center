import type { AuthFileItem } from '@/types'
import { normalizeBooleanValue } from '@/utils/boolean'
import { formatDateTime } from '@/utils/format'
import { normalizeOAuthProviderKey } from '@/utils/providerKeys'

const AUTH_FILE_PREFIX_REGEX = new RegExp(
    '^(?<vendor>gemini[-_]cli|google[-_]ultra|claude|anthropic|antigravity|anti[-_]gravity|codex|' +
        'gemini|aistudio|kimi[-_]ai|kimi|meta|muse|qwen|x[-_.]?ai|grok|devin|cognition|vertex|iflow|copilot)' +
        '-(?<rest>.+)$',
    'i'
)
const AUTH_FILE_SUFFIX_HINTS = new Set(['plus', 'pro', 'free', 'team', 'max', 'ultra', 'sonnet', 'opus', 'haiku'])
const INTEGER_STRING_PATTERN = /^[+-]?\d+$/

export function inferProviderFromAuthFileName(name: string): string {
    const trimmed = String(name ?? '').trim()
    if (!trimmed) {
        return ''
    }

    const nameWithoutExt = trimmed.replace(/\.[^/.]+$/, '')
    const base = nameWithoutExt || trimmed
    const prefixMatch = base.match(AUTH_FILE_PREFIX_REGEX)
    return normalizeAuthFileProvider(prefixMatch?.groups?.vendor)
}

export const authFileQuotaProvider = (file: AuthFileItem): string =>
    file.type?.trim() || file.provider?.trim() || inferProviderFromAuthFileName(file.name)

export function formatAuthFileDisplayName(name: string): string {
    const trimmed = String(name ?? '').trim()
    if (!trimmed) {
        return ''
    }

    const nameWithoutExt = trimmed.replace(/\.[^/.]+$/, '')
    const base = nameWithoutExt || trimmed
    const rest = base.match(AUTH_FILE_PREFIX_REGEX)?.groups?.rest
    if (!rest) {
        return base
    }

    let current = rest.trim()
    const atIndex = current.indexOf('@')
    for (let dash = current.lastIndexOf('-'); dash > 0 && dash >= atIndex; dash = current.lastIndexOf('-')) {
        if (atIndex < 0) {
            const suffix = current.slice(dash + 1).toLowerCase()
            if (!AUTH_FILE_SUFFIX_HINTS.has(suffix) && !/^\d+$/.test(suffix)) {
                return current.trim()
            }
        }
        current = current.slice(0, dash)
    }
    return current.trim() || rest
}

export const normalizeAuthFileProvider = (provider: unknown): string => {
    const normalized = typeof provider === 'string' ? normalizeOAuthProviderKey(provider) : ''
    return normalized === 'cognition' ? 'devin' : normalized
}

export const fileNeedsRecoverySignIn = (file: AuthFileItem): boolean =>
    file.requiresSignIn === true || file.nextAction === 'sign_in'

export const supportsAuthFileUsingApi = (provider: unknown): boolean => normalizeAuthFileProvider(provider) === 'xai'

export const supportsAuthFileWebsockets = (provider: unknown): boolean =>
    ['codex', 'xai'].includes(normalizeAuthFileProvider(provider))

export const readAuthFileWebsockets = (file: Record<string, unknown>): boolean | undefined =>
    normalizeBooleanValue(file.websockets)

export const readAuthFileUsingApi = (file: Record<string, unknown>): boolean =>
    normalizeBooleanValue(file.usingApi ?? file.using_api) ?? false

export const applyAuthFileUsingApi = (file: Record<string, unknown>, usingApi: boolean): Record<string, unknown> => ({
    ...file,
    using_api: usingApi,
})

const readOverrideValue = (file: Record<string, unknown>, keys: string[]): unknown => {
    const key = keys.find(name => Object.prototype.hasOwnProperty.call(file, name))
    return key === undefined ? undefined : file[key]
}

export const readAuthFileDisableCooling = (file: Record<string, unknown>): boolean | undefined =>
    normalizeBooleanValue(readOverrideValue(file, ['disable_cooling', 'disable-cooling', 'disableCooling']))

export const readAuthFileRequestRetry = (file: Record<string, unknown>): number | undefined => {
    const value = parsePriorityValue(readOverrideValue(file, ['request_retry', 'request-retry', 'requestRetry']))
    return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

export const parsePriorityValue = (value: unknown): number | undefined => {
    if (typeof value === 'number') {
        return Number.isInteger(value) ? value : undefined
    }
    if (typeof value !== 'string') {
        return undefined
    }
    const trimmed = value.trim()
    if (!trimmed || !INTEGER_STRING_PATTERN.test(trimmed)) {
        return undefined
    }
    const parsed = Number.parseInt(trimmed, 10)
    return Number.isSafeInteger(parsed) ? parsed : undefined
}

export const formatModified = (item: AuthFileItem): string => {
    const raw = item['modtime'] ?? item.modified
    if (!raw) {
        return '-'
    }
    const asNumber = Number(raw)
    const timestamp = asNumber < 1_000_000_000_000 ? asNumber * 1000 : asNumber
    const date = Number.isFinite(asNumber) ? new Date(timestamp) : new Date(String(raw))
    return Number.isNaN(date.getTime()) ? '-' : formatDateTime(date)
}

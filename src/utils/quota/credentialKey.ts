const normalizeQuotaCredentialProvider = (type: string | undefined): string => {
    const normalized = (type || '').trim().toLowerCase()
    if (normalized === 'x-ai' || normalized === 'grok') {
        return 'xai'
    }
    if (normalized === 'anthropic') {
        return 'claude'
    }
    if (normalized === 'cognition') {
        return 'devin'
    }
    if (['kimi-ai', 'kimi_ai', 'kimi.ai', 'kimi.com'].includes(normalized)) {
        return 'kimi'
    }
    if (normalized === 'google_ultra') {
        return 'google-ultra'
    }
    if (normalized === 'muse') {
        return 'meta'
    }
    return normalized
}

export const quotaCredentialKey = (
    type: string | undefined,
    fileName: string,
    authIndex?: string | number | null
): string => {
    const provider = normalizeQuotaCredentialProvider(type)
    const baseKey = `${provider}::${fileName.trim()}`
    const identity = String(authIndex ?? '').trim()
    if (provider === 'meta' && identity) {
        return `meta::${identity}`
    }
    return provider === 'devin' && identity ? `${baseKey}::${identity}` : baseKey
}

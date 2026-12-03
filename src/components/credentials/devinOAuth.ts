export type DevinCallbackError = 'invalid' | 'state_mismatch'

export function validateDevinCallback(input: string, expectedState?: string): DevinCallbackError | undefined {
    let url: URL
    try {
        url = new URL(input.trim())
    } catch {
        return 'invalid'
    }

    const params = url.searchParams
    const [state, extraState] = params.getAll('state')
    const validState = extraState === undefined && Boolean(state?.trim())
    const hasResult = ['code', 'error', 'error_description'].some(key => params.get(key)?.trim())
    if (!['http:', 'https:'].includes(url.protocol) || !validState || !hasResult) {
        return 'invalid'
    }
    return state === expectedState ? undefined : 'state_mismatch'
}

import { apiKeyAliasApi } from './apiKeys'
import { apiClient } from './client'

export interface RoutingCapacity {
    context_length?: number
    max_context_length?: number
    max_completion_tokens?: number
}

export interface RoutingBalance {
    limit: string
    used: string
    reserved: string
    missing_price: string
    uncertain: string
    available: string
}

export interface RoutingResult {
    snapshot_at: string
    body_limit_bytes?: number
    body_limit_source?: 'endpoint' | 'max-request-body-bytes'
    mapped_model?: string
    model?: string
    providers: string[]
    reason?: string
    external: boolean
    strategy?: string
    capacity?: RoutingCapacity
    candidates: Array<
        RoutingCapacity & {
            provider: string
            target: string
            priority: number
            weight?: number
            reason?: string
            retry_at?: string
        }
    >
    balance_status: 'unlimited' | 'available' | 'unknown' | 'unavailable' | 'exhausted'
    windows: Array<{
        window: string
        starts_at: string
        ends_at: string
        exhausted: boolean
        requests?: RoutingBalance
        tokens?: RoutingBalance
        cost_micro?: RoutingBalance
    }>
}

export interface RoutingKeyList {
    generation: number
    revision: string
    options: Array<{ value: string; label: string }>
    selected: string
}

export interface SavedRoutingKey {
    index: number
    count: number
    alias: string
}

export async function getRoutingKeys(signal: AbortSignal, initialKey?: SavedRoutingKey): Promise<RoutingKeyList> {
    const generation = apiClient.getAuthGeneration()
    const [data, aliases] = await Promise.all([
        apiClient.get<{ 'api-keys': string[]; revision: string }>('/api-keys', { signal }),
        apiKeyAliasApi.list(),
    ])
    const keys = data['api-keys']
    if (
        generation !== apiClient.getAuthGeneration() ||
        !Array.isArray(keys) ||
        !/^"[0-9a-f]{64}"$/.test(data.revision)
    ) {
        throw new Error('API key list revision unavailable')
    }
    const matches: number[] = []
    const options = keys.map((mask, index) => {
        // 同一掩码的序号在 Key 列表中按配置顺序生成，在别名表中按名称排序生成
        const alias = !/#\d+#*$/.test(mask) && typeof aliases[mask] === 'string' ? aliases[mask].trim() : ''
        if (alias && alias === initialKey?.alias) {
            matches.push(index)
        }
        return { value: String(index), label: `#${index + 1}${alias ? ` · ${alias}` : ''}` }
    })
    const selected =
        initialKey?.count === keys.length && matches.length === 1 && matches[0] === initialKey.index
            ? String(initialKey.index)
            : ''
    return { generation, revision: data.revision, options, selected }
}

export async function previewRouting(
    list: RoutingKeyList,
    selected: string,
    model: string,
    protocol: string,
    signal: AbortSignal
): Promise<RoutingResult> {
    const index = list.options.findIndex(option => option.value === selected)
    if (index < 0 || !model.trim() || list.generation !== apiClient.getAuthGeneration()) {
        throw new Error('Invalid routing selection')
    }
    const result = await apiClient.post<RoutingResult>(
        '/routing/preview',
        { key_index: index, model: model.trim(), protocol },
        { headers: { 'If-Match': list.revision }, signal }
    )
    const hasSnapshot = result?.snapshot_at && result.balance_status
    const validLists = hasSnapshot && [result.candidates, result.windows, result.providers].every(Array.isArray)
    if (list.generation !== apiClient.getAuthGeneration() || !validLists) {
        throw new Error('Invalid routing preview')
    }
    return result
}

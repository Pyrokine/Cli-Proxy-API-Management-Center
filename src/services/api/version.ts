/**
 * 版本相关 API
 */

import { apiClient } from './client'

export interface ServerFeatureFlags {
    plugins?: boolean
    payload_replace?: boolean
    vertex_openapi?: boolean
    vertex_max_context_length?: boolean
    vertex_oauth_openapi?: boolean
    credential_connection_pool?: boolean
    deployment_config_settings?: boolean
    management_session_ttl?: boolean
    session_affinity_rebind?: boolean
    session_affinity_rebind_on_models?: boolean
    external_model_catalog_sources?: boolean
    codex_quota_reset_credit_selection?: boolean
    tls_handshake_timeout?: boolean
    antigravity_tos_pause?: boolean
    claude_native_tool_search_override?: boolean
    copilot_oauth?: boolean
    google_ultra_oauth?: boolean
    codex_siwc?: boolean
    oauth_targeted_relogin?: boolean
    oauth_targeted_relogin_providers?: string[]
    oauth_session_proxy?: boolean
}

interface ServerVersionInfo {
    version: string
    build_time: string
    commit: string
    min_panel_version: string
    features?: ServerFeatureFlags
    oauth_targeted_relogin_providers?: string[]
}

let inflightVersionRequest: {
    generation: number
    promise: Promise<ServerVersionInfo>
} | null = null

function getRunningVersion(): Promise<ServerVersionInfo> {
    const generation = apiClient.getAuthGeneration()
    if (inflightVersionRequest?.generation === generation) {
        return inflightVersionRequest.promise
    }

    const promise: Promise<ServerVersionInfo> = apiClient
        .get<ServerVersionInfo>('/version')
        .then(version => {
            const providers: unknown = version.oauth_targeted_relogin_providers
            if (!Array.isArray(providers)) {
                return version
            }
            return {
                ...version,
                features: {
                    ...version.features,
                    oauth_targeted_relogin_providers: providers.filter(
                        (provider: unknown): provider is string => typeof provider === 'string'
                    ),
                },
            }
        })
        .finally(() => {
            if (inflightVersionRequest?.promise === promise) {
                inflightVersionRequest = null
            }
        })
    inflightVersionRequest = { generation, promise }
    return promise
}

/**
 * versionApi.checkLatest fetches the latest release tag from GitHub.
 * versionApi.get fetches the *running* server's build metadata and the minimum
 * panel version it is compatible with. An old backend will 404 here — callers
 * should treat that as "no compat data" rather than surfacing the error.
 */
export const versionApi = {
    checkLatest: () => apiClient.get<Record<string, unknown>>('/latest-version'),
    get: () => getRunningVersion(),
}

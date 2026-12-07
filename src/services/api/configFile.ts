/**
 * 配置文件相关 API（/config.yaml）
 */

import i18n from '@/i18n'
import type { ManagementMutationReceipt } from '@/types/api'
import {
    activeConfigYaml,
    decodeConfigYamlBytes,
    encodeConfigYamlBytes,
    validateConfigYamlStream,
    type ConfigYamlEncoding,
} from '@/utils/configYaml'
import { getOAuthModelAliasIssues } from '@/utils/oauthModelAlias'
import { parseDocument } from 'yaml'
import { apiClient, mutationReceiptError, reconcileMutationFailure } from './client'

export interface ConfigValidationError {
    field: string
    message: string
}

interface ConfigValidationResult {
    valid: boolean
    errors: ConfigValidationError[]
    warnings: string[]
}

interface ConfigYamlSnapshot {
    content: string
    etag: string
    encoding?: ConfigYamlEncoding
}

interface ConfigYamlSaveResult {
    cleanupError?: string
    mutation?: ManagementMutationReceipt
}

export function normalizeConfigYamlSaveResult(data: unknown): ConfigYamlSaveResult {
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
        return {}
    }
    const cleanupError = (data as Record<string, unknown>).cleanup_error
    if (typeof cleanupError !== 'string' || !cleanupError.trim()) {
        return {}
    }
    return { cleanupError: cleanupError.trim() }
}

function configYamlContent(data: unknown): Pick<ConfigYamlSnapshot, 'content' | 'encoding'> {
    if (typeof data === 'string') {
        return { content: data, encoding: 'utf-8' }
    }
    if (data instanceof ArrayBuffer || data instanceof Uint8Array) {
        return decodeConfigYamlBytes(data)
    }
    throw new Error('Invalid configuration byte response')
}

export const configFileApi = {
    async fetchConfigYaml(): Promise<ConfigYamlSnapshot> {
        const response = await apiClient.getRaw('/config.yaml', {
            responseType: 'arraybuffer',
            headers: { Accept: 'application/yaml, text/yaml, text/plain' },
        })
        const etag = response.headers.etag
        return {
            ...configYamlContent(response.data),
            etag: typeof etag === 'string' ? etag : '',
        }
    },

    async saveConfigYaml(
        content: string,
        etag: string,
        encoding: ConfigYamlEncoding = 'utf-8'
    ): Promise<ConfigYamlSaveResult> {
        if (!/^"[^"\s]+"$/.test(etag)) {
            throw Object.assign(new Error('Missing or invalid configuration ETag'), { status: 428 })
        }
        let receipt: ManagementMutationReceipt | undefined
        let result: unknown
        try {
            validateConfigYamlStream(content)
            result = await apiClient.put<unknown>('/config.yaml', encodeConfigYamlBytes(content, encoding), {
                headers: {
                    'Content-Type': 'application/yaml',
                    Accept: 'application/json, text/plain, */*',
                    'If-Match': etag,
                },
                onMutationReceipt: value => {
                    receipt = value
                },
            })
        } catch (error: unknown) {
            await reconcileMutationFailure(error)
            throw error
        }
        if (receipt?.metadata_present) {
            receipt = await apiClient.reconcileMutation(receipt)
            if (receipt.result?.outcome !== 'succeeded' || receipt.recovery) {
                throw Object.assign(mutationReceiptError(receipt), { status: 200, data: result, details: result })
            }
        }
        return { ...normalizeConfigYamlSaveResult(result), ...(receipt ? { mutation: receipt } : {}) }
    },

    async validateConfigYaml(
        content: string,
        baseline?: string,
        encoding: ConfigYamlEncoding = 'utf-8'
    ): Promise<ConfigValidationResult> {
        validateConfigYamlStream(content)
        const result = await apiClient.post<ConfigValidationResult>(
            '/config.yaml/validate',
            encodeConfigYamlBytes(content, encoding),
            {
                headers: {
                    'Content-Type': 'application/yaml',
                    Accept: 'application/json',
                },
            }
        )
        if (!result.valid || baseline === undefined) {
            return result
        }
        const current = parseDocument(activeConfigYaml(content), { merge: true })
        if (current.errors.length) {
            throw new Error(current.errors[0].message)
        }
        const currentAliases = (current.toJS() as Record<string, unknown> | null)?.['oauth-model-alias']
        if (currentAliases === undefined) {
            return result
        }
        const original = parseDocument(activeConfigYaml(baseline), { merge: true })
        const originalAliases = original.errors.length
            ? undefined
            : (original.toJS() as Record<string, unknown> | null)?.['oauth-model-alias']
        if (JSON.stringify(currentAliases) === JSON.stringify(originalAliases)) {
            return result
        }
        const error = getOAuthModelAliasIssues(currentAliases)[0]?.key
        return error
            ? {
                  ...result,
                  valid: false,
                  errors: [
                      ...(result.errors ?? []),
                      {
                          field: 'oauth-model-alias',
                          message: i18n.t(`config_management.visual.validation.${error}`),
                      },
                  ],
              }
            : result
    },
}

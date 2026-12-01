import { parseGoDuration } from '@/utils/apiKeyPolicy'

export const readConnectionPool = (value: unknown): Record<string, unknown> | undefined =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined

const poolFields = new Set(['enabled', 'idle-conn-timeout', 'max-idle-conns-per-host'])
const hasInvalidPoolFields = (pool: Record<string, unknown>) =>
    (pool.enabled !== undefined && typeof pool.enabled !== 'boolean') ||
    Object.keys(pool).some(field => !poolFields.has(field))
const hasInvalidPoolDuration = (timeout: unknown, allowImportedDuration: boolean) =>
    timeout !== undefined &&
    (typeof timeout !== 'string' ||
        (!allowImportedDuration && timeout.trim() !== '' && parseGoDuration(timeout) === null))

export function getConnectionPoolError(value: unknown, allowImportedDuration = false) {
    if (value === undefined) {
        return undefined
    }
    const pool = readConnectionPool(value)
    if (!pool || hasInvalidPoolFields(pool)) {
        return {
            field: 'mode',
            key: 'ai_providers.connection_pool_invalid',
            defaultValue: 'Invalid connection pool settings. Clear the override to reset it.',
        }
    }
    if (hasInvalidPoolDuration(pool['idle-conn-timeout'], allowImportedDuration)) {
        return {
            field: 'timeout',
            key: 'config_management.visual.validation.invalid_duration',
            defaultValue: 'Enter a valid Go duration, such as 30s, 0 or -1s',
        }
    }
    const maxIdle = pool['max-idle-conns-per-host']
    if (maxIdle !== undefined && !Number.isSafeInteger(maxIdle)) {
        return {
            field: 'maxIdle',
            key: 'auth_files.request_retry_invalid',
            defaultValue: 'Enter a safe integer, or leave blank to inherit parent settings',
        }
    }
    return undefined
}

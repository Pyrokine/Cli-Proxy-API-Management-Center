/**
 * 辅助工具函数
 * 从原项目 src/utils/array.js, dom.js, html.js 迁移
 */

const ID_RANDOM_RADIX = 36
const ID_RANDOM_MAX_LENGTH = 9

/**
 * 生成唯一 ID
 */
export function generateId(): string {
    const now = Date.now()
    const random = Math.random()
        .toString(ID_RANDOM_RADIX)
        .substring(2, 2 + ID_RANDOM_MAX_LENGTH)
    return `${now}-${random}`
}

/**
 * Parse a route parameter string to a valid integer index, or null if invalid.
 */
export const parseIndexParam = (value: string | undefined): number | null => {
    if (!value || !/^\d+$/.test(value)) {
        return null
    }
    const parsed = Number(value)
    return Number.isSafeInteger(parsed) ? parsed : null
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * Extract a human-readable message from an unknown error value.
 */
export const getErrorMessage = (err: unknown, fallback = ''): string => {
    if (err instanceof Error) {
        return err.message
    }
    if (typeof err === 'string') {
        return err
    }
    return fallback
}

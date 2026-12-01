/**
 * 防抖 Hook
 */

import { useEffect, useState } from 'react'

const DEFAULT_DEBOUNCE_MS = 500

export function useDebounce<T>(value: T, delay = DEFAULT_DEBOUNCE_MS): T {
    const [debouncedValue, setDebouncedValue] = useState<T>(value)

    useEffect(() => {
        const handler = setTimeout(() => {
            setDebouncedValue(value)
        }, delay)

        return () => {
            clearTimeout(handler)
        }
    }, [value, delay])

    return debouncedValue
}

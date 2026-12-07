/**
 * 分页 Hook
 */

import type { PaginationState } from '@/types'
import { useMemo, useState } from 'react'

const DEFAULT_PAGE_SIZE = 20

export function usePagination<T>(
    items: T[],
    initialPageSize = DEFAULT_PAGE_SIZE,
    initialPage = 1
): PaginationState & {
    currentItems: T[]
    goToPage: (page: number) => void
    nextPage: () => void
    prevPage: () => void
    setPageSize: (size: number) => void
} {
    const [storedPage, setCurrentPage] = useState(initialPage)
    const [pageSize, setPageSize] = useState(initialPageSize)

    const totalItems = items.length
    const totalPages = Math.ceil(totalItems / pageSize) || 1
    const currentPage = Math.min(storedPage, totalPages)
    if (currentPage !== storedPage) {
        setCurrentPage(currentPage)
    }

    const currentItems = useMemo(() => {
        const start = (currentPage - 1) * pageSize
        const end = start + pageSize
        return items.slice(start, end)
    }, [items, currentPage, pageSize])

    const goToPage = (page: number) => {
        const validPage = Math.max(1, Math.min(page, totalPages))
        setCurrentPage(validPage)
    }

    const nextPage = () => {
        goToPage(currentPage + 1)
    }

    const prevPage = () => {
        goToPage(currentPage - 1)
    }

    const handleSetPageSize = (size: number) => {
        setPageSize(size)
        setCurrentPage(1) // 重置到第一页
    }

    return {
        currentPage,
        pageSize,
        totalPages,
        totalItems,
        currentItems,
        goToPage,
        nextPage,
        prevPage,
        setPageSize: handleSetPageSize,
    }
}

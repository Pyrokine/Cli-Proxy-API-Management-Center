/**
 * 分页 Hook
 */

import type { PaginationState } from '@/types'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'

const DEFAULT_PAGE_SIZE = 20

export function usePageViewport(page: number, pageSize: number, paged: boolean, scope?: unknown, ready = true) {
    const viewportRef = useRef<HTMLDivElement>(null)
    const positions = useRef(new Map<number, { top: number; left: number }>())

    useLayoutEffect(() => {
        positions.current.clear()
    }, [pageSize, paged, scope])

    useLayoutEffect(() => {
        const viewport = viewportRef.current
        if (paged && ready && viewport) {
            const position = positions.current.get(page)
            viewport.scrollTop = position?.top ?? 0
            viewport.scrollLeft = position?.left ?? viewport.scrollLeft
        }
    }, [page, pageSize, paged, scope, ready])

    const rememberPage = useCallback(() => {
        const viewport = viewportRef.current
        if (paged && ready && viewport) {
            positions.current.set(page, { top: viewport.scrollTop, left: viewport.scrollLeft })
        }
    }, [page, paged, ready])

    const resetPagePositions = () => {
        positions.current.clear()
        if (viewportRef.current) {
            viewportRef.current.scrollTop = 0
        }
    }

    return {
        viewportRef,
        viewportProps: { ref: viewportRef, 'data-paged': paged || undefined },
        rememberPage,
        resetPagePositions,
    }
}

export function usePagination<T>(
    items: T[],
    initialPageSize = DEFAULT_PAGE_SIZE,
    initialPage = 1,
    scope?: unknown
): PaginationState & {
    currentItems: T[]
    viewportProps: ReturnType<typeof usePageViewport>['viewportProps']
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
    const { viewportProps, rememberPage } = usePageViewport(currentPage, pageSize, totalPages > 1, scope)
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
        if (validPage !== currentPage) {
            rememberPage()
            setCurrentPage(validPage)
        }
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
        viewportProps,
        goToPage,
        nextPage,
        prevPage,
        setPageSize: handleSetPageSize,
    }
}

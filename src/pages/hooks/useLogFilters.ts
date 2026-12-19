import { MANAGEMENT_API_PREFIX } from '@/utils/constants'
import { useEffect, useMemo, useState } from 'react'
import type { HttpMethod, ParsedLogLine, PersistedLogFilters, StatusGroup } from './logTypes'
import { resolveStatusGroup } from './logTypes'

const PATH_FILTER_LIMIT = 12

export const normalizeLogPathFilters = (paths: string[]): string[] => [
    ...new Set(
        paths
            .map(path => {
                const trimmed = path.trim()
                return trimmed.startsWith('"') && trimmed.endsWith('"') ? trimmed.slice(1, -1) : trimmed
            })
            .filter(Boolean)
    ),
]

const searchText = new WeakMap<ParsedLogLine, string>()

export function searchLogLines<T extends ParsedLogLine>(lines: T[], hideManagement: boolean, query: string): T[] {
    const needle = query.trim().toLowerCase()
    if (!hideManagement && !needle) {
        return lines
    }
    return lines.filter(line => {
        if (hideManagement && line.path?.startsWith(MANAGEMENT_API_PREFIX)) {
            const suffix = line.path[MANAGEMENT_API_PREFIX.length]
            if (!suffix || suffix === '/' || suffix === '?') {
                return false
            }
        }
        if (!needle) {
            return true
        }
        let text = searchText.get(line)
        if (text === undefined) {
            text = line.raw.toLowerCase()
            searchText.set(line, text)
        }
        return text.includes(needle)
    })
}

export function countLogFilters(lines: ParsedLogLine[]) {
    const methodCounts: UseLogFiltersReturn['methodCounts'] = {}
    const statusCounts: UseLogFiltersReturn['statusCounts'] = {}
    const paths = new Map<string, number>()
    for (const { method, statusCode, path } of lines) {
        if (method) {
            methodCounts[method] = (methodCounts[method] ?? 0) + 1
        }
        const group = resolveStatusGroup(statusCode)
        if (group) {
            statusCounts[group] = (statusCounts[group] ?? 0) + 1
        }
        if (path) {
            paths.set(path, (paths.get(path) ?? 0) + 1)
        }
    }
    const popular = Array.from(paths)
        .sort(([a, left], [b, right]) => right - left || a.localeCompare(b))
        .slice(0, PATH_FILTER_LIMIT)
        .map(([path]) => path)
    return { methodCounts, statusCounts, paths, popular }
}

export const buildLogPathOptions = ({ paths, popular }: ReturnType<typeof countLogFilters>, selectedPaths: string[]) =>
    Array.from(new Set([...popular, ...selectedPaths]), path => ({ path, count: paths.get(path) ?? 0 }))

const areArraysEqual = <T>(left: T[], right: T[]) =>
    left.length === right.length && left.every((item, index) => item === right[index])

interface UseLogFiltersOptions {
    parsedLines: ParsedLogLine[]
    initialFilters?: PersistedLogFilters
    onFiltersChange?: (filters: PersistedLogFilters) => void
}

interface UseLogFiltersReturn {
    methodFilters: HttpMethod[]
    statusFilters: StatusGroup[]
    pathFilters: string[]
    methodFilterSet: Set<HttpMethod>
    statusFilterSet: Set<StatusGroup>
    pathFilterSet: Set<string>
    hasStructuredFilters: boolean
    methodCounts: Partial<Record<HttpMethod, number>>
    statusCounts: Partial<Record<StatusGroup, number>>
    pathOptions: Array<{ path: string; count: number }>
    toggleMethodFilter: (method: HttpMethod) => void
    toggleStatusFilter: (group: StatusGroup) => void
    togglePathFilter: (path: string) => void
    clearStructuredFilters: () => void
}

export const matchesLogFilters = (
    line: ParsedLogLine,
    levelFilter: string,
    filters: Pick<UseLogFiltersReturn, 'methodFilterSet' | 'statusFilterSet' | 'pathFilterSet'>
): boolean => {
    if (levelFilter && line.level !== levelFilter) {
        return false
    }
    if (filters.methodFilterSet.size > 0 && (!line.method || !filters.methodFilterSet.has(line.method))) {
        return false
    }
    const statusGroup = resolveStatusGroup(line.statusCode)
    if (filters.statusFilterSet.size > 0 && (!statusGroup || !filters.statusFilterSet.has(statusGroup))) {
        return false
    }
    return !(filters.pathFilterSet.size > 0 && (!line.path || !filters.pathFilterSet.has(line.path)))
}

export function useLogFilters(options: UseLogFiltersOptions): UseLogFiltersReturn {
    const { parsedLines, initialFilters, onFiltersChange } = options

    const [methodFilters, setMethodFilters] = useState<HttpMethod[]>(() => initialFilters?.methodFilters ?? [])
    const [statusFilters, setStatusFilters] = useState<StatusGroup[]>(() => initialFilters?.statusFilters ?? [])
    const [pathFilters, setPathFilters] = useState<string[]>(() =>
        normalizeLogPathFilters(initialFilters?.pathFilters ?? [])
    )

    const counts = useMemo(() => countLogFilters(parsedLines), [parsedLines])
    const { methodCounts, statusCounts } = counts
    const pathOptions = useMemo(() => buildLogPathOptions(counts, pathFilters), [counts, pathFilters])
    const methodFilterSet = useMemo(() => new Set(methodFilters), [methodFilters])
    const statusFilterSet = useMemo(() => new Set(statusFilters), [statusFilters])
    const pathFilterSet = useMemo(() => new Set(pathFilters), [pathFilters])
    const hasStructuredFilters = methodFilters.length > 0 || statusFilters.length > 0 || pathFilters.length > 0

    useEffect(() => {
        if (!onFiltersChange) {
            return
        }
        if (
            initialFilters &&
            areArraysEqual(initialFilters.methodFilters, methodFilters) &&
            areArraysEqual(initialFilters.statusFilters, statusFilters) &&
            areArraysEqual(initialFilters.pathFilters, pathFilters)
        ) {
            return
        }
        onFiltersChange({
            methodFilters,
            statusFilters,
            pathFilters,
        })
    }, [initialFilters, methodFilters, onFiltersChange, statusFilters, pathFilters])

    const toggleMethodFilter = (method: HttpMethod) => {
        setMethodFilters(prev => (prev.includes(method) ? prev.filter(item => item !== method) : [...prev, method]))
    }

    const toggleStatusFilter = (group: StatusGroup) => {
        setStatusFilters(prev => (prev.includes(group) ? prev.filter(item => item !== group) : [...prev, group]))
    }

    const togglePathFilter = (path: string) => {
        setPathFilters(prev => (prev.includes(path) ? prev.filter(item => item !== path) : [...prev, path]))
    }

    const clearStructuredFilters = () => {
        setMethodFilters([])
        setStatusFilters([])
        setPathFilters([])
    }

    return {
        methodFilters,
        statusFilters,
        pathFilters,
        methodFilterSet,
        statusFilterSet,
        pathFilterSet,
        hasStructuredFilters,
        methodCounts,
        statusCounts,
        pathOptions,
        toggleMethodFilter,
        toggleStatusFilter,
        togglePathFilter,
        clearStructuredFilters,
    }
}

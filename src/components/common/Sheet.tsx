import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Pagination } from '@/components/ui/Pagination'
import { usePageViewport } from '@/hooks/usePagination'
import { Fragment, type ReactNode, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BusyOverlay } from './BusyOverlay'
import { DataStatusCard, type DataStatusValue } from './DataStatusCard'
import statusStyles from './DataStatusCard.module.scss'
import styles from './Sheet.module.scss'

export interface SheetColumn<T> {
    key: string
    header: ReactNode
    sortable?: boolean
    sortValue?: (row: T) => string | number
    cell: (row: T) => ReactNode
    className?: string
    headerClassName?: string
}

interface SheetProps<T> {
    rows: T[]
    columns: SheetColumn<T>[]
    rowKey: (row: T, index: number) => string
    status: DataStatusValue
    errorMessage?: string
    onRetry?: () => void
    retrying?: boolean
    emptyText?: string
    emptyHint?: string
    loadingText?: string
    loadingFallback?: ReactNode
    skeletonVariant?: 'rows' | 'chart' | 'grid'
    skeletonRowCount?: number
    searchable?: boolean
    searchPlaceholder?: string
    searchPredicate?: (row: T, keyword: string) => boolean
    defaultSortKey?: string
    defaultSortDir?: 'asc' | 'desc'
    pagination?: boolean
    defaultPageSize?: number
    pageSizeOptions?: number[]
    mapPageRows?: (rows: T[]) => T[]
    onClearFilters?: () => void
    pageViewport?: ReturnType<typeof usePageViewport>['viewportProps']
    pageScope?: string
    onSortChange?: () => void
    toolbarContent?: ReactNode
    summaryContent?: ReactNode
    footerContent?: ReactNode
    className?: string
    scrollClassName?: string
    tableWrapClassName?: string
    tableClassName?: string
    rowClassName?: (row: T, index: number) => string | undefined
    renderRow?: (row: T, index: number) => ReactNode
    colGroup?: ReactNode
    refreshing?: boolean
    refreshingText?: string
}

const DEFAULT_PAGE_SIZE = 25
const DEFAULT_PAGE_SIZES = [10, DEFAULT_PAGE_SIZE, 50, 100]

function compareSortValue(left: string | number, right: string | number): number {
    if (typeof left === 'number' && typeof right === 'number') {
        return left - right
    }
    return String(left ?? '').localeCompare(String(right ?? ''))
}

function mergeClassNames(...classNames: Array<string | undefined | false>): string | undefined {
    const merged = classNames.filter(Boolean).join(' ')
    return merged || undefined
}

export function Sheet<T>({
    rows,
    columns,
    rowKey,
    status,
    errorMessage,
    onRetry,
    retrying,
    emptyText,
    emptyHint,
    loadingText,
    loadingFallback,
    skeletonVariant = 'rows',
    skeletonRowCount = 3,
    searchable = false,
    searchPlaceholder,
    searchPredicate,
    defaultSortKey,
    defaultSortDir = 'desc',
    pagination = false,
    defaultPageSize = DEFAULT_PAGE_SIZE,
    pageSizeOptions = DEFAULT_PAGE_SIZES,
    mapPageRows,
    onClearFilters,
    pageViewport,
    pageScope,
    onSortChange,
    toolbarContent,
    summaryContent,
    footerContent,
    className,
    scrollClassName,
    tableWrapClassName,
    tableClassName,
    rowClassName,
    renderRow,
    colGroup,
    refreshing = false,
    refreshingText,
}: SheetProps<T>) {
    const { t } = useTranslation()
    const [searchValue, setSearchValue] = useState('')
    const [sortKey, setSortKey] = useState<string | null>(defaultSortKey ?? null)
    const [sortDir, setSortDir] = useState<'asc' | 'desc'>(defaultSortDir)
    const [page, setPage] = useState(1)
    const [pageSize, setPageSize] = useState(defaultPageSize)
    const [lastPageScope, setLastPageScope] = useState(pageScope)
    if (lastPageScope !== pageScope) {
        setLastPageScope(pageScope)
        setPage(1)
    }

    const filteredRows = useMemo(() => {
        if (!searchable || !searchValue.trim()) {
            return rows
        }
        const keyword = searchValue.trim().toLowerCase()
        if (searchPredicate) {
            return rows.filter(row => searchPredicate(row, keyword))
        }
        return rows.filter(row =>
            columns.some(column => {
                const value = column.sortValue ? column.sortValue(row) : ''
                return String(value ?? '')
                    .toLowerCase()
                    .includes(keyword)
            })
        )
    }, [columns, rows, searchPredicate, searchValue, searchable])

    const sortedRows = useMemo(() => {
        if (!sortKey) {
            return filteredRows
        }
        const column = columns.find(item => item.key === sortKey)
        if (!column?.sortValue) {
            return filteredRows
        }
        const direction = sortDir === 'asc' ? 1 : -1
        return [...filteredRows].sort(
            (left, right) => direction * compareSortValue(column.sortValue!(left), column.sortValue!(right))
        )
    }, [columns, filteredRows, sortDir, sortKey])

    const totalPages = pagination ? Math.max(1, Math.ceil(sortedRows.length / pageSize)) : 1
    const currentPage = pagination ? Math.min(page, totalPages) : page

    const pagedRows = useMemo(() => {
        if (!pagination) {
            return sortedRows
        }
        const start = (currentPage - 1) * pageSize
        const pageRows = sortedRows.slice(start, start + pageSize)
        return mapPageRows ? mapPageRows(pageRows) : pageRows
    }, [currentPage, mapPageRows, pageSize, pagination, sortedRows])

    const scope = useMemo(() => [pageScope, searchValue, sortKey, sortDir], [pageScope, searchValue, sortKey, sortDir])
    const { viewportProps, rememberPage } = usePageViewport(
        currentPage,
        pageSize,
        totalPages > 1,
        scope,
        status === 'ready'
    )
    const pagingViewport = pageViewport ?? viewportProps

    const handlePageChange = (next: number) => {
        if (next === currentPage) {
            return
        }
        rememberPage()
        setPage(next)
    }

    const handleSort = (key: string) => {
        const column = columns.find(item => item.key === key)
        if (!column?.sortable) {
            return
        }
        onSortChange?.()
        if (sortKey === key) {
            setSortDir(prev => (prev === 'asc' ? 'desc' : 'asc'))
            return
        }
        setSortKey(key)
        setSortDir('asc')
        setPage(1)
    }

    const renderHeader = (column: SheetColumn<T>) => {
        const headerClassName = column.headerClassName
            ? `${styles.sortableHeader} ${column.headerClassName}`
            : styles.sortableHeader
        const isSorted = sortKey === column.key
        const isAscending = sortDir === 'asc'
        const direction = isAscending ? 'ascending' : 'descending'
        const sortIndicator = isAscending ? ' ▲' : ' ▼'

        if (!column.sortable) {
            return (
                <th key={column.key} className={column.headerClassName}>
                    {column.header}
                </th>
            )
        }

        return (
            <th key={column.key} className={headerClassName} aria-sort={isSorted ? direction : 'none'}>
                <button type="button" className={styles.sortHeaderButton} onClick={() => handleSort(column.key)}>
                    {column.header}
                    {isSorted && sortIndicator}
                </button>
            </th>
        )
    }

    const rootClassName = mergeClassNames(styles.sheetRoot, className)
    const scrollClasses = mergeClassNames(styles.sheetScroll, scrollClassName)
    const tableWrapClasses = mergeClassNames(styles.sheetTableWrap, tableWrapClassName)
    const tableClasses = mergeClassNames(styles.sheetTable, tableClassName)
    const renderDefaultRow = (row: T, index: number) => (
        <tr key={rowKey(row, index)} className={rowClassName?.(row, index)}>
            {columns.map(column => (
                <td key={column.key} className={column.className}>
                    {column.cell(row)}
                </td>
            ))}
        </tr>
    )
    const renderSheetBodyRow = (row: T, index: number) => {
        if (renderRow) {
            return <Fragment key={rowKey(row, index)}>{renderRow(row, index)}</Fragment>
        }
        return renderDefaultRow(row, index)
    }

    const hasToolbar = Boolean(searchable || toolbarContent || summaryContent)
    const searchEmpty = (status === 'ready' || status === 'loaded') && rows.length > 0 && !filteredRows.length
    const clearFilters = searchEmpty
        ? () => {
              setSearchValue('')
              setPage(1)
          }
        : status === 'empty'
          ? onClearFilters
          : undefined

    return (
        <div className={rootClassName}>
            {hasToolbar && (
                <div className={styles.sheetToolbar}>
                    <div className={styles.sheetMeta}>{summaryContent}</div>
                    <div className={styles.sheetMeta}>
                        {toolbarContent}
                        {searchable && (
                            <Input
                                type="search"
                                aria-label={searchPlaceholder || t('common.search')}
                                value={searchValue}
                                onChange={event => {
                                    setSearchValue(event.target.value)
                                    setPage(1)
                                }}
                                placeholder={searchPlaceholder || t('common.search', { defaultValue: '搜索...' })}
                                style={{ maxWidth: 240 }}
                            />
                        )}
                        {searchable && (
                            <span className={styles.sheetCount}>
                                ({filteredRows.length}/{rows.length})
                            </span>
                        )}
                    </div>
                </div>
            )}

            {clearFilters ? (
                <div className={statusStyles.statusRoot} role="status">
                    <div className={statusStyles.statusText}>
                        {searchEmpty ? t('multi_select.no_match') : emptyText}
                    </div>
                    {!searchEmpty && emptyHint && <div className={statusStyles.statusHint}>{emptyHint}</div>}
                    <Button type="button" variant="secondary" size="sm" onClick={clearFilters}>
                        {t('usage_stats.clear_filters')}
                    </Button>
                </div>
            ) : (
                <DataStatusCard
                    status={status}
                    errorMessage={errorMessage}
                    onRetry={onRetry}
                    retrying={retrying}
                    emptyText={emptyText}
                    emptyHint={emptyHint}
                    loadingText={loadingText}
                    loadingFallback={loadingFallback}
                    skeletonVariant={skeletonVariant}
                    skeletonRowCount={skeletonRowCount}
                >
                    <div className={styles.busyShell}>
                        {refreshing && <BusyOverlay label={refreshingText || t('common.loading')} />}
                        <div
                            key={pageScope}
                            className={scrollClasses}
                            {...(scrollClassName ? pagingViewport : undefined)}
                        >
                            <div className={tableWrapClasses} {...(scrollClassName ? undefined : pagingViewport)}>
                                <table className={tableClasses}>
                                    {colGroup}
                                    <thead>
                                        <tr>{columns.map(renderHeader)}</tr>
                                    </thead>
                                    <tbody>{pagedRows.map((row, index) => renderSheetBodyRow(row, index))}</tbody>
                                </table>
                            </div>
                        </div>
                        {pagination && sortedRows.length > 0 && (
                            <div className={styles.paginationWrap}>
                                <Pagination
                                    total={sortedRows.length}
                                    page={currentPage}
                                    pageSize={pageSize}
                                    maxPage={mapPageRows ? totalPages : undefined}
                                    pageSizeOptions={pageSizeOptions}
                                    onPageChange={handlePageChange}
                                    onPageSizeChange={size => {
                                        setPageSize(size)
                                        setPage(1)
                                    }}
                                />
                            </div>
                        )}
                        {footerContent && <div className={styles.paginationWrap}>{footerContent}</div>}
                    </div>
                </DataStatusCard>
            )}
        </div>
    )
}

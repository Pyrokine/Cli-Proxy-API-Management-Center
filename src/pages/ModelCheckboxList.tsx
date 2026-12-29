import { Pagination } from '@/components/ui/Pagination'
import { SelectionCheckbox } from '@/components/ui/SelectionCheckbox'
import { usePagination } from '@/hooks/usePagination'
import type { ModelInfo } from '@/utils/models'
import { type RefObject, useLayoutEffect } from 'react'
import { useTranslation } from 'react-i18next'
import styles from './ModelDiscovery.module.scss'

export interface ModelCheckboxListViewState {
    page: number
    pageSize: number
    scrollTop: number
    filterKey: string
}

interface ModelCheckboxListProps {
    models: ModelInfo[]
    viewStateRef?: RefObject<ModelCheckboxListViewState | undefined>
    filterKey?: string
    selected: Set<string>
    missingModelNames: Set<string>
    onToggle: (name: string) => void
    disabled?: boolean
}

export function ModelCheckboxList({
    models,
    viewStateRef,
    filterKey = '',
    selected,
    missingModelNames,
    onToggle,
    disabled = false,
}: ModelCheckboxListProps) {
    const { t } = useTranslation()
    const pageSizeOptions = [20, 50]
    const saved = viewStateRef?.current?.filterKey === filterKey ? viewStateRef.current : undefined
    const { currentItems, currentPage, pageSize, viewportProps, goToPage, setPageSize } = usePagination(
        models,
        saved?.pageSize ?? pageSizeOptions[0],
        saved?.page ?? 1,
        filterKey
    )
    const listRef = viewportProps.ref
    const paged = models.length > pageSize
    useLayoutEffect(() => {
        const list = listRef.current
        if (!list || !viewStateRef) {
            return
        }
        const previous = viewStateRef.current
        if (previous?.filterKey === filterKey && previous.page === currentPage && previous.pageSize === pageSize) {
            list.scrollTop = previous.scrollTop
        } else if (!paged) {
            list.scrollTop = 0
        }
        return () => {
            viewStateRef.current = { page: currentPage, pageSize, scrollTop: list.scrollTop, filterKey }
        }
    }, [currentPage, filterKey, listRef, pageSize, paged, viewStateRef])
    return (
        <div>
            <div className={styles.list} {...viewportProps}>
                {currentItems.map(model => {
                    const configured = !missingModelNames.has(model.name)
                    const checked = configured || selected.has(model.name)
                    const label = model.alias || model.displayName || model.name
                    return (
                        <div
                            key={model.name}
                            className={[
                                styles.row,
                                checked ? styles.rowSelected : '',
                                configured ? styles.rowConfigured : '',
                            ]
                                .filter(Boolean)
                                .join(' ')}
                        >
                            <SelectionCheckbox
                                checked={checked}
                                disabled={disabled || configured}
                                onChange={() => onToggle(model.name)}
                                ariaLabel={model.name}
                            />
                            <button
                                type="button"
                                className={styles.model}
                                disabled={disabled || !missingModelNames.has(model.name)}
                                onClick={() => onToggle(model.name)}
                            >
                                <span className={styles.name}>{label}</span>
                                {label !== model.name && <span className={styles.alias}>{model.name}</span>}
                                {model.description && <span className={styles.description}>{model.description}</span>}
                            </button>
                            <span className={styles.status}>
                                {t(
                                    configured
                                        ? 'ai_providers.models_already_configured'
                                        : 'ai_providers.models_available_to_add'
                                )}
                            </span>
                        </div>
                    )
                })}
            </div>
            {paged && (
                <Pagination
                    total={models.length}
                    page={currentPage}
                    pageSize={pageSize}
                    pageSizeOptions={pageSizeOptions}
                    onPageChange={goToPage}
                    onPageSizeChange={size => {
                        setPageSize(size)
                        if (listRef.current) {
                            listRef.current.scrollTop = 0
                        }
                    }}
                />
            )}
        </div>
    )
}

/**
 * 通知中心：铃铛图标 + 未读计数 + 下拉面板
 */
import { Button } from '@/components/ui/Button'
import { IconBell, IconCheckCheck, IconTrash2 } from '@/components/ui/icons'
import { Pagination } from '@/components/ui/Pagination'
import { usePagination } from '@/hooks/usePagination'
import type { PersistentNotification } from '@/stores/useNotificationStore'
import { useNotificationStore } from '@/stores/useNotificationStore'
import { PERSISTENT_NOTIFICATION_SOURCES } from '@/utils/notifications'
import { DAY_MS, HOUR_MS, MINUTE_MS } from '@/utils/time/durations'
import type { TFunction } from 'i18next'
import { useCallback, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import styles from './NotificationCenter.module.scss'

function formatRelativeTime(timestamp: number, t: TFunction): string {
    const elapsedMs = Date.now() - timestamp
    if (elapsedMs < MINUTE_MS) {
        return t('notifications.just_now')
    }
    if (elapsedMs < HOUR_MS) {
        return t('notifications.minutes_ago', { count: Math.floor(elapsedMs / MINUTE_MS) })
    }
    if (elapsedMs < DAY_MS) {
        return t('notifications.hours_ago', { count: Math.floor(elapsedMs / HOUR_MS) })
    }
    return t('notifications.days_ago', { count: Math.floor(elapsedMs / DAY_MS) })
}

function NotificationItem({
    item,
    onClick,
    t,
}: {
    item: PersistentNotification
    onClick: (id: string) => void
    t: TFunction
}) {
    const sourceLabel = t(PERSISTENT_NOTIFICATION_SOURCES[item.source]?.labelKey ?? 'notifications.sources.unknown')
    return (
        <div className={`${styles.item} ${item.read ? '' : styles.unread}`} onClick={() => onClick(item.id)}>
            <span className={`${styles.itemDot} ${styles[item.type]}`} />
            <div className={styles.itemContent}>
                <div className={styles.itemMessage}>{item.message}</div>
                <div className={styles.itemMeta}>
                    <span className={styles.itemTime}>{formatRelativeTime(item.timestamp, t)}</span>
                    <span className={styles.itemSource}>{sourceLabel}</span>
                </div>
            </div>
        </div>
    )
}

export function NotificationCenter() {
    const { t } = useTranslation()
    const panelOpen = useNotificationStore(s => s.panelOpen)
    const persistentNotifications = useNotificationStore(s => s.persistentNotifications)
    const togglePanel = useNotificationStore(s => s.togglePanel)
    const closePanel = useNotificationStore(s => s.closePanel)
    const markAsRead = useNotificationStore(s => s.markAsRead)
    const markAllAsRead = useNotificationStore(s => s.markAllAsRead)
    const clearAllPersistent = useNotificationStore(s => s.clearAllPersistent)
    const unreadCount = useNotificationStore(s => s.unreadCount)

    const pageSizes = [5, 10, 20]
    const maxBadgeCount = 99
    const { currentItems, currentPage, pageSize, viewportProps, goToPage, setPageSize } = usePagination(
        persistentNotifications,
        pageSizes[0]
    )
    const count = unreadCount()
    const insideMouseDownRef = useRef<MouseEvent | null>(null)

    // 分页下拉选项通过 Portal 渲染，React 仍会把事件传给通知面板
    useEffect(() => {
        if (!panelOpen) {
            return undefined
        }
        const handler = (event: MouseEvent) => {
            const clickedInside = insideMouseDownRef.current === event
            insideMouseDownRef.current = null
            if (!clickedInside) {
                closePanel()
            }
        }
        document.addEventListener('mousedown', handler)
        return () => document.removeEventListener('mousedown', handler)
    }, [panelOpen, closePanel])

    const handleItemClick = useCallback(
        (id: string) => {
            markAsRead(id)
        },
        [markAsRead]
    )

    return (
        <div
            className={styles.wrapper}
            onMouseDown={event => {
                if (panelOpen) {
                    insideMouseDownRef.current = event.nativeEvent
                }
            }}
        >
            <Button
                variant="ghost"
                size="sm"
                onClick={togglePanel}
                title={t('notifications.title')}
                className={styles.bellButton}
            >
                <IconBell size={16} />
                {count > 0 && (
                    <span className={styles.badge}>{count > maxBadgeCount ? `${maxBadgeCount}+` : count}</span>
                )}
            </Button>

            {panelOpen && (
                <div className={styles.panel}>
                    <div className={styles.panelHeader}>
                        <span className={styles.panelTitle}>{t('notifications.title')}</span>
                        <div className={styles.panelActions}>
                            <Button
                                variant="ghost"
                                size="sm"
                                onClick={markAllAsRead}
                                disabled={count === 0}
                                title={t('notifications.mark_all_read')}
                            >
                                <IconCheckCheck size={14} />
                            </Button>
                            <Button
                                variant="ghost"
                                size="sm"
                                onClick={clearAllPersistent}
                                disabled={persistentNotifications.length === 0}
                                title={t('notifications.clear_all')}
                            >
                                <IconTrash2 size={14} />
                            </Button>
                        </div>
                    </div>
                    <div className={styles.panelBody} {...viewportProps}>
                        {persistentNotifications.length === 0 ? (
                            <div className={styles.empty}>{t('notifications.empty')}</div>
                        ) : (
                            currentItems.map(item => (
                                <NotificationItem key={item.id} item={item} onClick={handleItemClick} t={t} />
                            ))
                        )}
                    </div>
                    {persistentNotifications.length > pageSize && (
                        <Pagination
                            total={persistentNotifications.length}
                            page={currentPage}
                            pageSize={pageSize}
                            pageSizeOptions={pageSizes}
                            onPageChange={goToPage}
                            onPageSizeChange={setPageSize}
                        />
                    )}
                </div>
            )}
        </div>
    )
}

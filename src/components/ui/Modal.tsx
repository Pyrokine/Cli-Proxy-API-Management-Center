import {
    type MouseEvent as ReactMouseEvent,
    type PropsWithChildren,
    type ReactNode,
    type RefObject,
    useCallback,
    useEffect,
    useId,
    useLayoutEffect,
    useRef,
    useState,
} from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { IconX } from './icons'
import { lockScroll, unlockScroll } from './scrollLock'

interface ModalProps {
    open: boolean
    title?: ReactNode
    onClose: () => void
    footer?: ReactNode
    width?: number | string
    className?: string
    overlayClassName?: string
    closeDisabled?: boolean
    closeBehavior?: 'after-animation' | 'immediate'
    closeOnOverlay?: boolean
    closeOnEscape?: boolean
    closeLabel?: string
    initialFocusId?: string
    returnFocusId?: string
    bodyScrollRef?: RefObject<number>
    bodyScrollReady?: boolean
}

const CLOSE_ANIMATION_DURATION = 350
const FOCUSABLE_SELECTOR = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
].join(',')
const activeModalStack: string[] = []

const removeActiveModal = (modalId: string) => {
    const index = activeModalStack.lastIndexOf(modalId)
    if (index >= 0) {
        activeModalStack.splice(index, 1)
    }
}

const focusableElements = (root: HTMLElement): HTMLElement[] =>
    Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(element => {
        if (element.getAttribute('aria-hidden') === 'true' || element.closest('[aria-hidden="true"], [inert]')) {
            return false
        }
        const style = window.getComputedStyle(element)
        return style.display !== 'none' && style.visibility !== 'hidden' && element.getClientRects().length > 0
    })

export function Modal({
    open,
    title,
    onClose,
    footer,
    width = 520,
    className,
    overlayClassName,
    closeDisabled = false,
    closeBehavior = 'after-animation',
    closeOnOverlay = true,
    closeOnEscape = true,
    closeLabel,
    initialFocusId,
    returnFocusId,
    bodyScrollRef,
    bodyScrollReady = true,
    children,
}: PropsWithChildren<ModalProps>) {
    const { t } = useTranslation()
    const resolvedCloseLabel = closeLabel ?? t('common.close')
    const [isVisible, setIsVisible] = useState(false)
    const [isClosing, setIsClosing] = useState(false)
    const closeTimerRef = useRef<number | null>(null)
    const dialogRef = useRef<HTMLDivElement | null>(null)
    const bodyRef = useRef<HTMLDivElement | null>(null)
    const previousFocusRef = useRef<HTMLElement | null>(null)
    const focusCapturedRef = useRef(false)
    const returnFocusIdRef = useRef(returnFocusId)
    const onCloseRef = useRef(onClose)
    const modalId = useId()
    const titleId = useId()

    useEffect(() => {
        returnFocusIdRef.current = returnFocusId
    }, [returnFocusId])

    useEffect(() => {
        onCloseRef.current = onClose
    }, [onClose])

    const startClose = useCallback((notifyParent: boolean) => {
        if (closeTimerRef.current !== null) {
            return
        }
        setIsClosing(true)
        closeTimerRef.current = window.setTimeout(() => {
            setIsVisible(false)
            setIsClosing(false)
            closeTimerRef.current = null
            if (notifyParent) {
                onCloseRef.current()
            }
        }, CLOSE_ANIMATION_DURATION)
    }, [])

    useLayoutEffect(() => {
        if (!open) {
            return undefined
        }
        if (closeTimerRef.current !== null) {
            window.clearTimeout(closeTimerRef.current)
            closeTimerRef.current = null
        }
        let cancelled = false
        queueMicrotask(() => {
            if (!cancelled) {
                setIsVisible(true)
                if (closeTimerRef.current === null) {
                    setIsClosing(false)
                }
            }
        })
        return () => {
            cancelled = true
        }
    }, [open])

    useLayoutEffect(() => {
        const body = bodyRef.current
        const ready = open && bodyScrollReady
        if (!ready || !body || !bodyScrollRef) {
            return undefined
        }
        body.scrollTop = bodyScrollRef.current
        return () => {
            bodyScrollRef.current = body.scrollTop
        }
    }, [bodyScrollReady, bodyScrollRef, isVisible, open])

    useEffect(() => {
        if (open || !isVisible) {
            return undefined
        }
        let cancelled = false
        queueMicrotask(() => {
            if (!cancelled) {
                startClose(false)
            }
        })
        return () => {
            cancelled = true
        }
    }, [open, isVisible, startClose])

    const handleClose = useCallback(() => {
        if (closeDisabled) {
            return
        }
        if (closeBehavior === 'immediate') {
            onClose()
            return
        }
        startClose(true)
    }, [closeBehavior, closeDisabled, onClose, startClose])

    const restoreFocus = useCallback(() => {
        if (!focusCapturedRef.current || typeof document === 'undefined') {
            return
        }
        focusCapturedRef.current = false
        const previousFocus = previousFocusRef.current
        previousFocusRef.current = null
        const restore = () => {
            const currentReturnFocusId = returnFocusIdRef.current
            const explicitTarget = currentReturnFocusId ? document.getElementById(currentReturnFocusId) : null
            const target = explicitTarget ?? (previousFocus?.isConnected ? previousFocus : null)
            target?.focus({ preventScroll: true })
        }
        if (typeof window.requestAnimationFrame === 'function') {
            window.requestAnimationFrame(restore)
        } else {
            restore()
        }
    }, [])

    useEffect(() => {
        return () => {
            if (closeTimerRef.current !== null) {
                window.clearTimeout(closeTimerRef.current)
            }
            restoreFocus()
        }
    }, [restoreFocus])

    const shouldLockScroll = open || isVisible

    useEffect(() => {
        if (!shouldLockScroll) {
            return undefined
        }
        activeModalStack.push(modalId)
        lockScroll()
        return () => {
            removeActiveModal(modalId)
            unlockScroll()
        }
    }, [modalId, shouldLockScroll])

    useEffect(() => {
        const shouldCaptureFocus = open && isVisible && !focusCapturedRef.current
        if (!shouldCaptureFocus || typeof document === 'undefined') {
            return undefined
        }
        const active = document.activeElement
        previousFocusRef.current = active instanceof HTMLElement ? active : null
        focusCapturedRef.current = true
        const frame = window.requestAnimationFrame(() => {
            const dialog = dialogRef.current
            if (!dialog || activeModalStack[activeModalStack.length - 1] !== modalId) {
                return
            }
            const explicitTarget = initialFocusId ? document.getElementById(initialFocusId) : null
            if (explicitTarget && dialog.contains(explicitTarget)) {
                explicitTarget.focus({ preventScroll: true })
                return
            }
            const current = document.activeElement
            if (current instanceof HTMLElement && dialog.contains(current)) {
                return
            }
            const first = focusableElements(dialog)[0]
            ;(first ?? dialog).focus({ preventScroll: true })
        })
        return () => window.cancelAnimationFrame(frame)
    }, [initialFocusId, isVisible, modalId, open])

    useEffect(() => {
        if (!open && !isVisible) {
            restoreFocus()
        }
    }, [isVisible, open, restoreFocus])

    useEffect(() => {
        if (!shouldLockScroll || typeof document === 'undefined') {
            return undefined
        }
        const handleKeyDown = (event: KeyboardEvent) => {
            if (activeModalStack[activeModalStack.length - 1] !== modalId) {
                return
            }
            if (event.key === 'Escape' && closeOnEscape) {
                event.preventDefault()
                event.stopPropagation()
                handleClose()
                return
            }
            if (event.key !== 'Tab') {
                return
            }
            const dialog = dialogRef.current
            if (!dialog) {
                return
            }
            const elements = focusableElements(dialog)
            if (elements.length === 0) {
                event.preventDefault()
                dialog.focus({ preventScroll: true })
                return
            }
            const active = document.activeElement
            const first = elements[0]
            const last = elements[elements.length - 1]
            const currentEdge = event.shiftKey ? first : last
            if (active === currentEdge || !dialog.contains(active)) {
                event.preventDefault()
                const next = event.shiftKey ? last : first
                next.focus({ preventScroll: true })
            }
        }
        document.addEventListener('keydown', handleKeyDown, true)
        return () => document.removeEventListener('keydown', handleKeyDown, true)
    }, [closeOnEscape, handleClose, modalId, shouldLockScroll])

    if (!open && !isVisible) {
        return null
    }

    const overlayClass = [
        'modal-overlay',
        isClosing ? 'modal-overlay-closing' : 'modal-overlay-entering',
        overlayClassName,
    ]
        .filter(Boolean)
        .join(' ')
    const modalClass = ['modal', isClosing ? 'modal-closing' : 'modal-entering', className].filter(Boolean).join(' ')

    const handleOverlayMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
        if (closeOnOverlay && event.target === event.currentTarget) {
            handleClose()
        }
    }

    const modalContent = (
        <div className={overlayClass} onMouseDown={handleOverlayMouseDown}>
            <div
                ref={dialogRef}
                className={modalClass}
                style={{ width }}
                role="dialog"
                aria-modal="true"
                aria-labelledby={title ? titleId : undefined}
                aria-label={title ? undefined : resolvedCloseLabel}
                tabIndex={-1}
            >
                <button
                    type="button"
                    className="modal-close-floating"
                    onClick={handleClose}
                    aria-label={resolvedCloseLabel}
                    disabled={closeDisabled}
                >
                    <IconX size={20} />
                </button>
                <div className="modal-header">
                    <div className="modal-title" id={titleId}>
                        {title}
                    </div>
                </div>
                <div ref={bodyRef} className="modal-body">
                    {children}
                </div>
                {footer && <div className="modal-footer">{footer}</div>}
            </div>
        </div>
    )

    if (typeof document === 'undefined') {
        return modalContent
    }

    return createPortal(modalContent, document.body)
}

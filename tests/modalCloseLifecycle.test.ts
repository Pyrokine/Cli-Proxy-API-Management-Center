import { expect, mock, test } from 'bun:test'
import { sourceCallback } from './sourceCallbacks'

test('a pending animation closes once with the current parent callback', () => {
    const before = mock()
    const after = mock()
    const onCloseRef = { current: before }
    const closeTimerRef = { current: null as number | null }
    const setIsClosing = mock()
    const setIsVisible = mock()
    let finish: (() => void) | undefined
    const setTimeout = mock((callback: () => void) => {
        finish = callback
        return 1
    })
    const startClose = sourceCallback<(notifyParent: boolean) => void>('components/ui/Modal.tsx', 'startClose', {
        onCloseRef,
        closeTimerRef,
        setIsClosing,
        setIsVisible,
        window: { setTimeout },
        CLOSE_ANIMATION_DURATION: 350,
    })

    startClose(true)
    onCloseRef.current = after
    startClose(true)
    expect(setTimeout).toHaveBeenCalledTimes(1)
    expect(setIsClosing).toHaveBeenCalledWith(true)
    if (!finish) {
        throw new Error('Expected an animation timer')
    }
    finish()
    expect(before).not.toHaveBeenCalled()
    expect(after).toHaveBeenCalledTimes(1)
    expect(closeTimerRef.current).toBeNull()
    expect(setIsVisible).toHaveBeenCalledWith(false)
})

test('route modal scroll waits for loaded content and snapshots the live body before unmount', () => {
    const savedTop = 640
    const scrolledTop = 815
    const bodyScrollRef = { current: savedTop }
    const body = { scrollTop: 0 }
    const scope = { open: true, bodyRef: { current: body }, bodyScrollRef, bodyScrollReady: false }
    const restore = () =>
        sourceCallback<() => (() => void) | undefined>(
            'components/ui/Modal.tsx',
            'useLayoutEffect',
            scope,
            'body.scrollTop = bodyScrollRef.current'
        )()
    expect(restore()).toBeUndefined()
    expect(body.scrollTop).toBe(0)
    expect(bodyScrollRef.current).toBe(savedTop)
    scope.bodyScrollReady = true
    const cleanup = restore()!
    expect(body.scrollTop).toBe(savedTop)
    body.scrollTop = scrolledTop
    cleanup()
    expect(bodyScrollRef.current).toBe(scrolledTop)
    body.scrollTop = 0
    restore()!()
    expect(body.scrollTop).toBe(scrolledTop)
    scope.open = false
    expect(restore()).toBeUndefined()
})

test('ordinary modal bodies retain their live scroll when no route snapshot is provided', () => {
    const body = { scrollTop: 420 }
    const cleanup = sourceCallback<() => (() => void) | undefined>(
        'components/ui/Modal.tsx',
        'useLayoutEffect',
        { open: true, bodyRef: { current: body }, bodyScrollRef: undefined, bodyScrollReady: true },
        'body.scrollTop = bodyScrollRef.current'
    )()
    expect(cleanup).toBeUndefined()
    expect(body.scrollTop).toBe(420)
})

test('modal focus return uses the current connected trigger without scrolling its parent', () => {
    const previous = { isConnected: true, focus: mock() }
    const explicit = { focus: mock() }
    const frames: Array<() => void> = []
    const focusCapturedRef = { current: true }
    const previousFocusRef = { current: previous as typeof previous | null }
    const returnFocusIdRef = { current: 'child-trigger' }
    const restoreFocus = sourceCallback<() => void>('components/ui/Modal.tsx', 'restoreFocus', {
        focusCapturedRef,
        previousFocusRef,
        returnFocusIdRef,
        document: { getElementById: (id: string) => (id === 'child-trigger' ? explicit : null) },
        window: { requestAnimationFrame: (callback: () => void) => frames.push(callback) },
    })
    restoreFocus()
    expect(focusCapturedRef.current).toBe(false)
    expect(previousFocusRef.current).toBeNull()
    expect(explicit.focus).not.toHaveBeenCalled()
    frames.shift()!()
    expect(explicit.focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(previous.focus).not.toHaveBeenCalled()
    restoreFocus()
    expect(frames).toHaveLength(0)
})

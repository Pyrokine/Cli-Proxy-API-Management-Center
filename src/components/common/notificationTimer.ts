interface TimerClock {
    now: () => number
    schedule: (callback: () => void, delay: number) => unknown
    cancel: (handle: unknown) => void
}

const clock: TimerClock = {
    now: () => performance.now(),
    schedule: (callback, delay) => setTimeout(callback, delay),
    cancel: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

export function createNotificationTimer(duration: number, onExpire: () => void, timing: TimerClock = clock) {
    let remaining = duration
    let startedAt: number | undefined
    let handle: unknown
    let active = false
    let finished = false
    const pauses = new Set<string>()

    function stopCountdown() {
        if (startedAt === undefined) {
            return
        }
        remaining = Math.max(0, remaining - Math.max(0, timing.now() - startedAt))
        timing.cancel(handle)
        startedAt = undefined
    }

    function resumeCountdown() {
        const canStart = active && startedAt === undefined && !finished
        const canExpire = duration > 0 && pauses.size === 0
        if (!canStart || !canExpire) {
            return
        }
        startedAt = timing.now()
        handle = timing.schedule(() => {
            startedAt = undefined
            finished = true
            onExpire()
        }, remaining)
    }

    return {
        start() {
            active = true
            resumeCountdown()
        },
        setPaused(reason: 'hover' | 'focus' | 'hidden', paused: boolean) {
            if (finished) {
                return
            }
            if (paused) {
                pauses.add(reason)
                stopCountdown()
            } else {
                pauses.delete(reason)
                resumeCountdown()
            }
        },
        stop() {
            active = false
            stopCountdown()
        },
        dispose() {
            finished = true
            stopCountdown()
            pauses.clear()
        },
    }
}

import { isAuthFileUploadInFlight, withAuthFileUploadLock } from '@/features/authFiles/uploadLock'
import { describe, expect, mock, test } from 'bun:test'

const deferred = <T>() => {
    let resolve!: (value: T) => void
    let reject!: (reason?: unknown) => void
    const promise = new Promise<T>((res, rej) => {
        resolve = res
        reject = rej
    })
    return { promise, resolve, reject }
}

describe('shared credential upload lock', () => {
    test('allows one upload across all vendor sections and releases after success', async () => {
        const pending = deferred<string>()
        const first = withAuthFileUploadLock(() => pending.promise)
        await Promise.resolve()
        const wasBusy = isAuthFileUploadInFlight()
        const second = mock(async () => 'second')
        const blocked = await withAuthFileUploadLock(second).finally(() => pending.resolve('first'))
        const uploaded = await first
        expect(wasBusy).toBe(true)
        expect(blocked).toEqual({ started: false })
        expect(second).not.toHaveBeenCalled()
        expect(uploaded).toEqual({ started: true, value: 'first' })
        expect(isAuthFileUploadInFlight()).toBe(false)
    })

    test('releases the lock after upload failure', async () => {
        // noinspection ES6RedundantAwait
        await expect(
            withAuthFileUploadLock(async () => {
                throw new Error('upload failed')
            })
        ).rejects.toThrow('upload failed')
        expect(isAuthFileUploadInFlight()).toBe(false)
        expect(await withAuthFileUploadLock(async () => 'retry')).toEqual({ started: true, value: 'retry' })
    })
})

import { copyToClipboard } from '@/utils/clipboard'
import { expect, mock, test } from 'bun:test'

test.each([
    { mode: 'copies', copied: true },
    { mode: 'refuses', copied: false },
    { mode: 'throws', copied: false },
    { mode: 'missing', copied: false },
])('legacy clipboard $mode leaves no temporary field or focus behind', async ({ mode, copied }) => {
    const descriptors = {
        navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
        document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    }
    const text = 'synthetic clipboard value'
    let attached = false
    let focused = 'original'
    const appendChild = mock(() => {
        attached = true
    })
    const textarea = {
        value: '',
        style: {},
        setAttribute: mock(),
        focus: () => {
            focused = 'temporary'
        },
        select: mock(),
        setSelectionRange: mock(),
        remove: () => {
            attached = false
        },
    }
    let fieldAtCopy: { attached: boolean; value: string } | undefined
    const execCommand = mock((_: string) => {
        fieldAtCopy = { attached, value: textarea.value }
        if (mode === 'throws') {
            throw new Error('legacy copy failed')
        }
        return mode === 'copies'
    })
    try {
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            value: {
                clipboard: {
                    writeText: async () => {
                        throw new Error('modern clipboard unavailable')
                    },
                },
            },
        })
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: {
                body: { appendChild },
                activeElement: {
                    focus: () => {
                        focused = 'original'
                    },
                },
                createElement: () => textarea,
                ...(mode === 'missing' ? {} : { execCommand }),
            },
        })

        expect(await copyToClipboard(text)).toBe(copied)
        expect(attached).toBe(false)
        expect(focused).toBe('original')
        expect(appendChild).toHaveBeenCalledTimes(mode === 'missing' ? 0 : 1)
        expect(execCommand).toHaveBeenCalledTimes(mode === 'missing' ? 0 : 1)
        if (mode !== 'missing') {
            expect(execCommand).toHaveBeenCalledWith('copy')
            expect(fieldAtCopy).toEqual({ attached: true, value: text })
            expect(textarea.setSelectionRange).toHaveBeenCalledWith(0, text.length)
        }
    } finally {
        for (const [name, descriptor] of Object.entries(descriptors)) {
            if (descriptor) {
                Object.defineProperty(globalThis, name, descriptor)
            } else {
                Reflect.deleteProperty(globalThis, name)
            }
        }
    }
})

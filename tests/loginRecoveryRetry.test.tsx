import { Button } from '@/components/ui/Button'
import { apiClient } from '@/services/api/client'
import type { ApiError } from '@/types'
import { MINUTE_MS, SECOND_MS } from '@/utils/time/durations'
import { describe, expect, mock, test } from 'bun:test'
import React from 'react'
import ts from 'typescript'
import { sourceCallback, sourceExpression, sourceInitializer } from './sourceCallbacks'

const file = 'pages/LoginPage.tsx'
const initialTime = Date.parse('2026-12-05T10:00:00Z')
const retrySeconds = 30
const retryAt = initialTime + retrySeconds * SECOND_MS
const banDuration = 30 * MINUTE_MS
const bannedUntil = new Date(initialTime + banDuration).toISOString()
const t = (key: string) => key
const noop = () => {}

async function loginError(body: Record<string, unknown>, headers: Record<string, string> = {}): Promise<ApiError> {
    const originalFetch = globalThis.fetch
    const transport = mock(async () => new Response(JSON.stringify(body), { status: 429, headers }))
    globalThis.fetch = Object.assign(transport, { preconnect: noop })
    const Client = apiClient.constructor as new () => typeof apiClient
    try {
        await new Client().createManagementSession('https://login-recovery.invalid', 'synthetic-management-key')
    } catch (error: unknown) {
        expect(transport).toHaveBeenCalledTimes(1)
        expect((error as ApiError).status).toBe(429)
        return error as ApiError
    } finally {
        globalThis.fetch = originalFetch
    }
    throw new Error('Expected the synthetic login to be rate limited')
}

describe('management login recovery countdown', () => {
    test('reopens the submit button at the recovery deadline while retaining the full source ban', async () => {
        const failure = await loginError(
            { code: 'management_rate_limited', banned_until: bannedUntil, retry_after_seconds: 30 },
            { 'Retry-After': '30' }
        )
        expect(failure.retryAfterSeconds).toBe(retrySeconds)
        expect(failure.rateLimitUntil).toBe(bannedUntil)
        let clock = initialTime
        let deadline: number | null = null
        let message = ''
        const setRateLimitUntil = (value: number | null) => {
            deadline = value
        }
        const setClock = (value: number) => {
            clock = value
        }
        const setError = (value: string) => {
            message = value
        }
        const fakeDate = { now: mock(() => initialTime), parse: Date.parse }
        const rateLimitDeadlineFromError = sourceInitializer<(error: unknown) => number | null>(
            file,
            'rateLimitDeadlineFromError',
            { Date: fakeDate }
        )
        const applyLoginError = sourceCallback<(error: unknown) => number | null>(file, 'applyLoginError', {
            rateLimitDeadlineFromError,
            setRateLimitUntil,
            setClock,
            setError,
            getLocalizedErrorMessage: () => 'rate limited',
            t,
            Date: fakeDate,
        })
        expect(applyLoginError(failure)).toBe(retryAt)
        const remaining = () =>
            sourceInitializer<number>(file, 'rateLimitRemaining', { rateLimitUntil: deadline, clock })
        const button = () =>
            sourceExpression<React.ReactElement<React.ComponentProps<typeof Button>>>(
                file,
                (node, tree) => ts.isJsxElement(node) && node.openingElement.tagName.getText(tree) === 'Button',
                { React, Button, loading: false, rateLimitRemaining: remaining(), t }
            )
        const login = mock(async () => {})
        const submit = () =>
            sourceCallback<(event: { preventDefault: () => void }) => Promise<void>>(file, 'handleSubmit', {
                submitting: { current: false },
                rateLimitRemaining: remaining(),
                managementKey: 'synthetic-correct-key',
                apiBase: 'https://login-recovery.invalid',
                detectedBase: '',
                normalizeApiBase: (value: string) => value,
                rememberPassword: false,
                setManagementKey: noop,
                setLoading: noop,
                setError,
                restoreSession: async () => false,
                login,
                useAuthStore: { getState: () => ({}) },
                setRememberPassword: noop,
                setStorageWarning: noop,
                insecureStorage: false,
                rateLimitsApi: { getStatus: async () => ({ failed_login_notices: [] }) },
                showNotification: noop,
                t,
            })({ preventDefault: noop })
        let tick: (() => void) | undefined
        const startCountdown = sourceCallback<() => (() => void) | undefined>(
            file,
            'useEffect',
            {
                rateLimitUntil: deadline,
                Date: fakeDate,
                setClock,
                setRateLimitUntil,
                setError,
                window: {
                    setInterval: (callback: () => void) => {
                        tick = callback
                        return 1
                    },
                    clearInterval: noop,
                },
            },
            'if (rateLimitUntil === null)'
        )
        const cleanup = startCountdown()
        expect(remaining()).toBe(retrySeconds)
        expect(button().props.disabled).toBe(true)
        fakeDate.now.mockReturnValue(retryAt - SECOND_MS)
        tick!()
        expect(remaining()).toBe(1)
        expect(button().props.disabled).toBe(true)
        await submit()
        expect(login).not.toHaveBeenCalled()
        fakeDate.now.mockReturnValue(retryAt)
        tick!()
        expect(deadline).toBeNull()
        expect(message).toBe('')
        expect(button().props.disabled).toBe(false)
        await submit()
        expect(login).toHaveBeenCalledTimes(1)
        expect(login).toHaveBeenCalledWith({
            apiBase: 'https://login-recovery.invalid',
            managementKey: 'synthetic-correct-key',
            rememberPassword: false,
        })
        expect(failure.rateLimitUntil).toBe(bannedUntil)
        cleanup?.()
    })

    test('accepts a retry header alone and the legacy ban deadline when recovery fields are absent', async () => {
        const deadline = sourceInitializer<(error: unknown) => number | null>(file, 'rateLimitDeadlineFromError', {
            Date: { now: () => initialTime, parse: Date.parse },
        })
        const headerOnly = await loginError({ banned_until: bannedUntil }, { 'Retry-After': '30' })
        expect(deadline(headerOnly)).toBe(retryAt)
        const legacy = await loginError({ banned_until: bannedUntil })
        expect(legacy.retryAfterSeconds).toBeUndefined()
        expect(deadline(legacy)).toBe(initialTime + banDuration)
        expect(deadline({ status: 429, rateLimitUntil: 'invalid' })).toBeNull()
        expect(deadline({ status: 429, rateLimitUntil: new Date(initialTime - 1000).toISOString() })).toBeNull()
        expect(deadline({ status: 401, retryAfterSeconds: 30, rateLimitUntil: bannedUntil })).toBeNull()
    })
})

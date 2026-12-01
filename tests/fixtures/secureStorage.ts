import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

export const tokenFor = (key: string) => createHash('sha256').update(key).digest('hex')

export function installAuthFetch(): void {
    globalThis.fetch = Object.assign(
        async (input: string | URL | Request, options: RequestInit = {}) => {
            if (new URL(String(input)).pathname === '/v0/management/session' && options.method === 'POST') {
                const key = new Headers(options.headers).get('Authorization')?.replace(/^Bearer /, '')
                assert.ok(key)
                return Response.json({ session_token: tokenFor(key) }, { status: 201 })
            }
            return new Response(null, { status: 204 })
        },
        {
            preconnect: () => {},
        }
    )
}

export function installSubtleCrypto(originalCrypto: Crypto, subtle: SubtleCrypto): () => void {
    const cryptoProxy = new Proxy(originalCrypto, {
        get: (target, property) => {
            if (property === 'subtle') {
                return subtle
            }
            const value = Reflect.get(target, property, target)
            return typeof value === 'function' ? value.bind(target) : value
        },
    })
    Object.defineProperty(globalThis, 'crypto', {
        configurable: true,
        writable: true,
        value: cryptoProxy,
    })
    return () => {
        Object.defineProperty(globalThis, 'crypto', {
            configurable: true,
            writable: true,
            value: originalCrypto,
        })
    }
}

export function installDecryptFailure(): () => void {
    const originalCrypto = globalThis.crypto
    const subtle = new Proxy(originalCrypto.subtle, {
        get: (target, property) => {
            if (property === 'decrypt') {
                return async () => {
                    throw new Error('temporary decrypt failure')
                }
            }
            const value = Reflect.get(target, property, target)
            return typeof value === 'function' ? value.bind(target) : value
        },
    })
    return installSubtleCrypto(originalCrypto, subtle)
}

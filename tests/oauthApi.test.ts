import { apiClient } from '@/services/api/client'
import { isSessionProxyValid, isSiwcCallbackForState, oauthApi } from '@/services/api/oauth'
import { describe, expect, spyOn, test } from 'bun:test'

describe('OAuth API lifecycle contract', () => {
    test('starts Copilot on the existing device route and keeps the nonce out of query params', async () => {
        const body = {
            status: 'ok',
            flow: 'device',
            state: 'fixture-state',
            user_code: 'ABCD-1234',
            expires_in: 900,
            url: 'https://github.com/login/device',
        }
        const get = spyOn(apiClient, 'get').mockResolvedValue(body)
        try {
            expect(await oauthApi.startAuth('copilot', { nonce: 'proof-fixture' })).toEqual(body)
            expect(get).toHaveBeenCalledWith('/copilot-auth-url', {
                params: undefined,
                headers: { 'X-CPA-OAuth-Token': 'proof-fixture' },
                signal: undefined,
                mutationReadback: expect.any(Function),
            })
        } finally {
            get.mockRestore()
        }
    })

    test('keeps an omitted proxy separate from clearing the proxy of an exact credential', async () => {
        const get = spyOn(apiClient, 'get').mockResolvedValue({ status: 'ok' })
        const post = spyOn(apiClient, 'post').mockResolvedValue({ status: 'ok' })
        const target = { name: 'fixture.json', authIndex: 'index-2' }
        try {
            await oauthApi.startAuth('codex', { nonce: 'proof-fixture' })
            expect(get.mock.calls[0][0]).toBe('/codex-auth-url')
            await oauthApi.startAuth('codex', { nonce: 'proof-fixture', target })
            expect(post.mock.calls[0].slice(0, 2)).toEqual([
                '/oauth/start',
                {
                    provider: 'codex',
                    nonce: 'proof-fixture',
                    name: 'fixture.json',
                    auth_index: 'index-2',
                },
            ])
            await oauthApi.startAuth('codex', { nonce: 'proof-fixture', target, proxyUrl: '' })
            expect(post.mock.calls[1][1]).toMatchObject({ proxy_url: '', auth_index: 'index-2' })
            const proxyUrl = 'socks5h://user-fixture:pass-fixture@proxy.invalid:1080'
            await oauthApi.startAuth('anthropic', { nonce: 'proof-fixture', proxyUrl })
            expect(post.mock.calls[2][1]).toEqual({ provider: 'claude', nonce: 'proof-fixture', proxy_url: proxyUrl })
            expect(post.mock.calls[2][2]?.params).toEqual({ is_webui: true })
            expect(isSessionProxyValid(proxyUrl)).toBe(true)
            expect(isSessionProxyValid('direct')).toBe(true)
            for (const invalid of ['file:///example', 'https://proxy.invalid/p', 'http://proxy.invalid/?key=x']) {
                expect(isSessionProxyValid(invalid)).toBe(false)
            }
        } finally {
            get.mockRestore()
            post.mockRestore()
        }
    })

    test('reads SIWC eligibility by index and posts a nonce-scoped callback for the same state', async () => {
        const get = spyOn(apiClient, 'get').mockResolvedValue({ status: 'invalid', bindable: true })
        const post = spyOn(apiClient, 'post').mockResolvedValue({ status: 'ok' })
        const signal = new AbortController().signal
        const proof = { 'X-CPA-OAuth-Token': 'proof-fixture' }
        const callback = 'http://127.0.0.1:1455/auth/callback?code=fixture&state=fixture-state'
        try {
            expect(await oauthApi.getSiwcStatus({ name: 'file.json', authIndex: 'idx' }, signal)).toEqual({
                status: 'invalid',
                bindable: true,
            })
            expect(get).toHaveBeenCalledWith('/oauth/siwc/status', { params: { auth_index: 'idx' }, signal })
            await oauthApi.startSiwcBinding('file.json', 'proof-fixture', signal)
            expect(post).toHaveBeenLastCalledWith(
                '/oauth/siwc/bind',
                { name: 'file.json', nonce: 'proof-fixture' },
                {
                    headers: proof,
                    signal,
                    mutationReadback: expect.any(Function),
                }
            )
            expect(isSiwcCallbackForState(callback, 'fixture-state')).toBe(true)
            expect(isSiwcCallbackForState(callback, 'different')).toBe(false)
            expect(isSiwcCallbackForState(`${callback}&state=fixture-state`, 'fixture-state')).toBe(false)
            await oauthApi.submitSiwcCallback(callback, 'proof-fixture', 'fixture-state', signal)
            expect(post).toHaveBeenLastCalledWith(
                '/oauth/siwc/callback',
                {
                    state: 'fixture-state',
                    provider: 'siwc',
                    redirect_url: callback,
                },
                { headers: proof, signal, mutationReadback: expect.any(Function) }
            )
        } finally {
            get.mockRestore()
            post.mockRestore()
        }
    })

    test('carries Devin nonce and AbortSignal through start, poll, callback, and cancel requests', async () => {
        const get = spyOn(apiClient, 'get').mockResolvedValue({ status: 'wait' })
        const post = spyOn(apiClient, 'post').mockResolvedValue({ status: 'ok' })
        const remove = spyOn(apiClient, 'delete').mockResolvedValue({ status: 'ok', cancelled: true })
        const controller = new AbortController()

        try {
            await oauthApi.startAuth('devin', { nonce: 'nonce-a', signal: controller.signal })
            expect(get).toHaveBeenLastCalledWith('/devin-auth-url', {
                params: { is_webui: true },
                headers: { 'X-CPA-OAuth-Token': 'nonce-a' },
                signal: controller.signal,
                mutationReadback: expect.any(Function),
            })

            await oauthApi.getAuthStatus('state-a', 'nonce-a', controller.signal)
            expect(get).toHaveBeenLastCalledWith('/get-auth-status', {
                params: { state: 'state-a' },
                headers: { 'X-CPA-OAuth-Token': 'nonce-a' },
                signal: controller.signal,
            })

            await oauthApi.submitCallback(
                'devin',
                'http://127.0.0.1:1455/callback?code=fixture&state=state-a',
                'nonce-a',
                controller.signal
            )
            expect(post).toHaveBeenLastCalledWith(
                '/oauth-callback',
                {
                    provider: 'devin',
                    redirect_url: 'http://127.0.0.1:1455/callback?code=fixture&state=state-a',
                },
                {
                    headers: { 'X-CPA-OAuth-Token': 'nonce-a' },
                    signal: controller.signal,
                    mutationReadback: expect.any(Function),
                }
            )

            await oauthApi.cancelSession('state-a', 'nonce-a', controller.signal)
            expect(remove).toHaveBeenLastCalledWith('/oauth-session', {
                params: { state: 'state-a' },
                headers: { 'X-CPA-OAuth-Token': 'nonce-a' },
                signal: controller.signal,
                mutationReadback: expect.any(Function),
            })
        } finally {
            get.mockRestore()
            post.mockRestore()
            remove.mockRestore()
        }
    })
})

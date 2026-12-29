import { type ActiveQuotaFilter, filterAuthFiles } from '@/components/credentials/authFileListLogic'
import { normalizeAuthFilesResponse } from '@/services/api/authFiles'
import {
    findOAuthCredential,
    type OAuthCredentialReceipt,
    type OAuthStatusResponse,
    publishedCredential,
} from '@/services/api/oauth'
import { expect, mock, test } from 'bun:test'
import ts from 'typescript'
import { jsxAttribute, sourceCallback, sourceExpression } from './sourceCallbacks'

const credential = { name: 'same.json', auth_id: 'same.json', auth_index: 'specific', generation: 17 }
const success: OAuthStatusResponse = {
    status: 'ok',
    phase: 'success',
    authorized: true,
    saved: true,
    adopted: true,
    credential,
}
const file = { name: credential.name, id: credential.auth_id, auth_index: credential.auth_index, auth_generation: 17 }

test('ordinary OAuth waits for adoption and keeps legacy, failed and malformed outcomes distinct', () => {
    const onSuccess = mock()
    const setSessionDetails = mock()
    const setStatus = mock()
    const setError = mock()
    let consume!: (result: OAuthStatusResponse) => boolean
    const start = sourceCallback<(state: string, nonce: string, attempt: unknown) => void>(
        'components/credentials/OAuthLoginAction.tsx',
        'startPolling',
        {
            setStatus,
            setError,
            onSuccess,
            setSessionDetails,
            publishedCredential,
            t: (key: string) => key,
            scopedSession: { current: null },
            nonceRef: { current: 'fixture' },
            setPhase: mock(),
            setUserCode: mock(),
            setOauthState: mock(),
            POLL_INTERVAL: 3000,
        }
    )
    start('test-state', 'fixture', {
        poll: (_: unknown, receive: typeof consume) => {
            consume = receive
        },
        invalidate: mock(),
    })
    expect(consume({ status: 'wait', phase: 'authorized', authorized: true })).toBe(true)
    expect(consume({ ...success, status: 'wait', phase: 'publishing_auth', adopted: false })).toBe(true)
    expect(consume({ ...success, adopted: false })).toBe(false)
    expect(setStatus).toHaveBeenLastCalledWith('saved')
    expect(consume({ ...success, status: 'error', phase: 'error', adopted: false })).toBe(false)
    expect(setError).toHaveBeenLastCalledWith('login_tools.sync_failed')
    expect(consume({ status: 'error', phase: 'error', authorized: true })).toBe(false)
    expect(setError).toHaveBeenLastCalledWith('login_tools.unsaved')
    for (const malformed of [{ ...credential, generation: 0 }, { ...credential, auth_index: '' }, undefined]) {
        expect(consume({ ...success, credential: malformed })).toBe(false)
        expect(setError).toHaveBeenLastCalledWith('login_tools.unconfirmed')
    }
    expect(onSuccess).not.toHaveBeenCalled()
    expect(setSessionDetails).not.toHaveBeenCalled()
    expect(consume(success)).toBe(false)
    expect(setSessionDetails).toHaveBeenCalledWith({ credential })
    expect(consume({ status: 'ok', phase: 'success' })).toBe(false)
    expect(onSuccess).toHaveBeenCalledTimes(2)
    expect(setSessionDetails).toHaveBeenCalledTimes(1)
})

test('the login receipt resolves only one file with the exact published identity and generation', () => {
    const { files } = normalizeAuthFilesResponse({ files: [{ ...file, auth_index: 'other' }, file] })
    const found = findOAuthCredential(files, credential)
    expect(found?.authIndex).toBe('specific')
    expect(findOAuthCredential([...files, ...files], credential)).toBeUndefined()
    for (const change of [{ runtimeOnly: 'true' }, { name: 'other.json' }, { id: 'other' }, { auth_generation: 18 }]) {
        expect(
            findOAuthCredential(
                files.map(row => ({ ...row, ...change })),
                credential
            )
        ).toBeUndefined()
    }
})

test('locating a login opens the right page and focuses its card after pagination restores the viewport', async () => {
    const source = 'components/credentials/VendorSection.tsx'
    const { files } = normalizeAuthFilesResponse({ files: [file] })
    const [target] = files
    const loginFocus = { current: null }
    const setAuthFilePage = mock()
    const setActiveFlow = mock()
    let connection = 4
    const authScope = { loginFocus, authGeneration: 4, apiClient: { getAuthGeneration: () => connection } }
    const data = { authFiles: [...Array.from({ length: 49 }, (_, i) => ({ ...target, name: `other-${i}` })), target] }
    const visible = (quota?: ActiveQuotaFilter) =>
        sourceCallback<() => typeof files>(source, 'filteredAuthFiles', {
            data,
            filterAuthFiles,
            quota,
            quotaStatusMap: {},
            rawQuery: '',
            statusFilter: 'all',
            typeFilter: 'auth-file',
            vendor: { id: 'claude', label: 'Claude' },
            t: (key: string) => key,
        })()
    const sortedAuthFiles = visible({ value: 'relogin', metadata: {}, now: 0 })
    expect(sortedAuthFiles).toHaveLength(0)
    const locate = sourceExpression<(receipt: OAuthCredentialReceipt) => string>(
        source,
        (node, tree) => ts.isArrowFunction(node) && jsxAttribute(node)?.name.getText(tree) === 'onLocate',
        {
            ...authScope,
            data,
            findOAuthCredential,
            sortedAuthFiles,
            authFilePageSize: 24,
            setAuthFilePage,
            setActiveFlow,
            setExpanded: mock(),
        }
    )
    expect(locate(credential)).toBe('hidden')
    sortedAuthFiles.push(...visible())
    expect(locate({ ...credential, generation: 16 })).toBe('changed')
    expect(setActiveFlow).not.toHaveBeenCalled()
    expect(locate(credential)).toBe('located')
    expect(setAuthFilePage).toHaveBeenCalledWith(3)
    expect(setActiveFlow).toHaveBeenCalledWith(null)
    const mount = sourceExpression<(node: unknown) => void>(
        source,
        (node, tree) =>
            ts.isArrowFunction(node) &&
            jsxAttribute(node)?.name.getText(tree) === 'ref' &&
            node.getText(tree).includes('loginFocus'),
        { ...authScope, file: target }
    )
    const node = { focus: mock(), scrollIntoView: mock(), isConnected: true }
    mount(node)
    expect(node.focus).not.toHaveBeenCalled()
    await Promise.resolve()
    expect(node.focus).toHaveBeenCalledTimes(1)
    expect(node.scrollIntoView).toHaveBeenCalledWith({ block: 'center' })
    expect(loginFocus.current).toBeNull()
    connection++
    expect(locate(credential)).toBe('changed')
})

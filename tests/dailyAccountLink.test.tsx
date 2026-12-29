import { matchesQuotaFilter } from '@/components/credentials/authFileListLogic'
import { useAuthFilesSummaryStore } from '@/stores/useAuthFilesSummaryStore'
import { expect, mock, test } from 'bun:test'
import React from 'react'
import ts from 'typescript'
import { sourceExpression, sourceInitializer } from './sourceCallbacks'

const credentials = 'pages/CredentialsPage.tsx'

test('the header and the credentials filter agree on enabled accounts that require sign-in', () => {
    const files = [
        { name: 'first', requiresSignIn: true },
        { name: 'second', nextAction: 'sign_in' },
        { name: 'administratively-disabled', requiresSignIn: true, disabled: true },
        { name: 'runtime-disabled', nextAction: 'sign_in', status: ' DISABLED ' },
        { name: 'temporary-limit', status: 'error', statusMessage: 'limited' },
    ]
    const summary = useAuthFilesSummaryStore.getState()
    try {
        summary.setCount(files)
        const { signInCount } = useAuthFilesSummaryStore.getState()
        expect(signInCount).toBe(2)
        expect(files.filter(file => matchesQuotaFilter(file, 'relogin', {}, 0))).toHaveLength(signInCount!)
        const link = sourceExpression<React.ReactElement<{ to: string }>>(
            'components/layout/MainLayout.tsx',
            (node, tree) =>
                ts.isJsxElement(node) && node.openingElement.attributes.getText(tree).includes('sign-in-notice'),
            { React, Link: 'a', IconLogIn: 'svg', signInCount, t: (key: string) => key }
        )
        const location = new URL(link.props.to, 'https://panel.invalid')
        expect(location.pathname).toBe('/credentials')
        expect(sourceInitializer(credentials, 'signInLink', { location })).toBe(true)
        summary.setCount(files.slice(2))
        expect(useAuthFilesSummaryStore.getState().signInCount).toBe(0)
    } finally {
        summary.clear()
    }
    expect(useAuthFilesSummaryStore.getState().signInCount).toBeNull()
})

test('the sign-in link clears conflicting filters and opens the first page with only matching cards', () => {
    const controls = {
        setSearchQuery: mock(),
        setSelectedVendors: mock(),
        setStatusFilter: mock(),
        setTypeFilter: mock(),
        setQuotaFilter: mock(),
        setQuotaSort: mock(),
        setQuotaPage: mock(),
    }
    sourceInitializer<() => void>(credentials, 'focusSignIn', controls)()
    expect(controls.setSearchQuery).toHaveBeenCalledWith('')
    expect(controls.setSelectedVendors).toHaveBeenCalledWith([])
    expect(controls.setStatusFilter).toHaveBeenCalledWith('all')
    expect(controls.setTypeFilter).toHaveBeenCalledWith('auth-file')
    expect(controls.setQuotaFilter).toHaveBeenCalledWith('relogin')
    expect(controls.setQuotaSort).toHaveBeenCalledWith('soonest')
    expect(controls.setQuotaPage).toHaveBeenCalledWith(1)
})

test('the client guide opens the shared read-only preview with the same model and protocol', () => {
    const entry = sourceExpression<React.ReactElement<{ model: string; initialProtocol: string }>>(
        'pages/DashboardPageClientGuide.tsx',
        (node, tree) => ts.isJsxSelfClosingElement(node) && node.tagName.getText(tree) === 'RoutingPreview',
        { React, RoutingPreview: 'button', model: ' model-b ', protocol: 'openai-response' }
    )
    expect(entry.props.model).toBe('model-b')
    const initial = (initialProtocol?: string) =>
        sourceInitializer('components/config/RoutingPreview.tsx', 'protocol', {
            useState: (value: string) => value,
            initialProtocol,
        })
    expect(initial(entry.props.initialProtocol)).toBe('openai-response')
    expect(initial()).toBe('openai')
})

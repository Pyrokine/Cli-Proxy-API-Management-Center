import { layerContextValues } from '@/components/common/PageTransitionLayer'
import { expect, test } from 'bun:test'
import React, { type ReactElement } from 'react'
import type { Location } from 'react-router'
import ts from 'typescript'
import { sourceCallback, sourceExpression, sourceInitializer } from './sourceCallbacks'

const component = 'components/common/PageTransition.tsx'
const inspection: Location = {
    pathname: '/credentials',
    search: '?tab=inspection',
    hash: '',
    state: null,
    key: 'inspection',
}
const config: Location = { pathname: '/config', search: '', hash: '', state: null, key: 'config' }

function renderedLocation(current: Location, status: 'current' | 'exiting', target: Location): Location {
    const locationMatchesCurrentLayer = sourceInitializer<boolean>(component, 'locationMatchesCurrentLayer', {
        currentLayerPathname: current.pathname,
        currentLayerHash: current.hash,
        location: target,
    })
    return sourceInitializer<Location>(component, 'renderLocation', {
        layer: { status, location: current },
        location: target,
        locationMatchesCurrentLayer,
    })
}

test('an incoming pathname does not mount in the current page layer during the preceding transition', () => {
    expect(renderedLocation(inspection, 'current', config)).toBe(inspection)
    expect(renderedLocation(inspection, 'exiting', config)).toBe(inspection)
    expect(renderedLocation(config, 'current', config)).toBe(config)
})

test('the current path receives search changes while a new fragment uses its own page layer', () => {
    const search = { ...inspection, search: '?tab=providers', key: 'providers' }
    expect(renderedLocation(inspection, 'current', search)).toBe(search)
    expect(renderedLocation(inspection, 'exiting', search)).toBe(inspection)

    const fragment = { ...inspection, hash: '#quota-refresh-settings', key: 'quota-settings' }
    expect(renderedLocation(inspection, 'current', fragment)).toBe(inspection)
    expect(renderedLocation(fragment, 'current', fragment)).toBe(fragment)
})

test('page transitions use document scroll on mobile and content scroll on desktop', () => {
    const content = { scrollTop: 120 }
    const document = { scrollingElement: { scrollTop: 432 } }
    let mobile = true
    type GetScrollContainer = () => { scrollTop: number } | null
    const layout = 'components/layout/MainLayout.tsx'
    const getPageScrollContainer = sourceCallback<GetScrollContainer>(layout, 'getPageScrollContainer', {
        window: { matchMedia: () => ({ matches: mobile }) },
        document,
        contentRef: { current: content },
    })
    const getScrollContainer = sourceExpression<GetScrollContainer>(
        layout,
        node =>
            ts.isIdentifier(node) &&
            ts.isJsxExpression(node.parent) &&
            ts.isJsxAttribute(node.parent.parent) &&
            node.parent.parent.name.getText() === 'getScrollContainer',
        { getPageScrollContainer }
    )
    const resolveScrollContainer = sourceCallback<GetScrollContainer>(component, 'resolveScrollContainer', {
        document,
        getScrollContainer,
    })

    expect(resolveScrollContainer()).toBe(document.scrollingElement)
    mobile = false
    expect(resolveScrollContainer()).toBe(content)
})

test('only the exiting layer is hidden and inert', () => {
    type Layer = { status: 'current' | 'exiting'; key: string; location: Location }
    const render = (location: Location) => location.pathname
    const currentLayerRef = { current: null }
    const exitingLayerRef = { current: null }
    const renderLayer = sourceExpression<(layer: Layer) => ReactElement<Record<string, unknown>>>(
        component,
        (node, tree) => ts.isArrowFunction(node) && node.parent.getText(tree).startsWith('layers.map('),
        {
            React,
            layerContextValues,
            PageTransitionLayerContext: React.createContext({} as Pick<Layer, 'status'>),
            location: config,
            locationMatchesCurrentLayer: true,
            currentLayerRef,
            exitingLayerRef,
            render,
        }
    )

    const entering = renderLayer({ status: 'current', key: config.key, location: config })
    const leaving = renderLayer({ status: 'exiting', key: inspection.key, location: inspection })
    expect(entering.props).toMatchObject({
        'aria-hidden': false,
        inert: false,
        className: 'page-transition__layer',
        ref: currentLayerRef,
        children: { props: { value: { status: 'current' }, children: config.pathname } },
    })
    expect(leaving.props).toMatchObject({
        'aria-hidden': true,
        inert: true,
        className: 'page-transition__layer page-transition__layer--exit',
        ref: exitingLayerRef,
        children: { props: { value: { status: 'exiting' }, children: inspection.pathname } },
    })
})

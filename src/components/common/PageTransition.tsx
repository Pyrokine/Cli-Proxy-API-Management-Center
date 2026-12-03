import type { AnimationPlaybackControlsWithThen } from 'motion-dom'
import { animate } from 'motion/mini'
import { type ReactNode, type RefObject, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { type Location, useLocation } from 'react-router'
import { type LayerStatus, PageTransitionLayerContext } from './PageTransitionLayer'
import './PageTransition.scss'

interface PageTransitionProps {
    location?: Location
    render: (location: Location) => ReactNode
    getRouteOrder?: (pathname: string) => number | null
    getTransitionVariant?: (fromPathname: string, toPathname: string) => TransitionVariant
    scrollContainerRef?: RefObject<HTMLElement | null>
}

const VERTICAL_TRANSITION_DURATION = 0.35
const VERTICAL_TRAVEL_DISTANCE = 60
const IOS_TRANSITION_DURATION = 0.42
const IOS_ENTER_FROM_X_PERCENT = 100
const IOS_EXIT_TO_X_PERCENT_FORWARD = -30
const IOS_EXIT_TO_X_PERCENT_BACKWARD = 100
const IOS_ENTER_FROM_X_PERCENT_BACKWARD = -30
const IOS_EXIT_DIM_OPACITY = 0.72
const IOS_SHADOW_VALUE = '-14px 0 24px rgba(0, 0, 0, 0.16)'

const easePower2Out = (progress: number) => 1 - (1 - progress) ** 3
const easeCircOut = (progress: number) => Math.sqrt(1 - (progress - 1) ** 2)

const buildVerticalTransform = (y: number) => `translate3d(0px, ${y}px, 0px)`
const buildIosTransform = (xPercent: number, y: number) => `translate3d(${xPercent}%, ${y}px, 0px)`

const clearLayerStyles = (element: HTMLElement | null) => {
    if (!element) {
        return
    }
    element.style.removeProperty('transform')
    element.style.removeProperty('opacity')
    element.style.removeProperty('box-shadow')
}

type Layer = {
    key: string
    location: Location
    status: Exclude<LayerStatus, 'stacked'>
}

type TransitionDirection = 'forward' | 'backward'

type TransitionVariant = 'vertical' | 'ios'

function animateTransitionLayers({
    currentLayerEl,
    exitingLayerEl,
    transitionVariant,
    isForward,
    exitBaseY,
}: {
    currentLayerEl: HTMLElement
    exitingLayerEl: HTMLElement | null
    transitionVariant: TransitionVariant
    isForward: boolean
    exitBaseY: number
}): AnimationPlaybackControlsWithThen[] {
    const activeAnimations: AnimationPlaybackControlsWithThen[] = []
    if (transitionVariant === 'ios') {
        const exitToXPercent = isForward ? IOS_EXIT_TO_X_PERCENT_FORWARD : IOS_EXIT_TO_X_PERCENT_BACKWARD
        const enterFromXPercent = isForward ? IOS_ENTER_FROM_X_PERCENT : IOS_ENTER_FROM_X_PERCENT_BACKWARD

        if (exitingLayerEl) {
            exitingLayerEl.style.transform = buildIosTransform(0, exitBaseY)
            exitingLayerEl.style.opacity = '1'
        }

        currentLayerEl.style.transform = buildIosTransform(enterFromXPercent, 0)
        currentLayerEl.style.opacity = '1'

        const topLayerEl = isForward ? currentLayerEl : exitingLayerEl
        if (topLayerEl) {
            topLayerEl.style.boxShadow = IOS_SHADOW_VALUE
        }

        if (exitingLayerEl) {
            activeAnimations.push(
                animate(
                    exitingLayerEl,
                    {
                        transform: [buildIosTransform(0, exitBaseY), buildIosTransform(exitToXPercent, exitBaseY)],
                        opacity: [1, isForward ? IOS_EXIT_DIM_OPACITY : 1],
                    },
                    {
                        duration: IOS_TRANSITION_DURATION,
                        ease: easePower2Out,
                    }
                )
            )
        }

        activeAnimations.push(
            animate(
                currentLayerEl,
                {
                    transform: [buildIosTransform(enterFromXPercent, 0), buildIosTransform(0, 0)],
                    opacity: [1, 1],
                },
                {
                    duration: IOS_TRANSITION_DURATION,
                    ease: easePower2Out,
                }
            )
        )
    } else {
        const enterFromY = isForward ? VERTICAL_TRAVEL_DISTANCE : -VERTICAL_TRAVEL_DISTANCE
        const exitToY = -enterFromY
        // Exit animation: fade out with slight movement (runs simultaneously)
        if (exitingLayerEl) {
            exitingLayerEl.style.transform = buildVerticalTransform(exitBaseY)
            activeAnimations.push(
                animate(
                    exitingLayerEl,
                    {
                        transform: [buildVerticalTransform(exitBaseY), buildVerticalTransform(exitBaseY + exitToY)],
                        opacity: [1, 0],
                    },
                    {
                        duration: VERTICAL_TRANSITION_DURATION,
                        ease: easeCircOut,
                    }
                )
            )
        }

        // Enter animation: fade in with slight movement (runs simultaneously)
        currentLayerEl.style.transform = buildVerticalTransform(enterFromY)
        currentLayerEl.style.opacity = '0'
        activeAnimations.push(
            animate(
                currentLayerEl,
                {
                    transform: [buildVerticalTransform(enterFromY), buildVerticalTransform(0)],
                    opacity: [0, 1],
                },
                {
                    duration: VERTICAL_TRANSITION_DURATION,
                    ease: easeCircOut,
                }
            )
        )
    }
    return activeAnimations
}

const getLayerKey = (location: Location) => `${location.key}:${location.pathname}${location.search}${location.hash}`

export function PageTransition({
    location: controlledLocation,
    render,
    getRouteOrder,
    getTransitionVariant,
    scrollContainerRef,
}: PageTransitionProps) {
    const routerLocation = useLocation()
    const location = controlledLocation ?? routerLocation
    const currentLayerRef = useRef<HTMLDivElement>(null)
    const exitingLayerRef = useRef<HTMLDivElement>(null)
    const transitionDirectionRef = useRef<TransitionDirection>('forward')
    const transitionVariantRef = useRef<TransitionVariant>('vertical')
    const exitScrollOffsetRef = useRef(0)
    const enterScrollOffsetRef = useRef(0)
    const scrollPositionsRef = useRef(new Map<string, number>())
    const nextLayersRef = useRef<Layer[] | null>(null)

    const [isAnimating, setIsAnimating] = useState(false)
    const [layers, setLayers] = useState<Layer[]>(() => [
        {
            key: getLayerKey(location),
            location,
            status: 'current',
        },
    ])
    const currentLayer = layers.find(layer => layer.status === 'current') ?? layers[layers.length - 1]
    const currentLayerKey = currentLayer?.key ?? getLayerKey(location)
    const currentLayerPathname = currentLayer?.location.pathname
    const currentLayerHash = currentLayer?.location.hash ?? ''
    const locationMatchesCurrentLayer = currentLayerPathname === location.pathname && currentLayerHash === location.hash

    const resolveScrollContainer = useCallback(() => {
        if (scrollContainerRef?.current) {
            return scrollContainerRef.current
        }
        if (typeof document === 'undefined') {
            return null
        }
        return document.scrollingElement as HTMLElement | null
    }, [scrollContainerRef])

    useLayoutEffect(() => {
        const scrollContainer = resolveScrollContainer()
        scrollContainer?.scrollTo({ top: 0, left: 0, behavior: 'auto' })
    }, [resolveScrollContainer])

    useLayoutEffect(() => {
        if (isAnimating || locationMatchesCurrentLayer) {
            return
        }
        const scrollContainer = resolveScrollContainer()
        const exitScrollOffset = scrollContainer?.scrollTop ?? 0
        exitScrollOffsetRef.current = exitScrollOffset
        scrollPositionsRef.current.set(currentLayerKey, exitScrollOffset)

        enterScrollOffsetRef.current = scrollPositionsRef.current.get(getLayerKey(location)) ?? 0
        const resolveOrderIndex = (pathname?: string) => {
            if (!getRouteOrder || !pathname) {
                return null
            }
            const index = getRouteOrder(pathname)
            return typeof index === 'number' && index >= 0 ? index : null
        }
        const fromIndex = resolveOrderIndex(currentLayerPathname)
        const toIndex = resolveOrderIndex(location.pathname)
        const nextVariant: TransitionVariant = getTransitionVariant
            ? getTransitionVariant(currentLayerPathname ?? '', location.pathname)
            : 'vertical'

        let nextDirection: TransitionDirection =
            fromIndex !== null && toIndex !== null && toIndex < fromIndex ? 'backward' : 'forward'

        // When using iOS-style stacking, history POP within the same "section" can have equal route order.
        // In that case, prefer treating navigation to an existing layer as a backward (pop) transition.
        if (nextVariant === 'ios' && layers.some(layer => layer.key === getLayerKey(location))) {
            nextDirection = 'backward'
        }

        transitionDirectionRef.current = nextDirection
        transitionVariantRef.current = nextVariant

        const fromSection = currentLayerPathname?.split('/').find(Boolean)
        const toSegments = location.pathname.split('/').filter(Boolean)
        const isIosBack = nextVariant === 'ios' && nextDirection === 'backward'
        const shouldSkipExitLayer = isIosBack && toSegments.length === 1 && fromSection === toSegments[0]

        setLayers(prev => {
            const variant = transitionVariantRef.current
            const direction = transitionDirectionRef.current
            const previousCurrentIndex = prev.findIndex(layer => layer.status === 'current')
            const resolvedCurrentIndex = previousCurrentIndex >= 0 ? previousCurrentIndex : prev.length - 1
            const previousCurrent = prev[resolvedCurrentIndex]
            const nextCurrent: Layer = { key: getLayerKey(location), location, status: 'current' }

            if (!previousCurrent || shouldSkipExitLayer) {
                nextLayersRef.current = [nextCurrent]
                return [nextCurrent]
            }

            const exitingLayer: Layer = { ...previousCurrent, status: 'exiting' }
            nextLayersRef.current = [nextCurrent]
            const isIosBackward = variant === 'ios' && direction === 'backward'
            return isIosBackward ? [nextCurrent, exitingLayer] : [exitingLayer, nextCurrent]
        })
        setIsAnimating(true)
    }, [
        isAnimating,
        location,
        currentLayerKey,
        currentLayerPathname,
        locationMatchesCurrentLayer,
        getRouteOrder,
        getTransitionVariant,
        resolveScrollContainer,
        layers,
    ])

    // Run Motion animation when animating starts
    useLayoutEffect(() => {
        if (!isAnimating) {
            return undefined
        }

        if (!currentLayerRef.current) {
            // Element not available — complete immediately to prevent isAnimating from staying stuck
            const nextLayers = nextLayersRef.current
            nextLayersRef.current = null
            setLayers(prev => nextLayers ?? prev.filter(l => l.status !== 'exiting'))
            setIsAnimating(false)
            return undefined
        }

        const currentLayerEl = currentLayerRef.current
        const exitingLayerEl = exitingLayerRef.current
        const transitionVariant = transitionVariantRef.current

        clearLayerStyles(currentLayerEl)
        clearLayerStyles(exitingLayerEl)

        const scrollContainer = resolveScrollContainer()
        const exitScrollOffset = exitScrollOffsetRef.current
        const enterScrollOffset = enterScrollOffsetRef.current
        if (scrollContainer && exitScrollOffset !== enterScrollOffset) {
            scrollContainer.scrollTo({ top: enterScrollOffset, left: 0, behavior: 'auto' })
        }

        const transitionDirection = transitionDirectionRef.current
        const isForward = transitionDirection === 'forward'
        const exitBaseY = enterScrollOffset - exitScrollOffset
        let cancelled = false
        let completed = false
        const completeTransition = () => {
            if (completed) {
                return
            }
            completed = true

            const nextLayers = nextLayersRef.current
            nextLayersRef.current = null
            setLayers(prev => nextLayers ?? prev.filter(layer => layer.status !== 'exiting'))
            setIsAnimating(false)

            clearLayerStyles(currentLayerEl)
            clearLayerStyles(exitingLayerEl)
        }

        if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
            completeTransition()
            return undefined
        }

        const activeAnimations = animateTransitionLayers({
            currentLayerEl,
            exitingLayerEl,
            transitionVariant,
            isForward,
            exitBaseY,
        })

        // 浏览器在后台 tab 中会节流 WAAPI 动画，导致 .finished 永远不 resolve
        // 增加超时保底，确保转场在预期时间内一定完成
        const duration = transitionVariant === 'ios' ? IOS_TRANSITION_DURATION : VERTICAL_TRANSITION_DURATION
        const safetyTimeout = window.setTimeout(
            () => {
                if (cancelled) {
                    return
                }
                activeAnimations.forEach(animation => animation.stop())
                completeTransition()
            },
            (duration + 0.15) * 1000
        )

        const handleVisibilityChange = () => {
            if (document.visibilityState === 'visible' && !cancelled) {
                clearTimeout(safetyTimeout)
                activeAnimations.forEach(a => a.stop())
                completeTransition()
            }
        }
        document.addEventListener('visibilitychange', handleVisibilityChange)

        Promise.allSettled(activeAnimations.map(animation => animation.finished))
            .then(() => {
                clearTimeout(safetyTimeout)
                if (!cancelled) {
                    completeTransition()
                }
            })
            .catch(error => console.error('Failed to complete page transition', error))

        return () => {
            cancelled = true
            clearTimeout(safetyTimeout)
            document.removeEventListener('visibilitychange', handleVisibilityChange)
            activeAnimations.forEach(animation => animation.stop())
        }
    }, [isAnimating, resolveScrollContainer])

    return (
        <div className={`page-transition${isAnimating ? ' page-transition--animating' : ''}`}>
            {layers.map(layer => {
                const isExiting = layer.status === 'exiting'
                const renderLocation =
                    layer.status === 'current' && locationMatchesCurrentLayer ? location : layer.location
                return (
                    <div
                        key={layer.key}
                        className={`page-transition__layer${isExiting ? ' page-transition__layer--exit' : ''}`}
                        aria-hidden={isExiting}
                        inert={isExiting}
                        ref={isExiting ? exitingLayerRef : currentLayerRef}
                    >
                        <PageTransitionLayerContext.Provider value={{ status: layer.status }}>
                            {render(renderLocation)}
                        </PageTransitionLayerContext.Provider>
                    </div>
                )
            })}
        </div>
    )
}

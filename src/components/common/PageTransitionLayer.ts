import { createContext, useContext } from 'react'

export type LayerStatus = 'current' | 'exiting' | 'stacked'

type PageTransitionLayerContextValue = {
    status: LayerStatus
}

export const layerContextValues = {
    current: { status: 'current' },
    exiting: { status: 'exiting' },
} as const

export const PageTransitionLayerContext = createContext<PageTransitionLayerContextValue | null>(null)

export function usePageTransitionLayer() {
    return useContext(PageTransitionLayerContext)
}

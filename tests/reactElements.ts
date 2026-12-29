import { isValidElement, type ReactElement, type ReactNode } from 'react'

export type Element = ReactElement<Record<string, unknown> & { children?: ReactNode }>

export function elements(node: ReactNode): Element[] {
    if (Array.isArray(node)) {
        return node.flatMap(elements)
    }
    if (!isValidElement<Element['props']>(node)) {
        return []
    }
    return [node, ...elements(node.props.children)]
}

import { ConfirmationModal } from '@/components/common/ConfirmationModal'
import type { Button } from '@/components/ui/Button'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

export function renderConfirmation() {
    const rendered = { modal: null as ReturnType<typeof ConfirmationModal> }
    function Probe() {
        rendered.modal = ConfirmationModal()
        return null
    }
    renderToStaticMarkup(React.createElement(Probe))
    if (!rendered.modal) {
        throw new Error('confirmation was not rendered')
    }
    return rendered.modal
}

export function clickConfirm() {
    const modal = renderConfirmation()
    const actions = React.Children.toArray(modal.props.children)[1] as React.ReactElement<{ children: React.ReactNode }>
    const confirm = React.Children.toArray(actions.props.children)[1] as React.ReactElement<
        React.ComponentProps<typeof Button>
    >
    return (confirm.props.onClick as () => Promise<void>)()
}

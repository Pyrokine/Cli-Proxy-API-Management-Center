import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { useNotificationStore } from '@/stores'
import { useTranslation } from 'react-i18next'

export function ConfirmationModal() {
    const { t } = useTranslation()
    const confirmation = useNotificationStore(state => state.confirmation)
    const session = useNotificationStore(state => state.sessionRevision)
    const hideConfirmation = useNotificationStore(state => state.hideConfirmation)
    const setConfirmationLoading = useNotificationStore(state => state.setConfirmationLoading)

    const { isOpen, isLoading, options } = confirmation

    if (!isOpen || !options) {
        return null
    }

    const {
        title,
        message,
        onConfirm,
        onCancel,
        confirmText,
        cancelText,
        variant = 'primary',
        confirmDisabled = false,
    } = options

    const isCurrent = () => {
        const current = useNotificationStore.getState()
        return current.sessionRevision === session && current.confirmation.options?.onConfirm === onConfirm
    }
    const handleConfirm = async () => {
        if (confirmDisabled || !isCurrent()) {
            return
        }
        try {
            setConfirmationLoading(true)
            await onConfirm()
            if (isCurrent()) {
                hideConfirmation()
            }
        } catch (error) {
            console.error('Confirmation action failed:', error)
        } finally {
            if (isCurrent()) {
                setConfirmationLoading(false)
            }
        }
    }

    const handleCancel = () => {
        if (isLoading || !isCurrent()) {
            return
        }
        onCancel?.()
        if (isCurrent()) {
            hideConfirmation()
        }
    }

    return (
        <Modal open={isOpen} onClose={handleCancel} title={title} closeDisabled={isLoading}>
            {typeof message === 'string' ? (
                <p className="confirmation-message">{message}</p>
            ) : (
                <div className="confirmation-message">{message}</div>
            )}
            <div className="confirmation-actions">
                <Button variant="ghost" onClick={handleCancel} disabled={isLoading}>
                    {cancelText || t('common.cancel')}
                </Button>
                <Button variant={variant} onClick={handleConfirm} loading={isLoading} disabled={confirmDisabled}>
                    {confirmText || t('common.confirm')}
                </Button>
            </div>
        </Modal>
    )
}

import type { ButtonHTMLAttributes, PropsWithChildren } from 'react'

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'
type ButtonSize = 'md' | 'sm' | 'xs'

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
    variant?: ButtonVariant
    size?: ButtonSize
    fullWidth?: boolean
    loading?: boolean
}

export function Button({
    children,
    variant = 'primary',
    size = 'md',
    fullWidth = false,
    loading = false,
    className = '',
    disabled,
    ...rest
}: PropsWithChildren<ButtonProps>) {
    const hasChildren = children !== null && children !== undefined && children !== false
    const sizeClass = size === 'sm' || size === 'xs' ? `btn-${size}` : ''
    const classes = ['btn', `btn-${variant}`, sizeClass, fullWidth ? 'btn-full' : '', className]
        .filter(Boolean)
        .join(' ')

    return (
        <button className={classes} disabled={disabled || loading} {...rest}>
            {loading && <span className="loading-spinner" aria-hidden="true" />}
            {hasChildren && <span className="btn-content">{children}</span>}
        </button>
    )
}

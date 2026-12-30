import { forwardRef, type HTMLAttributes, type PropsWithChildren, type ReactNode, useId } from 'react'
import styles from './ConfigSection.module.scss'

interface ConfigSectionProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
    title: ReactNode
    description?: ReactNode
}

export const ConfigSection = forwardRef<HTMLElement, PropsWithChildren<ConfigSectionProps>>(function ConfigSection(
    { title, description, className, children, ...rest },
    ref
) {
    const headingId = useId()
    const sectionClassName = [styles.section, className].filter(Boolean).join(' ')

    return (
        <section ref={ref} className={sectionClassName} aria-labelledby={headingId} {...rest}>
            <header className={styles.header}>
                <h2 id={headingId} className={styles.title}>
                    {title}
                </h2>
                {description ? <p className={styles.description}>{description}</p> : null}
            </header>
            {children}
        </section>
    )
})

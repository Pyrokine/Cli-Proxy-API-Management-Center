import styles from '@/pages/UsagePage.module.scss'

interface SuccessRateCellProps {
    value: number
}

export function SuccessRateCell({ value }: SuccessRateCellProps) {
    const lowerRateStyle = value >= 80 ? styles.statNeutral : styles.statFailure
    const className = value >= 95 ? styles.statSuccess : lowerRateStyle

    return <span className={className}>{value.toFixed(1)}%</span>
}

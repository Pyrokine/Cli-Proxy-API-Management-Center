import type { UsageSummary } from '@/services/api/usage'
import { UnifiedTrendChart } from './UnifiedTrendChart'

interface TokenBreakdownChartProps {
    summary: UsageSummary | null
    granularity?: 'hourly' | 'daily'
    liveSummary?: UsageSummary | null
    loading: boolean
    isMobile: boolean
}

export function TokenBreakdownChart(props: TokenBreakdownChartProps) {
    return <UnifiedTrendChart {...props} chartDimension="total" metric="token_breakdown" />
}

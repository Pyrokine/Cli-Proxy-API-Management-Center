import styles from '@/pages/UsagePage.module.scss'
import { apiClient } from '@/services/api/client'
import { REQUEST_SPEEDS, type RequestSpeed } from '@/services/api/usage'
import { useAuthStore } from '@/stores'
import { useLocation, useNavigate } from 'react-router'

export type UsageTab = 'overview' | 'events' | 'settings'
type UsageRange = { from: string; to: string; preset: string }
export type FailureTarget =
    | { model: string }
    | { apiKey: string }
    | { credentials: string[] }
    | {
          startTime: number
          endTime: number
      }
export type OpenFailures = (target: FailureTarget, source: HTMLButtonElement) => void

export interface UsageSelection {
    dateRange: UsageRange
    models: string[]
    apiKeys: string[]
    credentials: string[]
    heatmapPageOffset: number
    status: string
    speeds: RequestSpeed[]
    requestedSpeeds: RequestSpeed[]
    tab: UsageTab
}

interface UsagePosition {
    top: number
    left: number
    tableTop: number
    section?: string
    index: number
    label: string | null
}

interface UsageReturn {
    generation: number
    key: string
    position: UsagePosition
    overview: UsageSelection
    failures?: UsageSelection
}

// Keep credential filters out of both the URL and persisted browser history.
let previousView: UsageReturn | undefined
useAuthStore.subscribe(state => {
    if (!state.isAuthenticated || previousView?.generation !== apiClient.getAuthGeneration()) {
        previousView = undefined
    }
})

function validInstant(value: string): boolean {
    return (
        /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
        Number.isFinite(Date.parse(value)) &&
        new Date(`${value.slice(0, 10)}T00:00:00Z`).toISOString().startsWith(value.slice(0, 10))
    )
}

export function parseUsageLink(search: string): Partial<UsageSelection> | null {
    const query = new URLSearchParams(search)
    const tab = query.get('tab')
    const from = query.get('from')
    const to = query.get('to')
    const models = query.getAll('model').map(value => value.trim())
    const status = query.get('status') ?? ''
    const speeds = query.getAll('speed')
    const requested = query.getAll('requested_speed')
    if (tab !== null && tab !== 'overview' && tab !== 'events' && tab !== 'settings') {
        return null
    }
    if (status && status !== 'failure' && status !== 'success') {
        return null
    }
    if (models.some(model => !model || model.includes(','))) {
        return null
    }
    const speedFilters = [...speeds, ...requested]
    if (speedFilters.some(value => !REQUEST_SPEEDS.some(speed => speed === value))) {
        return null
    }
    if (from !== null || to !== null) {
        if (!from || !to || !validInstant(from) || !validInstant(to) || Date.parse(from) > Date.parse(to)) {
            return null
        }
    }
    const events = models.length > 0 || Boolean(status) || speedFilters.length > 0
    return {
        tab: events ? 'events' : tab || undefined,
        dateRange: from && to ? { from, to, preset: '' } : undefined,
        models,
        status,
        speeds: REQUEST_SPEEDS.filter(speed => speeds.includes(speed)),
        requestedSpeeds: REQUEST_SPEEDS.filter(speed => requested.includes(speed)),
    }
}

export function failureSelection(
    selection: UsageSelection,
    range: { from: string; to: string },
    target: FailureTarget
): UsageSelection {
    let { from, to } = range
    if (Date.parse(from) > Date.parse(to)) {
        ;[from, to] = [to, from]
    }
    if ('startTime' in target) {
        if (target.startTime > Date.parse(from)) {
            from = new Date(target.startTime).toISOString()
        }
        if (target.endTime <= Date.parse(to)) {
            // Summary buckets exclude the next hour, but events include both bounds to the nanosecond.
            to = new Date(target.endTime - 1).toISOString().replace('Z', '999999Z')
        }
    }
    return {
        tab: 'events',
        status: 'failure',
        dateRange: { from, to, preset: '' },
        models: 'model' in target ? [target.model] : selection.models,
        apiKeys: 'apiKey' in target ? [target.apiKey] : selection.apiKeys,
        credentials: 'credentials' in target ? target.credentials : selection.credentials,
        heatmapPageOffset: 0,
        speeds: selection.speeds,
        requestedSpeeds: selection.requestedSpeeds,
    }
}

function pageScroller(element: HTMLElement) {
    return window.matchMedia('(max-width: 768px)').matches ? document.scrollingElement : element.closest('.content')
}

function sectionScroller(element: HTMLElement) {
    return element.closest<HTMLElement>(`.${styles.statsTableWrapper}, .${styles.healthGridScroller}`)
}

function capturePosition(source: HTMLElement): UsagePosition {
    const section = sectionScroller(source)
    return {
        top: pageScroller(source)?.scrollTop ?? 0,
        section: source.dataset.usageSection,
        index: section ? Array.from(section.querySelectorAll('[data-usage-section]')).indexOf(source) : 0,
        left: section?.scrollLeft ?? 0,
        tableTop: section?.scrollTop ?? 0,
        label: source.getAttribute('aria-label'),
    }
}

export function restoreUsagePosition(page: HTMLElement, position: UsagePosition) {
    const controls = Array.from(page.querySelectorAll<HTMLElement>('[data-usage-section]')).filter(
        control => control.dataset.usageSection === position.section
    )
    const original = controls[position.index]
    const origin =
        original?.getAttribute('aria-label') === position.label
            ? original
            : controls.find(control => control.getAttribute('aria-label') === position.label)
    const section = controls.length ? sectionScroller(controls[0]) : null
    if (section) {
        section.scrollLeft = position.left
        section.scrollTop = position.tableTop
    }
    pageScroller(page)?.scrollTo({ top: position.top, behavior: 'auto' })
    origin?.focus({ preventScroll: true })
    if (section && origin) {
        origin.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
}

export function useUsageNavigation() {
    const generation = useAuthStore(() => apiClient.getAuthGeneration())
    const location = useLocation()
    const navigate = useNavigate()
    const saved = previousView?.generation === generation ? previousView : undefined
    const returning = saved?.key === location.key ? saved : undefined
    const sourceKey = location.state?.usageFrom
    const failures = saved && sourceKey === saved.key ? saved.failures : undefined
    const initial = returning?.overview ?? (sourceKey ? (failures ?? null) : parseUsageLink(location.search))
    const remember = (source: HTMLElement, overview: UsageSelection, details?: UsageSelection) => {
        if (generation !== apiClient.getAuthGeneration()) {
            return
        }
        previousView = { generation, key: location.key, position: capturePosition(source), overview, failures: details }
        if (details) {
            void navigate('/usage', { state: { usageFrom: location.key } })
        }
    }
    return {
        key: `${generation}:${location.key}`,
        initial,
        position: returning?.position,
        remember,
        onBack: failures ? () => void navigate(-1) : undefined,
    }
}

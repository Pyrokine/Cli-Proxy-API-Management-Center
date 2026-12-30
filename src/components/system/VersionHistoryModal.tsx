import { Button } from '@/components/ui/Button'
import { IconDownload, IconExternalLink } from '@/components/ui/icons'
import { Modal } from '@/components/ui/Modal'
import { Pagination } from '@/components/ui/Pagination'
import { usePageViewport } from '@/hooks/usePagination'
import { apiClient } from '@/services/api/client'
import type { Release, ReleasesTarget } from '@/services/api/releases'
import { releasesApi } from '@/services/api/releases'
import type { UpdateCompatibility, UpdateStatus } from '@/services/api/update'
import { updateApi } from '@/services/api/update'
import { useAuthStore, useNotificationStore } from '@/stores'
import { formatDateTime } from '@/utils/format'
import { compareLooseSemver, parseLooseSemver } from '@/utils/looseSemver'
import { safeExternalUrl } from '@/utils/validation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styles from './VersionHistoryModal.module.scss'
import { VersionHistoryModalInFlight } from './VersionHistoryModalInFlight'

/* ---------- constants ---------- */

const OFFICIAL_REPOSITORIES: Record<ReleasesTarget, string> = {
    cpa: 'Pyrokine/CLIProxyAPI',
    panel: 'Pyrokine/Cli-Proxy-API-Management-Center',
}

const BREAKING_PATTERN = /\b(?:breaking|migration|migrate|incompatible)\b|不兼容|不相容|破坏性变更|破壞性變更|⚠/i

const NON_BREAKING_PATTERN = new RegExp(
    String.raw`\b(?:non[- ]breaking|(?:no|without)\s+(?:a\s+)?(?:(?:schema|database|data)\s+)?` +
        String.raw`(?:migrations?(?!\s+(?:path|support))|breaking\s+changes?|incompatibility|incompatibilities)|` +
        String.raw`(?:does\s+not|doesn't)\s+(?:add|require|introduce)\s+(?:a\s+)?` +
        String.raw`(?:(?:schema|database|data)\s+)?migration|` +
        String.raw`(?:(?:schema|database|data)\s+)?migration\s+(?:is\s+)?not\s+(?:required|needed)|` +
        String.raw`not\s+incompatible)\b|` +
        '(?:无|無|没有|沒有)(?:不兼容|不相容|破坏性|破壞性)(?:变更|變更)',
    'gi'
)

const COMPATIBILITY_PATTERN = new RegExp(
    String.raw`\b(?:required|requires|compatible|compatibility|` +
        String.raw`incompatible|incompatibility|breaking|migration|migrate)\b|` +
        '要求|兼容|相容|不兼容|迁移|遷移|⚠',
    'i'
)

const UPDATE_POLL_INTERVAL = 2000

const UPDATE_POLL_RECONNECT_TIMEOUT = 120000

const PAGE_SIZE = 10

/* ---------- types ---------- */

interface VersionHistoryModalProps {
    open: boolean
    onClose: () => void
    currentVersion: string
    target: ReleasesTarget
    repository?: string
}

/* ---------- helpers ---------- */

/** Check if a release body mentions breaking changes. */
function extractBreakingHints(body: string): string[] {
    if (!body) {
        return []
    }
    const hints: string[] = []
    let breakingLevel: number | null = null
    for (const raw of body.split('\n')) {
        const line = raw.trim()
        if (line.length === 0) {
            continue
        }
        const statement = line.replace(NON_BREAKING_PATTERN, '')
        const breaking = BREAKING_PATTERN.test(statement)
        const heading = line.match(/^(?<markers>#{1,6})\s+(?<heading>.+)/)
        if (heading) {
            if (breakingLevel !== null && heading[1].length <= breakingLevel) {
                breakingLevel = null
            }
            // noinspection PointlessBooleanExpressionJS
            if (breaking && breakingLevel === null) {
                breakingLevel = heading[1].length
            }
            if (breaking && /[:：]\s*\S/.test(heading[2])) {
                hints.push(line)
            }
        } else if (breaking || (breakingLevel !== null && statement === line)) {
            hints.push(line)
        }
    }
    return hints
}

type HistoryRelease = Release & { officialPanel: boolean }
type ReleaseLine = string | { heading: string }
type ReleaseSections = Record<'features' | 'fixes' | 'other', ReleaseLine[]>

const FEATURE_SECTION_PATTERN = new RegExp(
    String.raw`^(?:#+\s*)?(?:features?|enhancements?|` +
        String.raw`新增|特性|功能|added|new|what's changed|whats changed|` +
        String.raw`更新内容|更新內容|变更|變更)(?=$|[\s:：])`,
    'i'
)
const FIX_SECTION_PATTERN = /^(?:#+\s*)?(?:fix(?:es)?|bug\s*fix(?:es)?|修复|修復|bugs?)(?=$|[\s:：])/i

function classifyReleaseBody(body: string): ReleaseSections {
    const sections: ReleaseSections = { features: [], fixes: [], other: [] }
    let column = sections.other
    let language = ''
    let heading = ''
    for (const raw of body.split('\n')) {
        const line = raw.trimEnd()
        const title = line.match(/^(?<level>#{1,6})\s+(?<name>.+)/)?.groups
        if (title) {
            const { level, name } = title
            if (level.length <= 3) {
                language = /^(?:English|简体中文|繁體中文|中文|Русский)$/i.test(name) ? name : ''
            }
            if (FEATURE_SECTION_PATTERN.test(name)) {
                column = sections.features
            } else if (FIX_SECTION_PATTERN.test(name)) {
                column = sections.fixes
            } else {
                column = sections.other
            }
            heading = column === sections.other && name !== language && !/^v\d/.test(name) ? name : language
            continue
        }
        const content = line.replace(/^\s*[-*•]\s*/, '').trim()
        if (!content) {
            continue
        }
        const last = column[column.length - 1]
        if (heading) {
            column.push({ heading })
            heading = ''
        } else if (typeof last === 'string' && /^\s+/.test(line) && !/^\s+(?:[-*•]|\d+\.)\s/.test(line)) {
            column[column.length - 1] = `${last} ${content}`
            continue
        }
        column.push(content)
    }
    return sections
}

/** Collect breaking changes between current version and target version from all releases. */
function collectBreakingBetween(releases: Release[], currentTag: string, targetTag: string): string[] {
    const current = parseLooseSemver(currentTag, 'release')
    const target = parseLooseSemver(targetTag, 'tag')
    if (!current || !target) {
        return []
    }

    // Only relevant when downgrading — warn about features lost
    if (compareLooseSemver(current, target) <= 0) {
        return []
    }

    const hints: string[] = []
    for (const release of releases) {
        const parsed = parseLooseSemver(release.tag_name, 'tag')
        if (release.draft || !parsed) {
            continue
        }
        // Releases between target (exclusive) and current (inclusive)
        if (compareLooseSemver(parsed, target) > 0 && compareLooseSemver(parsed, current) <= 0) {
            hints.push(...extractBreakingHints(release.body))
        }
    }
    return hints
}

function cleanReleaseLine(line: string): string {
    return line
        .replace(/^#+\s*/, '')
        .replace(/^[-*•]\s*/, '')
        .trim()
}

function uniqueNonEmpty(lines: string[]): string[] {
    return [...new Set(lines.map(cleanReleaseLine).filter(Boolean))]
}

function extractCompatibilityHints(body: string, requiredServer: string | null): string[] {
    if (!body) {
        return []
    }
    const heading =
        /^(?:compatibility(?: and (?:installation|builds))?|兼容性(?:与安装|与构建)?|相容性(?:與安裝|與建置)?)[:：]?$/i
    return uniqueNonEmpty(body.split('\n').filter(line => COMPATIBILITY_PATTERN.test(line)))
        .filter(line => !heading.test(line) && line !== `Required server: CLIProxyAPI ${requiredServer}`)
        .slice(0, 6)
}

function extractRequiredServerVersion(body: string): string | null {
    if (!body) {
        return null
    }
    const declarations = body.split('\n').filter(line => /^\s*[-*]?\s*Required server\s*:/i.test(line))
    const canonical = declarations[0]
        ?.trim()
        .match(/^- Required server: CLIProxyAPI (?<version>v\d+\.\d+\.\d+(?:-aug\.\d+)?)$/)
    if (declarations.length === 1 && canonical?.groups) {
        return canonical.groups.version
    }
    const plainBody = body.replace(/`/g, '')
    const patterns = [
        // noinspection LongLine
        new RegExp(
            '\\bminimum\\s+(?:backend|server)\\s+version(?:\\s+for\\s+the\\s+' +
                'management\\s+panel)?\\s*(?:remains|is|[:：])\\s*v?(?<version>[0-' +
                '9][\\w.-]*)',
            'i'
        ),
        /最低(?:后端|後端)版本\s*(?:保持|为|為|是|[:：])\s*v?(?<version>[0-9][\w.-]*)/i,
        /Required\s+server\s*[:：]\s*(?:CLIProxyAPI\s*)?v?(?<version>[0-9][\w.-]*)/i,
        /requires\s+(?:CLIProxyAPI\s*)?v?(?<version>[0-9][\w.-]*)/i,
        /要求的后端版本\s*[:：]\s*(?:CLIProxyAPI\s*)?v?(?<version>[0-9][\w.-]*)/i,
        /要求的後端版本\s*[:：]\s*(?:CLIProxyAPI\s*)?v?(?<version>[0-9][\w.-]*)/i,
        /要求.*(?:后端|後端|server|CLIProxyAPI).*v?(?<version>[0-9][\w.-]*)/i,
    ]
    for (const pattern of patterns) {
        const match = plainBody.match(pattern)
        if (match?.groups?.version) {
            return `v${match.groups.version.replace(/^v/i, '')}`
        }
    }
    return null
}

function compareVersionStrings(
    current: string | null | undefined,
    required: string | null | undefined,
    mode: 'stable' | 'tag' = 'stable'
): number | null {
    const currentParsed = parseLooseSemver(current || '', mode)
    const requiredParsed = parseLooseSemver(required || '', 'stable')
    if (!currentParsed || !requiredParsed) {
        return null
    }
    return compareLooseSemver(currentParsed, requiredParsed)
}

/** Format ISO date to locale date-time. */
function formatDate(iso: string, locale: string): string {
    const formatted = formatDateTime(iso, locale)
    return formatted === '-' ? iso : formatted
}

/* ---------- component ---------- */

export function VersionHistoryModal({ open, onClose, currentVersion, target, repository }: VersionHistoryModalProps) {
    const {
        t,
        i18n: { language },
    } = useTranslation()

    const { showConfirmation, showNotification, addPersistentNotification } = useNotificationStore()

    const serverVersion = useAuthStore(state => state.serverVersion)

    const refreshServerVersion = useAuthStore(state => state.refreshServerVersion)

    const authGeneration = apiClient.getAuthGeneration()

    const [releases, setReleases] = useState<HistoryRelease[]>([])

    const [loading, setLoading] = useState(false)

    const [error, setError] = useState<string | null>(null)

    const [pageIndex, setPageIndex] = useState(0)

    // Update progress
    const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null)

    const [updatingVersion, setUpdatingVersion] = useState<string | null>(null)

    const [checkingVersion, setCheckingVersion] = useState<string | null>(null)

    const [pollingReady, setPollingReady] = useState(false)

    const [pollError, setPollError] = useState<string | null>(null)

    // Fetch releases when modal opens
    const viewGeneration = useRef(0)

    const submittedUpdate = useRef<{
        authGeneration: number
        visible: boolean
        status: UpdateStatus
        pollError: string | null
        pollingReady: boolean
    } | null>(null)
    if (submittedUpdate.current) {
        if (submittedUpdate.current.authGeneration === authGeneration) {
            submittedUpdate.current.visible = open && target === 'cpa'
        } else {
            submittedUpdate.current = null
        }
    }
    useEffect(
        () => () => {
            viewGeneration.current += 1
            submittedUpdate.current = null
        },
        []
    )
    const [previousView, setPreviousView] = useState({ open: false, target, repository, authGeneration })
    const [releaseRetry, setReleaseRetry] = useState(0)
    const viewChanged = open !== previousView.open || target !== previousView.target
    const connectionChanged = repository !== previousView.repository || authGeneration !== previousView.authGeneration
    if (viewChanged || connectionChanged) {
        viewGeneration.current += 1
        setPreviousView({ open, target, repository, authGeneration })
        setReleases([])
        setPageIndex(0)
        setError(null)
        const retained = open && target === 'cpa' ? submittedUpdate.current : null
        setCheckingVersion(null)
        setUpdateStatus(retained?.status ?? null)
        setUpdatingVersion(
            retained && !['done', 'error', 'idle'].includes(retained.status.status)
                ? retained.status.target_version
                : null
        )
        setPollError(retained?.pollError ?? null)
        setPollingReady(open && target === 'cpa' && (retained?.pollingReady ?? true))
        setLoading(open)
    }

    useEffect(() => {
        if (!open) {
            return undefined
        }
        const generation = viewGeneration.current
        let cancelled = false
        const isCurrent = () =>
            !cancelled && generation === viewGeneration.current && authGeneration === apiClient.getAuthGeneration()

        const loadReleases = async () => {
            const releases: HistoryRelease[] = []
            const seen = new Set<string>()
            const pageSize = 100
            let page = 1
            while (true) {
                const response = await releasesApi.list(page, pageSize, target)
                if (!isCurrent()) {
                    return null
                }
                const matchesTarget = !response.target || response.target === target
                const matchesPage = response.page === page && response.per_page === pageSize
                const validTotal = Number.isSafeInteger(response.total) && response.total >= 0
                const validResponse = matchesTarget && matchesPage && validTotal
                if (!validResponse || !Array.isArray(response.releases)) {
                    throw new Error(t('version_history.pagination_incomplete'))
                }
                for (const release of response.releases) {
                    const tag = release?.tag_name
                    if (typeof tag !== 'string' || tag === '' || seen.has(tag)) {
                        throw new Error(t('version_history.pagination_incomplete'))
                    }
                    seen.add(tag)
                    releases.push({
                        ...release,
                        officialPanel: target === 'panel' && response.compatible_release !== undefined,
                    })
                }
                if (releases.length >= response.total) {
                    return releases
                }
                if (response.releases.length === 0) {
                    throw new Error(t('version_history.pagination_incomplete'))
                }
                page += 1
            }
        }
        loadReleases()
            .then(res => {
                if (isCurrent() && res !== null) {
                    setReleases(res)
                    setError(null)
                    setPageIndex(0)
                }
            })
            .catch(err => {
                if (isCurrent()) {
                    setReleases([])
                    setError(err instanceof Error && err.message ? err.message : t('common.unknown_error'))
                }
            })
            .finally(() => {
                if (isCurrent()) {
                    setLoading(false)
                }
            })

        return () => {
            cancelled = true
        }
    }, [authGeneration, open, target, repository, releaseRetry, t])

    // Flat sorted list of all non-draft releases (newest first)
    const sortedReleases = useMemo(() => {
        const nonDraft = releases.filter(r => !r.draft)
        nonDraft.sort((a, b) => {
            const pa = parseLooseSemver(a.tag_name, 'tag')
            const pb = parseLooseSemver(b.tag_name, 'tag')
            if (pa && pb) {
                return compareLooseSemver(pb, pa)
            }
            return Number(Boolean(pb)) - Number(Boolean(pa))
        })
        return nonDraft
    }, [releases])

    const totalPages = Math.max(1, Math.ceil(sortedReleases.length / PAGE_SIZE))
    const safePageIndex = Math.min(pageIndex, totalPages - 1)
    const pageReleases = sortedReleases.slice(safePageIndex * PAGE_SIZE, (safePageIndex + 1) * PAGE_SIZE)
    const totalReleases = sortedReleases.length
    const canDisplayReleases = !loading && !error
    const { viewportProps, rememberPage } = usePageViewport(
        safePageIndex + 1,
        PAGE_SIZE,
        totalPages > 1,
        previousView,
        open && canDisplayReleases
    )

    const currentParsed = useMemo(() => parseLooseSemver(currentVersion, 'release'), [currentVersion])

    const isCurrentVersion = useCallback(
        (tag: string) => {
            if (!currentParsed) {
                return false
            }
            const parsed = parseLooseSemver(tag, 'tag')
            if (!parsed) {
                return false
            }
            return compareLooseSemver(parsed, currentParsed) === 0
        },
        [currentParsed]
    )

    /** 开发构建可安装正式版本，不据此判断版本高低 */
    const getUpdateDirection = useCallback(
        (tag: string): 'upgrade' | 'downgrade' | 'install' | null => {
            const parsed = parseLooseSemver(tag, 'tag')
            if (!parsed) {
                return null
            }
            if (!currentParsed) {
                const current = currentVersion.trim().toLowerCase()
                if (current === 'dev') {
                    return 'install'
                }
                const base = target === 'panel' && current.match(/^(?<tag>.+)-[1-9]\d*-g[0-9a-f]{4,64}$/)?.groups?.tag
                return base && parseLooseSemver(base, 'tag') ? 'install' : null
            }
            const cmp = compareLooseSemver(currentParsed, parsed)
            if (cmp < 0) {
                return 'upgrade'
            }
            if (cmp > 0) {
                return 'downgrade'
            }
            return null
        },
        [currentParsed, currentVersion, target]
    )

    const isNonOfficial = useMemo(() => {
        if (!repository) {
            return false
        }
        const normalized = repository.replace(/^https?:\/\/github\.com\//, '').replace(/\/$/, '')
        return normalized !== OFFICIAL_REPOSITORIES[target] && normalized !== ''
    }, [repository, target])

    const targetLabel = t(`version_history.target_${target}`, {
        defaultValue: target === 'panel' ? 'Panel' : 'CPA backend',
    })

    const updatePhase = updateStatus?.status ?? 'idle'
    const isUpdating = ['downloading', 'verifying', 'draining', 'replacing'].includes(updatePhase)
    const updateBlocked = isUpdating || pollingReady || Boolean(pollError || checkingVersion)

    useEffect(() => {
        if (!open || target !== 'cpa' || !pollingReady) {
            return undefined
        }

        const controller = new AbortController()
        const expectedAttemptID = updateStatus?.attempt_id
        const expectedVersion = updateStatus?.target_version ?? updatingVersion
        const attempt = submittedUpdate.current
        if (attempt) {
            attempt.pollingReady = true
        }
        let timer: ReturnType<typeof setTimeout> | null = null
        let reconnectTimer: ReturnType<typeof setTimeout> | null = null
        const isCurrent = () =>
            !controller.signal.aborted &&
            authGeneration === apiClient.getAuthGeneration() &&
            submittedUpdate.current === attempt

        const schedulePoll = () => {
            timer = setTimeout(() => {
                poll().catch(error => {
                    if (!isCurrent()) {
                        return
                    }
                    const message = error instanceof Error ? error.message : String(error)
                    if (attempt) {
                        attempt.pollError = message
                        attempt.pollingReady = false
                    }
                    setPollError(message)
                    setPollingReady(false)
                })
            }, UPDATE_POLL_INTERVAL)
        }

        const poll = async () => {
            if (!isCurrent()) {
                return
            }
            try {
                const result = await updateApi.status({ signal: controller.signal, attemptID: expectedAttemptID })
                if (!isCurrent()) {
                    return
                }
                let status = result
                const drainError = result.result_code === 'drain_failed' || result.result_code === 'drain_timeout'
                if (result.status === 'error' && drainError) {
                    const key =
                        result.result_code === 'drain_timeout'
                            ? 'daily_tools.drain_timeout'
                            : 'daily_tools.drain_failed'
                    const version = result.current_version?.trim() || t('system_info.version_unknown')
                    status = { ...result, message: t(key, { version }) }
                }
                const matchesAttempt =
                    status.attempt_id === expectedAttemptID && status.target_version === expectedVersion
                const readableAttempt = status.status !== 'idle' && status.state_available !== false
                if (expectedAttemptID && !(matchesAttempt && readableAttempt)) {
                    // noinspection ExceptionCaughtLocallyJS
                    throw new Error(t('version_history.status_attempt_unconfirmed'))
                }
                if (reconnectTimer !== null) {
                    clearTimeout(reconnectTimer)
                    reconnectTimer = null
                }
                const isTerminal = ['done', 'error', 'idle'].includes(status.status)
                if (attempt) {
                    attempt.status = status
                    attempt.pollError = null
                    attempt.pollingReady = !isTerminal
                }
                setPollError(null)
                setUpdateStatus(status)
                if (status.status === 'done') {
                    try {
                        await refreshServerVersion()
                    } catch (err) {
                        if (isCurrent()) {
                            showNotification(
                                t('version_history.status_version_refresh_failed', {
                                    error: err instanceof Error ? err.message : String(err),
                                }),
                                'error'
                            )
                        }
                    }
                    if (!isCurrent()) {
                        return
                    }
                }
                if (isTerminal) {
                    setPollingReady(false)
                    setUpdatingVersion(null)
                    if (updatingVersion && status.status === 'done') {
                        showNotification(status.message, 'success')
                        addPersistentNotification(status.message, 'success', 'release')
                    } else if (updatingVersion && status.status === 'error') {
                        const message =
                            status.result_code === 'data_compatibility_failed'
                                ? t('version_history.status_data_compatibility_failed')
                                : status.message
                        showNotification(message, 'error')
                        addPersistentNotification(message, 'error', 'release')
                    }
                    return
                }
            } catch (err: unknown) {
                if (!isCurrent()) {
                    return
                }
                const message = err instanceof Error ? err.message : String(err)
                if (attempt) {
                    attempt.pollError = message
                }
                setPollError(message)
                const responseStatus = err instanceof Error && 'status' in err ? err.status : undefined
                if (responseStatus === 401 || responseStatus === 403) {
                    if (attempt) {
                        attempt.pollingReady = false
                    }
                    setPollingReady(false)
                    return
                }
                if (reconnectTimer === null) {
                    reconnectTimer = setTimeout(() => {
                        if (!isCurrent()) {
                            return
                        }
                        if (attempt) {
                            attempt.pollingReady = false
                        }
                        setPollingReady(false)
                        controller.abort()
                        if (timer !== null) {
                            clearTimeout(timer)
                        }
                    }, UPDATE_POLL_RECONNECT_TIMEOUT)
                }
            }
            schedulePoll()
        }

        schedulePoll()

        return () => {
            controller.abort()
            if (timer !== null) {
                clearTimeout(timer)
            }
            if (reconnectTimer !== null) {
                clearTimeout(reconnectTimer)
            }
        }
    }, [
        addPersistentNotification,
        authGeneration,
        open,
        pollingReady,
        refreshServerVersion,
        showNotification,
        t,
        target,
        updateStatus?.attempt_id,
        updateStatus?.target_version,
        updatingVersion,
    ])

    const handleUpdate = async (tag: string) => {
        const submittedView = viewGeneration.current
        const isCurrent = () =>
            open && submittedView === viewGeneration.current && authGeneration === apiClient.getAuthGeneration()
        const direction = getUpdateDirection(tag)
        if (!direction || updateBlocked || !isCurrent()) {
            return
        }

        setCheckingVersion(tag)
        try {
            const isDowngrade = direction === 'downgrade'
            const release = releases.find(item => item.tag_name === tag)
            const breakingHints = isDowngrade ? collectBreakingBetween(releases, currentVersion, tag) : []
            const currentPanel = __APP_VERSION__
            const displayVersion = (version: string) => version.trim().replace(/^(?=\d)/, 'v')

            let compatibility: UpdateCompatibility | null = null
            let requiredServerVersion: string | null = null
            let requiredPanelVersion: string | null = null
            let serverVersionForCheck: string | null = serverVersion || null
            const compatibilityMessages: string[] = []
            let confirmDisabled = false

            if (target === 'cpa') {
                compatibility = await updateApi.compatibility(tag)
                const matchesDirection = !('direction' in compatibility) || compatibility.direction === direction
                const mismatch = compatibility.target_version !== tag || !matchesDirection
                confirmDisabled = !compatibility.compatible || mismatch
                if (mismatch) {
                    compatibilityMessages.push(t('version_history.confirm_check_mismatch'))
                } else if (!compatibility.compatible) {
                    const minimum = compatibility.min_panel_version
                    compatibilityMessages.push(
                        (compareVersionStrings(currentPanel, minimum) ?? 0) < 0
                            ? t('version_history.confirm_current_panel_too_old', {
                                  version: displayVersion(currentPanel),
                                  required: displayVersion(minimum),
                              })
                            : t('version_history.confirm_compatibility_blocked')
                    )
                } else if (isDowngrade) {
                    compatibilityMessages.push(
                        t('version_history.confirm_downgrade_validation_pending', {
                            defaultValue:
                                'After confirmation, the server checks the target release and database formats ' +
                                'before replacing the current version.',
                        })
                    )
                } else {
                    compatibilityMessages.push(t('version_history.confirm_compatibility_ok'))
                }
                compatibilityMessages.push(...(compatibility.warnings ?? []))
            } else {
                requiredServerVersion = release ? extractRequiredServerVersion(release.body) : null
                if (requiredServerVersion || release?.officialPanel) {
                    try {
                        await refreshServerVersion()
                    } catch (error) {
                        if (isCurrent()) {
                            showNotification(
                                t('version_history.status_version_refresh_failed', {
                                    error: error instanceof Error ? error.message : String(error),
                                }),
                                'error'
                            )
                        }
                    }
                    const server = useAuthStore.getState()
                    serverVersionForCheck = server.serverVersion || serverVersionForCheck
                    if (release?.officialPanel) {
                        requiredPanelVersion = server.serverMinPanelVersion || null
                    }
                }
                const panelCompare = compareVersionStrings(tag, requiredPanelVersion, 'tag')
                const serverCompare = compareVersionStrings(serverVersionForCheck, requiredServerVersion)
                if (requiredPanelVersion && panelCompare !== null && panelCompare < 0) {
                    confirmDisabled = true
                    compatibilityMessages.push(
                        t('version_history.confirm_target_panel_too_old', {
                            version: displayVersion(tag),
                            required: displayVersion(requiredPanelVersion),
                        })
                    )
                }
                if (serverVersionForCheck && serverCompare !== null && serverCompare < 0) {
                    confirmDisabled = true
                    compatibilityMessages.push(
                        t('version_history.confirm_server_too_old', {
                            version: displayVersion(serverVersionForCheck),
                            required: requiredServerVersion,
                        })
                    )
                }
                if (
                    (requiredPanelVersion && panelCompare === null) ||
                    (requiredServerVersion && serverCompare === null)
                ) {
                    confirmDisabled = true
                    compatibilityMessages.push(t('version_history.confirm_compatibility_unknown'))
                }
                if (!confirmDisabled) {
                    compatibilityMessages.push(
                        t(
                            requiredServerVersion
                                ? 'version_history.confirm_compatibility_ok'
                                : 'version_history.confirm_panel_requirement_missing'
                        )
                    )
                }
            }

            if (!isCurrent()) {
                return
            }

            const compatibilityTips = release ? extractCompatibilityHints(release.body, requiredServerVersion) : []
            const rows = [
                { label: t('version_history.confirm_target_version'), value: tag },
                {
                    label: t('version_history.confirm_published_at'),
                    value: release?.published_at ? formatDate(release.published_at, language) : '-',
                },
                {
                    label: t('version_history.confirm_impact'),
                    value: t(
                        target === 'panel'
                            ? 'version_history.confirm_panel_impact'
                            : 'version_history.confirm_backend_impact'
                    ),
                },
                ...(target === 'panel'
                    ? [
                          {
                              label: t('version_history.confirm_current_server'),
                              value: serverVersionForCheck || '-',
                          },
                          {
                              label: t('version_history.confirm_required_server'),
                              value: requiredServerVersion || '-',
                          },
                      ]
                    : [
                          {
                              label: t('version_history.confirm_current_panel'),
                              value: currentPanel,
                          },
                          {
                              label: t('version_history.confirm_required_panel'),
                              value: compatibility?.min_panel_version || '-',
                          },
                      ]),
            ]

            if (requiredPanelVersion) {
                rows.push({ label: t('version_history.confirm_required_panel'), value: requiredPanelVersion })
            }

            const confirmTitle = t(`version_history.confirm_${direction}_target`, {
                version: tag,
                target: targetLabel,
            })

            showConfirmation({
                title: t(`version_history.${direction}`),
                message: (
                    <div className={styles.updateConfirm}>
                        <p className={styles.confirmIntro}>{confirmTitle}</p>
                        {direction === 'install' && (
                            <div className={`${styles.confirmNotice} ${styles.confirmWarning}`}>
                                {t('version_history.confirm_development_version', {
                                    version: currentVersion,
                                })}
                            </div>
                        )}
                        <div className={styles.confirmRows}>
                            {rows.map(row => (
                                <div key={row.label} className={styles.confirmRow}>
                                    <span className={styles.confirmLabel}>{row.label}</span>
                                    <span className={styles.confirmValue}>{row.value}</span>
                                </div>
                            ))}
                        </div>
                        {target === 'cpa' && <VersionHistoryModalInFlight authGeneration={authGeneration} />}
                        {target === 'cpa' && compatibility?.requires_restart && (
                            <div className={`${styles.confirmNotice} ${styles.confirmWarning}`}>
                                {t('version_history.confirm_requires_restart')}
                            </div>
                        )}
                        {compatibilityMessages.length > 0 && (
                            <div
                                className={`${styles.confirmNotice} ${
                                    confirmDisabled ? styles.confirmDanger : styles.confirmInfo
                                }`}
                            >
                                <div className={styles.confirmNoticeTitle}>
                                    {t('version_history.confirm_compatibility')}
                                </div>
                                <ul className={styles.confirmList}>
                                    {compatibilityMessages.map((item, idx) => (
                                        <li key={idx}>{item}</li>
                                    ))}
                                </ul>
                            </div>
                        )}
                        {compatibilityTips.length > 0 && (
                            <div className={`${styles.confirmNotice} ${styles.confirmWarning}`}>
                                <div className={styles.confirmNoticeTitle}>
                                    {t('version_history.confirm_release_notes')}
                                </div>
                                <ul className={styles.confirmList}>
                                    {compatibilityTips.map((item, idx) => (
                                        <li key={idx}>{item}</li>
                                    ))}
                                </ul>
                            </div>
                        )}
                        {breakingHints.length > 0 && (
                            <div className={`${styles.confirmNotice} ${styles.confirmDanger}`}>
                                <div className={styles.confirmNoticeTitle}>{t('version_history.downgrade_risk')}</div>
                                <ul className={styles.confirmList}>
                                    {breakingHints.slice(0, 5).map((item, idx) => (
                                        <li key={idx}>{cleanReleaseLine(item)}</li>
                                    ))}
                                </ul>
                            </div>
                        )}
                    </div>
                ),
                variant: isDowngrade ? 'danger' : 'primary',
                confirmDisabled,
                confirmText: t(`version_history.confirm_${direction}_to`, { version: tag }),
                onConfirm: async () => {
                    if (confirmDisabled || !isCurrent()) {
                        return
                    }
                    if (
                        target === 'cpa' &&
                        submittedUpdate.current &&
                        !['done', 'error', 'idle'].includes(submittedUpdate.current.status.status)
                    ) {
                        return
                    }
                    const attemptID = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte =>
                        byte.toString(16).padStart(2, '0')
                    ).join('')
                    const status: UpdateStatus = {
                        status: 'downloading',
                        message: '',
                        target_version: tag,
                        percent: 0,
                        current_version: currentVersion,
                        attempt_id: attemptID,
                    }
                    const attempt = {
                        authGeneration,
                        visible: true,
                        status,
                        pollError: null as string | null,
                        pollingReady: false,
                    }
                    if (target === 'cpa') {
                        submittedUpdate.current = attempt
                    }
                    const ownsAttempt = () =>
                        submittedUpdate.current === attempt && authGeneration === apiClient.getAuthGeneration()
                    setUpdatingVersion(tag)
                    setPollingReady(false)
                    setPollError(null)
                    setUpdateStatus(status)
                    try {
                        if (target === 'panel') {
                            const result = await updateApi.panelUpdate(tag)
                            if (!isCurrent()) {
                                return
                            }
                            let panelMessage: string
                            if (result?.alreadyCurrent) {
                                const receipt = result.mutation
                                const reached = t('common.mutation_target_reached', { version: tag })
                                const identity = t('common.mutation_identity', {
                                    mutationId: receipt?.mutation_id ?? '—',
                                    requestId: receipt?.request_id ?? '—',
                                })
                                const recovery = receipt?.recovery ? ` ${t(`common.mutation_${receipt.recovery}`)}` : ''
                                panelMessage = `${reached} ${identity}${recovery}`
                            } else {
                                panelMessage = t('version_switcher.panel_updated', { version: tag })
                            }
                            setUpdatingVersion(null)
                            setUpdateStatus({
                                status: 'done',
                                message: panelMessage,
                                target_version: tag,
                                percent: 100,
                                current_version: currentVersion,
                            })
                            showNotification(panelMessage, 'success')
                            addPersistentNotification(panelMessage, 'success', 'release')
                            return
                        }
                        const result = await updateApi.trigger(tag, attemptID)
                        if (!ownsAttempt()) {
                            return
                        }
                        const canAssignServerAttempt = compatibility?.supports_client_attempt_id !== true
                        const matchesAttempt = canAssignServerAttempt || result.attempt_id === attemptID
                        if (
                            result.target_version !== tag ||
                            !/^[a-f0-9]{32}$/.test(result.attempt_id) ||
                            !matchesAttempt
                        ) {
                            // noinspection ExceptionCaughtLocallyJS
                            throw new Error(t('version_history.status_attempt_unconfirmed'))
                        }
                        attempt.status = { ...status, attempt_id: result.attempt_id }
                        attempt.pollingReady = true
                    } catch (err) {
                        if (target === 'cpa' ? !ownsAttempt() : !isCurrent()) {
                            return
                        }
                        const msg = err instanceof Error ? err.message : String(err)
                        const responseStatus = err instanceof Error && 'status' in err ? err.status : undefined
                        const isClientError =
                            typeof responseStatus === 'number' && responseStatus >= 400 && responseStatus < 500
                        const explicitlyRejected = isClientError && ![408, 425, 429].includes(responseStatus)
                        if (target === 'cpa' && !explicitlyRejected) {
                            attempt.pollError = msg
                            attempt.pollingReady = true
                        } else {
                            attempt.status = { ...status, status: 'error', message: msg }
                        }
                    }
                    if (target === 'cpa' ? !ownsAttempt() || !attempt.visible : !isCurrent()) {
                        return
                    }
                    setUpdateStatus(attempt.status)
                    setPollError(attempt.pollError)
                    setPollingReady(attempt.pollingReady)
                    if (attempt.status.status === 'error') {
                        setUpdatingVersion(null)
                        showNotification(attempt.status.message, 'error')
                    } else {
                        setUpdatingVersion(tag)
                    }
                },
            })
        } catch (err) {
            if (isCurrent()) {
                const msg = err instanceof Error ? err.message : String(err)
                showNotification(msg, 'error')
            }
        } finally {
            if (isCurrent()) {
                setCheckingVersion(null)
            }
        }
    }

    const renderReleaseBody = (body: string) => {
        const { features, fixes, other } = classifyReleaseBody(body)
        const columns = [
            { title: t('version_history.section_features', { defaultValue: 'Features' }), lines: features },
            { title: t('version_history.section_fixes', { defaultValue: 'Fixes' }), lines: fixes },
            { title: t('version_history.section_other', { defaultValue: 'Details' }), lines: other },
        ].filter(column => column.lines.length)
        if (!columns.length) {
            return <div className={styles.releaseBody}>{body}</div>
        }
        return (
            <div className={styles.releaseSections}>
                {columns.map(({ title, lines }) => (
                    <div key={title} className={styles.releaseColumn}>
                        <div className={styles.columnTitle}>{title}</div>
                        <ul className={styles.columnList}>
                            {lines.map((item, index) =>
                                typeof item === 'string' ? (
                                    <li key={index} className={/^\d+\.\s/.test(item) ? styles.numbered : undefined}>
                                        {item}
                                    </li>
                                ) : (
                                    <li key={index} className={styles.sectionHeading}>
                                        <strong>{item.heading}</strong>
                                    </li>
                                )
                            )}
                        </ul>
                    </div>
                ))}
            </div>
        )
    }

    const bannerClass = [
        styles.updateBanner,
        updatePhase === 'error' && styles.updateError,
        updatePhase === 'done' && styles.updateDone,
    ]
        .filter(Boolean)
        .join(' ')
    const pollLabelKey = pollingReady ? 'version_history.status_reconnecting' : 'version_history.status_unconfirmed'
    const pollMessageKey = pollingReady
        ? 'version_history.status_poll_reconnecting'
        : 'version_history.status_poll_failed'
    const updateMessage =
        updateStatus?.result_code === 'data_compatibility_failed'
            ? t('version_history.status_data_compatibility_failed')
            : updateStatus?.message
    const showInFlight = open && target === 'cpa' && updatePhase === 'draining'

    return (
        <Modal
            open={open}
            onClose={onClose}
            title={t('version_history.title_target', {
                target: targetLabel,
                defaultValue: `${targetLabel} history`,
            })}
            width="min(1120px, calc(100vw - 48px))"
            className={styles.historyModal}
        >
            {isNonOfficial && (
                <div className={styles.unofficialWarning}>
                    {t('version_history.unofficial_warning', { repo: repository })}
                </div>
            )}

            {/* Update progress bar */}
            {(updatePhase !== 'idle' || pollError) && (
                <div role="status" className={bannerClass}>
                    <div className={styles.updateInfo}>
                        <span className={styles.updateLabel}>
                            {pollError ? t(pollLabelKey) : t(`version_history.status_${updatePhase}`)}
                        </span>
                        {pollError ? (
                            <span className={styles.updateMessage}>
                                {t(pollMessageKey)} : {pollError}
                            </span>
                        ) : (
                            updateStatus?.message && <span className={styles.updateMessage}>{updateMessage}</span>
                        )}
                        {pollError && !pollingReady && (
                            <Button variant="secondary" size="sm" onClick={() => setPollingReady(true)}>
                                {t('version_history.status_poll_retry')}
                            </Button>
                        )}
                    </div>
                    {showInFlight && !pollError && (
                        <VersionHistoryModalInFlight key={updateStatus?.attempt_id} authGeneration={authGeneration} />
                    )}
                    {isUpdating && !pollError && (
                        <div className={styles.progressBar}>
                            <div className={styles.progressFill} style={{ width: `${updateStatus?.percent}%` }} />
                        </div>
                    )}
                </div>
            )}

            {loading && (
                <div className={styles.status} role="status">
                    {t('common.loading')}
                </div>
            )}
            {error && (
                <div className={styles.status}>
                    <p role="alert">{error}</p>
                    <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                            setError(null)
                            setLoading(true)
                            setReleaseRetry(attempt => attempt + 1)
                        }}
                    >
                        {t('common.retry')}
                    </Button>
                </div>
            )}

            {canDisplayReleases && totalReleases === 0 && (
                <div className={styles.status}>{t('version_history.empty')}</div>
            )}

            {canDisplayReleases && totalReleases > 0 && (
                <>
                    <div className={styles.listHeader}>
                        <span className={styles.listCount}>
                            {t('version_history.total_releases', { count: totalReleases })}
                        </span>
                    </div>

                    <div
                        {...viewportProps}
                        className={styles.releaseList}
                        role="region"
                        aria-label={targetLabel}
                        tabIndex={totalPages > 1 ? 0 : undefined}
                    >
                        {pageReleases.map(release => {
                            const isCurrent = isCurrentVersion(release.tag_name)
                            const breaking = extractBreakingHints(release.body)
                            const isPrerelease = release.prerelease
                            const direction = getUpdateDirection(release.tag_name)
                            const isThisUpdating = updatingVersion === release.tag_name && isUpdating
                            const isChecking = checkingVersion === release.tag_name
                            const releaseURL = safeExternalUrl(release.html_url)

                            return (
                                <div
                                    key={release.tag_name}
                                    className={`${styles.releaseItem} ${isCurrent ? styles.currentRelease : ''}`}
                                >
                                    <div className={styles.releaseHeader}>
                                        <span className={styles.releaseTag}>{release.tag_name}</span>
                                        {isCurrent && (
                                            <span className={styles.currentBadge}>{t('version_history.current')}</span>
                                        )}
                                        {!isCurrent && direction === 'upgrade' && (
                                            <span className={styles.upgradeBadge}>{t('version_history.upgrade')}</span>
                                        )}
                                        {!isCurrent && direction === 'downgrade' && (
                                            <span className={styles.downgradeBadge}>
                                                {t('version_history.downgrade')}
                                            </span>
                                        )}
                                        {isPrerelease && (
                                            <span className={styles.prereleaseBadge}>
                                                {t('version_history.prerelease')}
                                            </span>
                                        )}
                                        {breaking.length > 0 && (
                                            <span className={styles.breakingBadge}>
                                                {t('version_history.breaking_changes')}
                                            </span>
                                        )}
                                        <span className={styles.releaseDate}>
                                            {formatDate(release.published_at, language)}
                                        </span>
                                    </div>

                                    {release.name && release.name !== release.tag_name && (
                                        <div className={styles.releaseName}>{release.name}</div>
                                    )}

                                    {release.body && renderReleaseBody(release.body)}

                                    {breaking.length > 0 && (
                                        <div className={styles.breakingSection}>
                                            <div className={styles.breakingTitle}>
                                                {t('version_history.breaking_changes')}
                                            </div>
                                            {breaking.map((hint, idx) => (
                                                <div key={idx} className={styles.breakingHint}>
                                                    {hint}
                                                </div>
                                            ))}
                                        </div>
                                    )}

                                    <div className={styles.releaseActions}>
                                        {releaseURL && (
                                            <a
                                                href={releaseURL}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className={styles.ghLink}
                                            >
                                                GitHub <IconExternalLink size={12} />
                                            </a>
                                        )}
                                        {direction && (
                                            <Button
                                                variant={direction === 'downgrade' ? 'danger' : 'primary'}
                                                size="sm"
                                                disabled={updateBlocked}
                                                loading={isThisUpdating || isChecking}
                                                onClick={() => handleUpdate(release.tag_name)}
                                            >
                                                <IconDownload size={13} />
                                                {t(`version_history.${direction}`)}
                                            </Button>
                                        )}
                                    </div>
                                </div>
                            )
                        })}
                    </div>

                    {/* Pagination */}
                    {totalPages > 1 && (
                        <div className={styles.pager}>
                            <Pagination
                                total={totalReleases}
                                page={safePageIndex + 1}
                                pageSize={PAGE_SIZE}
                                onPageChange={page => {
                                    if (page !== safePageIndex + 1) {
                                        rememberPage()
                                        setPageIndex(page - 1)
                                    }
                                }}
                            />
                        </div>
                    )}
                </>
            )}
        </Modal>
    )
}

import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { configYamlParseText } from '@/utils/configYaml'
import { Chunk } from '@codemirror/merge'
import { Text } from '@codemirror/state'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { isNode, isScalar, parseAllDocuments, visit } from 'yaml'
import styles from './DiffModal.module.scss'

type DiffModalProps = {
    open: boolean
    original: string
    modified: string
    onConfirm: () => void
    onCancel: () => void
    loading?: boolean
    warnings?: string[]
    errors?: Array<{ field: string; message: string }>
    saveError?: string
    getErrorAction?: (field: string) => (() => void) | undefined
}

type UnifiedLineType = 'context' | 'addition' | 'deletion'

type UnifiedLine = {
    type: UnifiedLineType
    oldNum: number | null
    newNum: number | null
    text: string
}

type Hunk = {
    oldStart: number
    oldCount: number
    newStart: number
    newCount: number
    lines: UnifiedLine[]
}

type DiffResult = {
    hunks: Hunk[]
    additions: number
    deletions: number
}

const DIFF_CONTEXT_LINES = 3
const LINE_PREFIX: Record<UnifiedLineType, string> = { context: ' ', addition: '+', deletion: '-' }

function changedLines(doc: Text, display: string[], from: number, to: number, type: 'deletion' | 'addition') {
    if (from === to) {
        const anchor = doc.lineAt(Math.max(0, Math.min(from, doc.length)))
        const before = from === anchor.from ? anchor.number - 1 : anchor.number
        return { before, after: before + 1, lines: [] }
    }

    const first = doc.lineAt(from).number
    // A CodeMirror chunk can end one position past the document.
    const last = doc.lineAt(to - 1).number
    const lines = Array.from({ length: last - first + 1 }, (_, offset): UnifiedLine => {
        const num = first + offset
        return {
            type,
            oldNum: type === 'deletion' ? num : null,
            newNum: type === 'addition' ? num : null,
            text: display[num - 1],
        }
    })
    return { before: first - 1, after: last + 1, lines }
}

function maskedConfigLines(source: string) {
    if (!source.includes('client-')) {
        return source.split('\n')
    }
    const ranges: Array<[number, number]> = []
    for (const document of parseAllDocuments(configYamlParseText(source))) {
        visit(document, {
            Pair(_, { key, value }) {
                if (
                    isScalar(key) &&
                    (key.value === 'client-secret' || key.value === 'client-id') &&
                    isNode(value) &&
                    value.range
                ) {
                    ranges.push([value.range[0], value.range[1]])
                }
            },
        })
    }
    for (const [start, end] of ranges.reverse()) {
        source = source.slice(0, start) + source.slice(start, end).replace(/[^\r\n]+/g, '••••') + source.slice(end)
    }
    return source.split('\n')
}

function computeUnifiedDiff(original: string, modified: string): DiffResult {
    const oldDoc = Text.of(original.split('\n'))
    const newDoc = Text.of(modified.split('\n'))
    const oldLines = maskedConfigLines(original)
    const newLines = maskedConfigLines(modified)
    const contextLines = (oldStart: number, newStart: number, count: number) =>
        Array.from({ length: count }, (_, offset): UnifiedLine => ({
            type: 'context',
            oldNum: oldStart + offset,
            newNum: newStart + offset,
            text: oldLines[oldStart + offset - 1],
        }))

    let additions = 0
    let deletions = 0
    const hunks: Hunk[] = Chunk.build(oldDoc, newDoc).map(chunk => {
        const old = changedLines(oldDoc, oldLines, chunk.fromA, chunk.toA, 'deletion')
        const next = changedLines(newDoc, newLines, chunk.fromB, chunk.toB, 'addition')
        const before = Math.min(DIFF_CONTEXT_LINES, old.before, next.before)
        const after = Math.min(DIFF_CONTEXT_LINES, oldDoc.lines - old.after + 1, newDoc.lines - next.after + 1)
        const oldCount = old.lines.length + before + after
        const newCount = next.lines.length + before + after
        deletions += old.lines.length
        additions += next.lines.length

        return {
            oldStart: oldCount ? old.before - before + 1 : 1,
            oldCount,
            newStart: newCount ? next.before - before + 1 : 1,
            newCount,
            lines: [
                ...contextLines(old.before - before + 1, next.before - before + 1, before),
                ...old.lines,
                ...next.lines,
                ...contextLines(old.after, next.after, after),
            ],
        }
    })

    return { hunks, additions, deletions }
}

const STAT_BLOCKS = 5

function StatBar({ additions, deletions }: { additions: number; deletions: number }) {
    const total = additions + deletions
    if (total === 0) {
        return null
    }
    const addBlocks = Math.round((additions / total) * STAT_BLOCKS)
    return (
        <span className={styles.statBar}>
            {Array.from({ length: STAT_BLOCKS }, (_, i) => (
                <span
                    key={i}
                    className={`${styles.statBlock} ${i < addBlocks ? styles.statBlockAdd : styles.statBlockDel}`}
                />
            ))}
        </span>
    )
}

export function DiffModal({
    open,
    original,
    modified,
    onConfirm,
    onCancel,
    loading = false,
    warnings = [],
    errors = [],
    saveError,
    getErrorAction,
}: DiffModalProps) {
    const { t } = useTranslation()
    const hasErrors = errors.length > 0

    const diff = useMemo<DiffResult>(() => computeUnifiedDiff(original, modified), [original, modified])

    return (
        <Modal
            open={open}
            title={t('config_management.diff.title')}
            onClose={onCancel}
            width="min(1200px, 90vw)"
            className={styles.diffModal}
            closeDisabled={loading}
            footer={
                <>
                    <Button variant="secondary" onClick={onCancel} disabled={loading}>
                        {t('common.cancel')}
                    </Button>
                    <Button onClick={onConfirm} loading={loading} disabled={loading || hasErrors}>
                        {t('config_management.diff.confirm')}
                    </Button>
                </>
            }
        >
            <div className={styles.content}>
                {saveError && (
                    <div className={styles.validationErrors} role="alert">
                        {saveError}
                    </div>
                )}
                {errors.length > 0 && (
                    <div className={styles.validationErrors} role="alert">
                        <strong>{t('config_management.validation.errors_title')}</strong>
                        <ul>
                            {errors.map((err, i) => {
                                const action = getErrorAction?.(err.field)
                                return (
                                    <li key={i}>
                                        {err.field ? `${err.field}: ${err.message}` : err.message}
                                        {action && (
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                size="sm"
                                                onClick={action}
                                                disabled={loading}
                                                aria-label={`${t('common.edit')}: ${err.field}`}
                                            >
                                                {t('common.edit')}
                                            </Button>
                                        )}
                                    </li>
                                )
                            })}
                        </ul>
                    </div>
                )}
                {warnings.length > 0 && (
                    <div className={styles.validationWarnings}>
                        <strong>{t('config_management.validation.warnings_title')}</strong>
                        <ul>
                            {warnings.map((w, i) => (
                                <li key={i}>{w}</li>
                            ))}
                        </ul>
                    </div>
                )}
                {diff.hunks.length === 0 ? (
                    <div className={styles.emptyState}>{t('config_management.diff.no_changes')}</div>
                ) : (
                    <div className={styles.diffContainer}>
                        <div className={styles.fileHeader}>
                            <svg className={styles.fileIcon} viewBox="0 0 16 16" width="16" height="16">
                                <path
                                    fillRule="evenodd"
                                    d={
                                        'M3.75 1.5a.25.25 0 00-.25.25v11.5c0 .138.112.25.25.25h8.5a.25.25 0 ' +
                                        '00.25-.25V6H9.75A1.75 1.75 0 018 4.25V1.5H3.75zm5.75.56v2.19c0 ' +
                                        '.138.112.25.25.25h2.19L9.5 2.06zM2 1.75C2 .784 2.784 0 3.75 ' +
                                        '0h5.086c.464 0 .909.184 1.237.513l3.414 3.414c.329.328.513.773.513 ' +
                                        '1.237v8.086A1.75 1.75 0 0112.25 15h-8.5A1.75 1.75 0 012 13.25V1.75z'
                                    }
                                    fill="currentColor"
                                />
                            </svg>
                            <span className={styles.fileName}>config.yaml</span>
                            <span className={styles.fileStats}>
                                <span className={styles.statAdditions}>+{diff.additions}</span>
                                <span className={styles.statDeletions}>-{diff.deletions}</span>
                                <StatBar additions={diff.additions} deletions={diff.deletions} />
                            </span>
                        </div>

                        <div className={styles.diffBody}>
                            {diff.hunks.map((hunk, hunkIdx) => (
                                <div key={hunkIdx} className={styles.hunk}>
                                    <div className={styles.hunkHeader}>
                                        <span className={styles.hunkGutter}>
                                            <svg
                                                className={styles.hunkExpandIcon}
                                                viewBox="0 0 16 16"
                                                width="12"
                                                height="12"
                                            >
                                                <path
                                                    d={
                                                        'M8.177 1.677l2.896 2.896a.25.25 0 ' +
                                                        '01-.177.427H8.75v1.25a.75.75 0 01-1.5 0V5H5.104a.25.25 0 ' +
                                                        '01-.177-.427l2.896-2.896a.25.25 0 01.354 0zM7.25 ' +
                                                        '11.75a.75.75 0 011.5 0V13h2.146a.25.25 0 ' +
                                                        '01.177.427l-2.896 2.896a.25.25 0 01-.354 ' +
                                                        '0l-2.896-2.896A.25.25 0 015.104 13H7.25v-1.25z'
                                                    }
                                                    fill="currentColor"
                                                />
                                            </svg>
                                        </span>
                                        <span className={styles.hunkGutter} />
                                        <span className={styles.hunkText}>
                                            @@ -{hunk.oldStart},{hunk.oldCount} +{hunk.newStart},{hunk.newCount} @@
                                        </span>
                                    </div>

                                    {hunk.lines.map((line, lineIdx) => {
                                        const emptyLineNum = `${styles.lineNum} ${styles.lineNumEmpty}`
                                        const oldNumClass = line.oldNum === null ? emptyLineNum : styles.lineNum
                                        const newNumClass = line.newNum === null ? emptyLineNum : styles.lineNum
                                        return (
                                            <div
                                                key={`${hunkIdx}-${lineIdx}`}
                                                className={`${styles.diffLine} ${styles[line.type]}`}
                                            >
                                                <span className={oldNumClass}>{line.oldNum ?? ''}</span>
                                                <span className={newNumClass}>{line.newNum ?? ''}</span>
                                                <span className={styles.linePrefix}>{LINE_PREFIX[line.type]}</span>
                                                <code className={styles.lineText}>{line.text || ' '}</code>
                                            </div>
                                        )
                                    })}
                                </div>
                            ))}
                        </div>
                    </div>
                )}
            </div>
        </Modal>
    )
}

import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Select } from '@/components/ui/Select'
import { apiClient } from '@/services/api/client'
import {
    getRoutingKeys,
    previewRouting,
    type RoutingKeyList,
    type RoutingResult,
    type SavedRoutingKey,
} from '@/services/api/routingPreview'
import { usageApi } from '@/services/api/usage'
import { useAuthStore } from '@/stores'
import type { ApiError } from '@/types'
import { formatDateTime } from '@/utils/format'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styles from './RoutingPreview.module.scss'
import editor from './VisualConfigEditor.module.scss'

const protocols = [
    { value: 'openai', label: 'OpenAI Chat Completions' },
    { value: 'openai-response', label: 'OpenAI Responses' },
    { value: 'claude', label: 'Anthropic Messages' },
    { value: 'gemini', label: 'Gemini generateContent' },
]
const dimensions = ['requests', 'tokens', 'cost_micro'] as const
const amounts = ['limit', 'used', 'reserved', 'missing_price', 'uncertain', 'available'] as const

export function PolicyStorageHint() {
    const { t } = useTranslation()
    const generation = useAuthStore(() => apiClient.getAuthGeneration())
    const [status, setStatus] = useState<{ generation: number; ready?: boolean }>()
    useEffect(() => {
        const controller = new AbortController()
        const { signal } = controller
        usageApi
            .getDBSize({ signal })
            .then(({ storage }) => {
                if (!signal.aborted) {
                    const healthy = storage?.state === 'persistent' && storage.statistics_enabled
                    const ready = healthy || storage?.persistent === false ? storage?.persistent : undefined
                    setStatus({ generation, ready })
                }
            })
            .catch(() => {
                if (!signal.aborted) {
                    setStatus(undefined)
                }
            })
        return () => controller.abort()
    }, [generation])
    const ready = status?.generation === generation ? status.ready : undefined
    if (ready) {
        return null
    }
    return (
        <div role="status" className={ready === false ? 'error-box' : 'hint'}>
            {ready === false ? t('route_tools.storage_required') : t('route_tools.storage_unknown')}
        </div>
    )
}

type RoutingProps = { model?: string; initialKey?: SavedRoutingKey; initialProtocol?: string; disabled?: boolean }

export function RoutingPreview({ model, initialKey, initialProtocol, disabled }: RoutingProps) {
    const { t } = useTranslation()
    const generation = useAuthStore(() => apiClient.getAuthGeneration())
    const [active, setActive] = useState<number>()
    return (
        <>
            <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={disabled}
                onClick={() => setActive(generation)}
            >
                {t('route_tools.scope')}
            </Button>
            {active !== undefined && active === generation && (
                <RoutingDialog
                    key={generation}
                    model={model}
                    initialKey={initialKey}
                    initialProtocol={initialProtocol}
                    close={() => setActive(undefined)}
                />
            )}
        </>
    )
}

function RoutingDialog({ model, initialKey, initialProtocol, close }: RoutingProps & { close: () => void }) {
    const { t } = useTranslation()
    const modelInput = useId()
    const [list, setList] = useState<RoutingKeyList>()
    const [selected, setSelected] = useState('')
    const [name, setName] = useState(model ?? '')
    const [protocol, setProtocol] = useState(initialProtocol ?? 'openai')
    const [pending, setPending] = useState(false)
    const [error, setError] = useState('')
    const [result, setResult] = useState<RoutingResult>()
    const active = useRef<AbortController | null>(null)

    useEffect(() => {
        const controller = new AbortController()
        getRoutingKeys(controller.signal, initialKey)
            .then(keys => {
                if (controller.signal.aborted) {
                    return
                }
                setList(keys)
                setSelected(keys.selected)
            })
            .catch(() => {
                if (!controller.signal.aborted) {
                    setError('keys_error')
                }
            })
        return () => {
            controller.abort()
            active.current?.abort()
        }
    }, [initialKey])

    const canPreview = list != null && selected !== '' && name.trim() !== ''
    const preview = async () => {
        if (!canPreview || pending) {
            return
        }
        active.current?.abort()
        const controller = new AbortController()
        active.current = controller
        setPending(true)
        setResult(undefined)
        setError('')
        try {
            const next = await previewRouting(list, selected, name, protocol, controller.signal)
            if (!controller.signal.aborted) {
                setResult(next)
            }
        } catch (e) {
            if (controller.signal.aborted) {
                return
            }
            const stale = (e as ApiError)?.status === 412
            if (stale) {
                setList(undefined)
            }
            setError(stale ? 'stale' : 'failed')
        } finally {
            if (!controller.signal.aborted) {
                setPending(false)
            }
        }
    }

    const edit = (update: (value: string) => void, value: string) => {
        setResult(undefined)
        if (list) {
            setError('')
        }
        update(value)
    }
    const keyLabel = t('route_tools.key')
    const protocolLabel = t('route_tools.protocol')
    return (
        <Modal
            open
            title={t('route_tools.scope')}
            onClose={close}
            width="min(950px, calc(100vw - 32px))"
            initialFocusId={modelInput}
            footer={
                <>
                    <Button type="button" variant="secondary" onClick={close}>
                        {t('common.close')}
                    </Button>
                    <Button type="button" loading={pending} disabled={!canPreview} onClick={preview}>
                        {t('route_tools.preview')}
                    </Button>
                </>
            }
        >
            <div className={editor.apiKeyPolicyEditor}>
                <div className="hint">{t('route_tools.readonly_hint')}</div>
                <div className={editor.apiKeyPolicyGrid}>
                    <div className="form-group">
                        <span>{keyLabel}</span>
                        <Select
                            ariaLabel={keyLabel}
                            options={list?.options ?? []}
                            value={selected}
                            onChange={value => edit(setSelected, value)}
                            disabled={!list?.options.length || pending}
                            placeholder={t('route_tools.select_key')}
                        />
                    </div>
                    <div className="form-group">
                        <span>{protocolLabel}</span>
                        <Select
                            ariaLabel={protocolLabel}
                            options={protocols}
                            value={protocol}
                            onChange={value => edit(setProtocol, value)}
                            disabled={pending}
                        />
                    </div>
                </div>
                <Input
                    id={modelInput}
                    label={t('route_tools.model')}
                    value={name}
                    autoComplete="off"
                    disabled={pending}
                    onChange={event => edit(setName, event.target.value)}
                />
                {error && (
                    <div role="alert" className="error-box">
                        {t(`route_tools.${error}`)}
                    </div>
                )}
                {!list && !error && <div role="status">{t('route_tools.loading_keys')}</div>}
                {list?.options.length === 0 && <div role="status">{t('route_tools.no_keys')}</div>}
                {result && <RouteDetails result={result} />}
            </div>
        </Modal>
    )
}

function RouteDetails({ result }: { result: RoutingResult }) {
    const { t, i18n } = useTranslation()
    const date = (value: string) => formatDateTime(value, i18n.language)
    const number = (value?: number) => (value ? value.toLocaleString(i18n.language) : t('route_tools.unknown'))
    const reason = (code: string) => t(`route_tools.${code}`, { defaultValue: t('route_tools.unknown') })
    const route = [result.mapped_model, result.model].filter(
        (value, index, models) => value && models.indexOf(value) === index
    )
    return (
        <div className={styles.results} aria-live="polite">
            <div className="hint">{t('route_tools.snapshot', { time: date(result.snapshot_at) })}</div>
            {result.external && <div>{t('route_tools.external_hint')}</div>}
            {route.length > 0 && <strong>{t('route_tools.route', { model: route.join(' → ') })}</strong>}
            {result.providers.length > 0 && (
                <div>{t('route_tools.allowed', { providers: result.providers.join(', ') })}</div>
            )}
            {result.strategy && <div>{t('route_tools.strategy', { strategy: result.strategy })}</div>}
            {result.reason && result.reason !== 'external' && <div className="error-box">{reason(result.reason)}</div>}
            {result.capacity && (
                <strong>
                    {t('route_tools.guarantee', {
                        context: number(result.capacity.context_length),
                        output: number(result.capacity.max_completion_tokens),
                    })}
                </strong>
            )}
            {result.body_limit_bytes && result.body_limit_source && (
                <div className="hint">
                    {t(
                        result.body_limit_source === 'endpoint'
                            ? 'route_tools.endpoint_limit'
                            : 'route_tools.deployment_limit',
                        {
                            bytes: number(result.body_limit_bytes),
                        }
                    )}
                </div>
            )}
            {result.candidates.length > 0 && (
                <div className={styles.tableWrap}>
                    <table>
                        <caption>{t('route_tools.candidates')}</caption>
                        <thead>
                            <tr>
                                {['channel', 'target', 'priority', 'context', 'output', 'state'].map(key => (
                                    <th key={key} scope="col">
                                        {t(`route_tools.${key}`)}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {result.candidates.map((candidate, index) => (
                                <tr key={index}>
                                    <td>{candidate.provider}</td>
                                    <td>{candidate.target}</td>
                                    <td>
                                        {candidate.weight === undefined
                                            ? t('route_tools.unknown')
                                            : `${candidate.priority} / ${candidate.weight}`}
                                    </td>
                                    <td>{number(candidate.context_length)}</td>
                                    <td>{number(candidate.max_completion_tokens)}</td>
                                    <td>
                                        {candidate.reason ? reason(candidate.reason) : t('route_tools.eligible')}
                                        {candidate.retry_at && (
                                            <div>{t('route_tools.retry_at', { time: date(candidate.retry_at) })}</div>
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
            <div className={['unavailable', 'exhausted'].includes(result.balance_status) ? 'error-box' : 'hint'}>
                {t(`route_tools.balance_${result.balance_status}`)}
            </div>
            {result.windows.map(window => (
                <div key={window.window} className={styles.tableWrap}>
                    <table>
                        <caption>
                            {t('route_tools.window', { window: window.window, end: date(window.ends_at) })}
                        </caption>
                        <thead>
                            <tr>
                                <th scope="col">{t('route_tools.dimension')}</th>
                                {amounts.map(key => (
                                    <th className={styles.amount} key={key} scope="col">
                                        {t(`route_tools.${key}`)}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {dimensions.map(dimension => {
                                const balance = window[dimension]
                                if (!balance) {
                                    return null
                                }
                                return (
                                    <tr key={dimension}>
                                        <th scope="row">{t(`route_tools.${dimension}`)}</th>
                                        {amounts.map(key => (
                                            <td className={styles.amount} key={key}>
                                                {balance[key]}
                                            </td>
                                        ))}
                                    </tr>
                                )
                            })}
                        </tbody>
                    </table>
                </div>
            ))}
        </div>
    )
}

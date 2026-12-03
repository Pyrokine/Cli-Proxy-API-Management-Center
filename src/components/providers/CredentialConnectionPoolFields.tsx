import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { useAuthStore } from '@/stores/useAuthStore'
import { parseGoDuration } from '@/utils/apiKeyPolicy'
import { getConnectionPoolError, readConnectionPool } from '@/utils/credentialConnectionPool'
import { useId } from 'react'
import { useTranslation } from 'react-i18next'

interface ConnectionPoolFieldsProps {
    value?: unknown
    inherited?: unknown
    disabled: boolean
    onChange: (pool: unknown) => void
    className?: string
    keyNumber?: number
}

type PoolError = ReturnType<typeof getConnectionPoolError>
type PoolField = 'enabled' | 'idle-conn-timeout' | 'max-idle-conns-per-host'

const inputValue = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value) : '')
function poolMode(value: unknown, pool: Record<string, unknown> | undefined, invalid: boolean) {
    if (value === undefined) {
        return 'inherit'
    }
    return invalid ? '' : String(pool?.enabled ?? 'default')
}

const withPoolField = (pool: Record<string, unknown> | undefined, field: PoolField, value: unknown) => {
    const next = { ...pool, [field]: value }
    if (value === undefined) {
        delete next[field]
    }
    return next
}

function ConnectionPoolLimits({
    pool,
    defaults,
    disabled,
    error,
    onChange,
}: {
    pool: Record<string, unknown>
    defaults: Record<string, unknown>
    disabled: boolean
    error: PoolError
    onChange: (field: PoolField, nextValue: unknown) => void
}) {
    const { t } = useTranslation()
    const parentTimeout = defaults['idle-conn-timeout']
    const timeoutHint =
        typeof parentTimeout === 'string' && parseGoDuration(parentTimeout) !== null ? parentTimeout : '300s'
    const message = error ? t(error.key, { defaultValue: error.defaultValue }) : undefined
    return (
        <>
            <Input
                label={t('config_management.visual.sections.advanced.pool_idle_timeout')}
                value={inputValue(pool['idle-conn-timeout'])}
                placeholder={timeoutHint}
                error={error?.field === 'timeout' ? message : undefined}
                disabled={disabled}
                onChange={event => onChange('idle-conn-timeout', event.target.value.trim() || undefined)}
            />
            <Input
                label={t('config_management.visual.sections.advanced.pool_max_idle_conns')}
                value={inputValue(pool['max-idle-conns-per-host'])}
                placeholder={inputValue(defaults['max-idle-conns-per-host']) || '2'}
                error={error?.field === 'maxIdle' ? message : undefined}
                disabled={disabled}
                onChange={event => {
                    const raw = event.target.value.trim()
                    const count = /^[+-]?\d+$/.test(raw) ? Number(raw) : NaN
                    onChange('max-idle-conns-per-host', Number.isSafeInteger(count) ? count : raw || undefined)
                }}
            />
            <div className="hint">
                {t('ai_providers.connection_pool_hint', {
                    defaultValue:
                        'Leave fields blank to use their defaults. A value of 0 or less in either field disables ' +
                        'connection reuse.',
                })}
            </div>
        </>
    )
}

export function CredentialConnectionPoolFields({
    value,
    inherited,
    disabled,
    onChange,
    className,
    keyNumber,
}: ConnectionPoolFieldsProps) {
    const available = useAuthStore(state => state.serverFeatures.credential_connection_pool === true)
    const { t } = useTranslation()
    const id = useId()
    if (!available) {
        return null
    }
    const pool = readConnectionPool(value)
    const defaults = readConnectionPool(inherited) ?? {}
    const title = t('ai_providers.connection_pool_title', { defaultValue: 'Connection pool' })
    const label = keyNumber === undefined ? title : `${title} · ${t('common.api_key')} ${keyNumber}`
    const error = getConnectionPoolError(value)
    const invalidMode = error?.field === 'mode'
    const updateField = (field: PoolField, nextValue: unknown) => {
        if (!disabled) {
            onChange(withPoolField(pool, field, nextValue))
        }
    }

    return (
        <fieldset className={['form-group', className].filter(Boolean).join(' ')} disabled={disabled}>
            <legend>{label}</legend>
            <Select
                id={id}
                ariaLabel={label}
                disabled={disabled}
                placeholder={t('common.error')}
                ariaDescribedBy={invalidMode ? `${id}-error` : undefined}
                ariaInvalid={invalidMode}
                value={poolMode(value, pool, invalidMode)}
                options={[
                    { value: 'inherit', label: t('auth_files.cooling_inherit') },
                    {
                        value: 'default',
                        label: t('ai_providers.connection_pool_auto', {
                            defaultValue: 'Override ({{state}} by default)',
                            state: t(defaults.enabled === false ? 'common.disabled' : 'common.enabled'),
                        }),
                    },
                    { value: 'true', label: t('common.enabled') },
                    { value: 'false', label: t('common.disabled') },
                ]}
                onChange={selected => {
                    if (!disabled && selected === 'inherit') {
                        onChange(undefined)
                    } else if (selected !== 'inherit') {
                        updateField('enabled', selected === 'default' ? undefined : selected === 'true')
                    }
                }}
            />
            {invalidMode && (
                <div id={`${id}-error`} className="error-box" role="status">
                    {t(error.key, { defaultValue: error.defaultValue })}
                </div>
            )}
            {pool && <ConnectionPoolLimits {...{ pool, defaults, disabled, error, onChange: updateField }} />}
        </fieldset>
    )
}

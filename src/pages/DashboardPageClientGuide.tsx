import { RoutingPreview } from '@/components/config/RoutingPreview'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { apiClient } from '@/services/api/client'
import { useNotificationStore } from '@/stores'
import { CPA_API_KEY_PLACEHOLDER, serializeClaudeCodeClientConfig } from '@/utils/claudeCodeConfig'
import { copyToClipboard } from '@/utils/clipboard'
import { normalizeManagementBase } from '@/utils/connection'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import styles from './DashboardPage.module.scss'

const protocols = [
    { value: 'openai', label: 'OpenAI Chat Completions' },
    { value: 'openai-response', label: 'OpenAI Responses' },
    { value: 'claude', label: 'Anthropic Messages · Claude Code' },
    { value: 'gemini', label: 'Gemini generateContent' },
]

function clientExample(address: string, protocol: string, modelName: string) {
    const root = normalizeManagementBase(address)
    if (!root || ['0.0.0.0', '[::]'].includes(new URL(root).hostname)) {
        return null
    }
    const model = modelName.trim() || '<MODEL_ID>'
    if (protocol === 'claude') {
        return { base: root, endpoint: `${root}/v1/messages`, config: serializeClaudeCodeClientConfig(root, model) }
    }
    if (protocol === 'gemini') {
        const name = modelName.trim() ? encodeURIComponent(model.replace(/^models\//, '')) : model
        const endpoint = `${root}/v1beta/models/${name}:generateContent`
        return {
            base: root,
            endpoint,
            config: JSON.stringify(
                { base_url: root, api_version: 'v1beta', api_key: CPA_API_KEY_PLACEHOLDER, model },
                null,
                2
            ),
        }
    }
    const base = `${root}/v1`
    return {
        base,
        endpoint: `${base}/${protocol === 'openai-response' ? 'responses' : 'chat/completions'}`,
        config: JSON.stringify({ base_url: base, api_key: CPA_API_KEY_PLACEHOLDER, model }, null, 2),
    }
}

export function DashboardPageClientGuide({ apiBase }: { apiBase: string }) {
    const { t } = useTranslation()
    const showNotification = useNotificationStore(state => state.showNotification)
    const [address, setAddress] = useState(() => normalizeManagementBase(apiBase))
    const [protocol, setProtocol] = useState(protocols[0].value)
    const [model, setModel] = useState('')
    const protocolId = useId()
    const example = clientExample(address, protocol, model)
    const copy = async (value: string) => {
        const generation = apiClient.getAuthGeneration()
        const copied = await copyToClipboard(value)
        if (generation === apiClient.getAuthGeneration()) {
            showNotification(t(copied ? 'common.copied' : 'notification.copy_failed'), copied ? 'success' : 'error')
        }
    }

    return (
        <details className={styles.clientGuide}>
            <summary>{t('daily_tools.client_guide')}</summary>
            <p>{t('daily_tools.client_address_hint')}</p>
            <div className={styles.clientFields}>
                <Input
                    label={t('daily_tools.client_address')}
                    value={address}
                    onChange={event => setAddress(event.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                    autoCapitalize="none"
                    error={example ? undefined : t('daily_tools.invalid_address')}
                />
                <div className="form-group">
                    <label htmlFor={protocolId}>{t('daily_tools.protocol')}</label>
                    <Select
                        id={protocolId}
                        value={protocol}
                        options={protocols}
                        onChange={setProtocol}
                        ariaLabel={t('daily_tools.protocol')}
                    />
                </div>
                <Input
                    label={t('ai_providers.client_config_model')}
                    value={model}
                    placeholder="<MODEL_ID>"
                    autoComplete="off"
                    spellCheck={false}
                    onChange={event => setModel(event.target.value)}
                />
            </div>
            <div className={styles.clientActions}>
                <Link to="/config?field=apiKeys">{t('dashboard.client_api_keys')}</Link>
                <RoutingPreview model={model.trim()} initialProtocol={protocol} />
            </div>
            {example && (
                <>
                    <div className={styles.clientActions}>
                        <code dir="ltr">{example.base}</code>
                        <Button variant="secondary" size="sm" onClick={() => copy(example.base)}>
                            {t('daily_tools.copy_address')}
                        </Button>
                    </div>
                    <div className={styles.clientActions}>
                        <code dir="ltr">POST {example.endpoint}</code>
                        <Button variant="secondary" size="sm" onClick={() => copy(example.endpoint)}>
                            {t('daily_tools.copy_endpoint')}
                        </Button>
                    </div>
                    <pre dir="ltr">{example.config}</pre>
                    <div className={styles.clientActions}>
                        <span>
                            {t('ai_providers.client_config_key_hint', { placeholder: CPA_API_KEY_PLACEHOLDER })}
                        </span>
                        <Button size="sm" onClick={() => copy(example.config)}>
                            {t('daily_tools.copy_example')}
                        </Button>
                    </div>
                </>
            )}
        </details>
    )
}

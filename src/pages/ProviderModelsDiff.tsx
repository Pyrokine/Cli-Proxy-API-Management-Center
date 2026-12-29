import type { ModelEntry } from '@/components/ui/modelInputListUtils'
import type { ModelInfo } from '@/utils/models'
import { useTranslation } from 'react-i18next'
import styles from './ModelDiscovery.module.scss'

export type ProviderModelsComparison = {
    entries: ModelEntry[]
    normalizeName?: (name: string) => string
}

export function ProviderModelsDiff({
    entries,
    normalizeName = name => name.trim(),
    models,
    added,
}: ProviderModelsComparison & { models: ModelInfo[]; added: Set<string> }) {
    const { t } = useTranslation()
    const listed = new Map(models.map(model => [normalizeName(model.name), model]))
    const absent: string[] = []
    const retiring: string[] = []
    for (const entry of entries) {
        const name = normalizeName(entry.name)
        if (name) {
            const model = listed.get(name)
            const alias = entry.alias.trim()
            const label = alias ? `${name} (${alias})` : name
            if (model?.retirementDate) {
                retiring.push(`${label} · ${model.retirementDate}`)
            } else if (!model) {
                absent.push(label)
            }
        }
    }
    const additions = models
        .filter(model => added.has(model.name))
        .map(model => {
            const label = model.alias ? `${model.name} (${model.alias})` : model.name
            if (model.retirementDate) {
                retiring.push(`${label} · ${model.retirementDate}`)
            }
            return model.supportedEfforts?.length ? `${label} · ${model.supportedEfforts.join(', ')}` : label
        })
    return (
        <div className={styles.hint}>
            {[
                { title: t('channels_tools.added'), rows: additions },
                { title: t('channels_tools.absent'), rows: absent },
                { title: t('channels_tools.retiring'), rows: retiring },
            ].map(
                ({ title, rows }) =>
                    rows.length > 0 && (
                        <details key={title}>
                            <summary>
                                {title} ({rows.length})
                            </summary>
                            {rows.map((row, index) => (
                                <div key={index}>{row}</div>
                            ))}
                        </details>
                    )
            )}
        </div>
    )
}

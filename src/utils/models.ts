/**
 * 模型工具函数
 * 迁移自基线 utils/models.js
 */

import { getModelProvider, sortModelProviders } from './modelTree'

export interface ModelInfo {
    name: string
    alias?: string
    displayName?: string
    description?: string
    provider?: 'copilot'
}

const MODEL_CATEGORIES = [
    { id: 'gpt', label: 'GPT' },
    { id: 'copilot', label: 'GitHub Copilot' },
    { id: 'claude', label: 'Claude' },
    { id: 'gemini', label: 'Gemini' },
    { id: 'meta', label: 'Muse' },
    { id: 'kimi', label: 'Kimi' },
    { id: 'qwen', label: 'Qwen' },
    { id: 'glm', label: 'GLM' },
    { id: 'grok', label: 'Grok' },
    { id: 'deepseek', label: 'DeepSeek' },
    { id: 'minimax', label: 'MiniMax' },
    { id: 'xiaomi', label: 'Xiaomi' },
    { id: 'stepfun', label: 'StepFun' },
]

type Translator = (key: string, opts: { defaultValue: string }) => string

/** Returns the localized label for a category id, falling back to the English brand label. */
function localizeCategoryLabel(id: string, fallback: string, t?: Translator): string {
    if (!t) {
        return fallback
    }
    return t(id === 'copilot' ? 'auth_login.copilot_oauth_title' : `models.category_${id}`, { defaultValue: fallback })
}

const providerCategoryId = (provider: string) => provider.toLowerCase().replace(/\s+/g, '-')

const matchCategory = (text: string) => {
    const provider = getModelProvider(text)
    const categoryId = providerCategoryId(provider)
    return MODEL_CATEGORIES.some(category => category.id === categoryId) ? categoryId : null
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value)

export function readModelListEntries(payload: unknown): unknown[] | null {
    if (Array.isArray(payload)) {
        return payload
    }
    if (isRecord(payload)) {
        if (Array.isArray(payload.data)) {
            return payload.data
        }
        if (Array.isArray(payload.models)) {
            return payload.models
        }
    }
    return null
}

export function readModelName(entry: Record<string, unknown>): unknown {
    const { id, name, model, value } = entry
    return [id, name, model, value].find(Boolean)
}

export function normalizeModelList(payload: unknown, { dedupe = false, runtime = false } = {}): ModelInfo[] {
    const toModel = (entry: unknown): ModelInfo | null => {
        if (typeof entry === 'string') {
            return { name: entry }
        }
        if (!isRecord(entry)) {
            return null
        }
        const name = readModelName(entry)
        if (!name) {
            return null
        }

        const alias = entry.alias
        const displayName = entry.display_name || entry.displayName
        const description = entry.description || entry.note || entry.comment
        const model: ModelInfo = { name: String(name) }
        if (runtime && entry.type === 'copilot' && entry.owned_by === 'copilot') {
            model.provider = 'copilot'
        }
        if (alias && alias !== name) {
            model.alias = String(alias)
        }
        if (typeof displayName === 'string' && displayName && displayName !== name) {
            model.displayName = displayName
        }
        if (description) {
            model.description = String(description)
        }
        return model
    }

    const entries = readModelListEntries(payload) ?? []
    const normalized = entries.map(toModel).filter(model => model !== null)
    if (!dedupe) {
        return normalized
    }

    const seen = new Set<string>()
    return normalized.filter(model => {
        const key = model?.name || ''
        if (!key || seen.has(key)) {
            return false
        }
        seen.add(key)
        return true
    })
}

/**
 * Returns the localized label for the "Other" model category.
 * Uses i18n `t()` with key `models.category_other`, falling back to "Other".
 */
export function getLocalizedOtherLabel(t: Translator): string {
    return t('models.category_other', { defaultValue: 'Other' })
}

interface ModelGroup {
    id: string
    label: string
    items: ModelInfo[]
}

export function classifyModels(
    models: ModelInfo[] = [],
    { otherLabel = 'Other', t }: { otherLabel?: string; t?: Translator } = {}
): ModelGroup[] {
    const groups: ModelGroup[] = MODEL_CATEGORIES.map(category => ({
        id: category.id,
        label: localizeCategoryLabel(category.id, category.label, t),
        items: [],
    }))

    const otherGroup: ModelGroup = { id: 'other', label: otherLabel, items: [] }

    models.forEach(model => {
        const name = (model?.name || '').toString()
        const matchedId = model.provider ?? matchCategory(name) ?? matchCategory(model.alias || model.displayName || '')
        const target = matchedId ? groups.find(group => group.id === matchedId) : null

        if (target) {
            target.items.push(model)
        } else {
            otherGroup.items.push(model)
        }
    })

    const populatedGroups = groups
        .filter(group => group.items.length > 0)
        .sort((left, right) => sortModelProviders(left.label, right.label))
    if (otherGroup.items.length) {
        populatedGroups.push(otherGroup)
    }

    for (const group of populatedGroups) {
        group.items.sort((a, b) => (a.name || '').localeCompare(b.name || ''))
    }

    return populatedGroups
}

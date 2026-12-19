export type ModelTreeNode = {
    id: string
    label: string
    provider: string
    kind: 'provider' | 'group' | 'model'
    children?: ModelTreeNode[]
}

type ModelMetadata = {
    provider: string
    generation: string
    family: string
}

const modelProviderOrder = [
    'GPT',
    'Claude',
    'Gemini',
    'Meta',
    'Kimi',
    'Qwen',
    'GLM',
    'Grok',
    'DeepSeek',
    'MiniMax',
    'Xiaomi',
    'StepFun',
    'Other',
]

const providerChannels: Record<string, string[]> = {
    GPT: ['codex', 'openai'],
    Claude: ['claude'],
    Gemini: ['gemini-cli', 'vertex', 'aistudio', 'antigravity'],
    Meta: ['meta'],
    Kimi: ['kimi', 'kimi-ai', 'iflow'],
    Qwen: ['qwen', 'iflow'],
    GLM: ['glm', 'iflow'],
    Grok: ['xai'],
    DeepSeek: ['deepseek', 'iflow'],
    MiniMax: ['minimax', 'iflow'],
    Xiaomi: ['xiaomi'],
    StepFun: ['stepfun'],
    Other: [],
}

function titleCase(value: string): string {
    return value
        .split(/[-_\s]+/)
        .filter(Boolean)
        .map(part => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
        .join(' ')
}

export function getModelProvider(model: string): string {
    const lower = model.toLowerCase()
    if (lower.startsWith('codex-') || /gpt|openai|\bo\d+/.test(lower)) {
        return 'GPT'
    }
    if (lower.includes('claude')) {
        return 'Claude'
    }
    if (lower.includes('gemini') || lower.startsWith('imagen-') || /\bgai\b/i.test(lower)) {
        return 'Gemini'
    }
    if (/\bmuse(?:[-/\s]|$)/i.test(lower)) {
        return 'Meta'
    }
    if (lower.includes('kimi')) {
        return 'Kimi'
    }
    if (lower.includes('qwen') || lower === 'coder-model' || lower === 'vision-model') {
        return 'Qwen'
    }
    if (lower.includes('glm') || lower.includes('chatglm')) {
        return 'GLM'
    }
    if (lower.includes('grok')) {
        return 'Grok'
    }
    if (lower.includes('deepseek')) {
        return 'DeepSeek'
    }
    if (lower.includes('minimax') || lower.includes('abab')) {
        return 'MiniMax'
    }
    if (/xiaomi|\bmimo\b|小米/i.test(lower)) {
        return 'Xiaomi'
    }
    if (/stepfun|\bstep[-_.]?(?:\d|r1|audio|1o|tts|asr|router)|阶跃|階躍/i.test(lower)) {
        return 'StepFun'
    }
    return 'Other'
}

function claudeGeneration(lower: string): string | null {
    const direct = lower.match(/^claude-(?:opus|sonnet|haiku|fable)-(?<version>.+)$/)
    if (direct?.groups?.version) {
        const parts = direct.groups.version.split('-').filter(part => /^\d+$/.test(part))
        if (parts.length > 0) {
            const version = parts.length > 1 && parts[1].length <= 2 ? `${parts[0]}.${parts[1]}` : parts[0]
            return `Claude ${version}`
        }
    }
    const legacy = lower.match(/^claude-(?<major>\d+)-(?<minor>\d+)-(?:opus|sonnet|haiku|fable)/)
    if (legacy?.groups) {
        return `Claude ${legacy.groups.major}.${legacy.groups.minor}`
    }
    return null
}

function claudeFamily(lower: string): string | null {
    if (lower.includes('opus')) {
        return 'Opus'
    }
    if (lower.includes('sonnet')) {
        return 'Sonnet'
    }
    if (lower.includes('haiku')) {
        return 'Haiku'
    }
    if (lower.includes('fable')) {
        return 'Fable'
    }
    return null
}

function gptGeneration(lower: string): string | null {
    if (lower.startsWith('gpt-image-')) {
        return 'GPT Image'
    }
    if (lower.startsWith('gpt-oss-')) {
        return 'GPT OSS'
    }
    if (lower.startsWith('codex-')) {
        return 'Codex Tools'
    }
    const gpt = lower.match(/^gpt-(?<version>\d+(?:\.\d+)?)/)
    if (gpt?.groups?.version) {
        return `GPT-${gpt.groups.version}`
    }
    if (/^o\d/.test(lower)) {
        return 'OpenAI o-series'
    }
    return null
}

function gptFamily(lower: string): string | null {
    const gpt = lower.match(/^gpt-(?<version>\d+(?:\.\d+)?)/)
    if (lower.startsWith('gpt-image-')) {
        return 'GPT Image'
    }
    if (lower.startsWith('gpt-oss-')) {
        return 'GPT OSS'
    }
    if (gpt?.groups?.version) {
        return lower.includes('mini') ? `GPT-${gpt.groups.version} Mini` : `GPT-${gpt.groups.version}`
    }
    if (lower.startsWith('codex-')) {
        return 'Codex Tools'
    }
    if (/^o\d/.test(lower)) {
        return 'Reasoning'
    }
    return null
}

function geminiGeneration(lower: string): string | null {
    const gemini = lower.match(/^gemini-(?<version>\d+(?:\.\d+)?)/)
    if (gemini?.groups?.version) {
        return `Gemini ${gemini.groups.version}`
    }
    const imagen = lower.match(/^imagen-(?<version>\d+(?:\.\d+)?)/)
    if (imagen?.groups?.version) {
        return `Imagen ${imagen.groups.version}`
    }
    if (lower.includes('latest')) {
        return 'Gemini latest'
    }
    if (lower.startsWith('gemini-')) {
        return 'Gemini Other'
    }
    return null
}

function geminiFamily(lower: string): string | null {
    if (lower.includes('flash')) {
        return 'Flash'
    }
    if (lower.includes('pro')) {
        return 'Pro'
    }
    if (lower.startsWith('imagen-')) {
        return 'Image'
    }
    return null
}

function qwenGeneration(lower: string): string | null {
    const qwen = lower.match(/^qwen(?<version>\d+(?:\.\d+)?)/)
    if (qwen?.groups?.version) {
        return `Qwen ${qwen.groups.version}`
    }
    if (lower === 'coder-model') {
        return 'Qwen Coder'
    }
    if (lower === 'vision-model') {
        return 'Qwen Vision'
    }
    return null
}

function qwenFamily(lower: string): string | null {
    if (lower.includes('coder') || lower === 'coder-model') {
        return 'Coder'
    }
    if (lower.includes('vl') || lower === 'vision-model') {
        return 'Vision'
    }
    if (lower.includes('max')) {
        return 'Max'
    }
    return null
}

export function getModelMetadata(model: string): ModelMetadata {
    const lower = model.toLowerCase()
    const provider = getModelProvider(model)

    if (provider === 'Claude') {
        return {
            provider,
            generation: claudeGeneration(lower) ?? 'Claude',
            family: claudeFamily(lower) ?? 'Claude',
        }
    }
    if (provider === 'GPT') {
        return {
            provider,
            generation: gptGeneration(lower) ?? 'GPT',
            family: gptFamily(lower) ?? 'GPT',
        }
    }
    if (provider === 'Gemini') {
        return {
            provider,
            generation: geminiGeneration(lower) ?? 'Gemini',
            family: geminiFamily(lower) ?? 'Gemini',
        }
    }
    if (provider === 'Qwen') {
        return {
            provider,
            generation: qwenGeneration(lower) ?? 'Qwen',
            family: qwenFamily(lower) ?? 'Qwen',
        }
    }
    if (provider === 'DeepSeek') {
        if (lower.startsWith('deepseek-r1')) {
            return { provider, generation: 'DeepSeek R1', family: 'R1' }
        }
        const version = lower.match(/^deepseek-v(?<version>\d+(?:\.\d+)?)/)?.groups?.version
        return {
            provider,
            generation: version ? `DeepSeek V${version}` : 'DeepSeek',
            family: version ? `V${version}` : 'DeepSeek',
        }
    }
    if (provider === 'Grok') {
        if (lower.startsWith('grok-imagine-image')) {
            return { provider, generation: 'Grok Imagine', family: 'Image' }
        }
        if (lower.startsWith('grok-imagine-video')) {
            return { provider, generation: 'Grok Imagine', family: 'Video' }
        }
        const generation = lower.match(/^grok-(?<version>\d+(?:\.\d+)?)/)?.groups?.version
        return {
            provider,
            generation: generation ? `Grok ${generation}` : 'Grok',
            family: generation ? `Grok ${generation}` : 'Grok',
        }
    }
    if (provider === 'Kimi') {
        const version = lower.match(/^kimi-k(?<version>\d+(?:\.\d+)?)/)?.groups?.version
        return {
            provider,
            generation: version ? `Kimi K${version}` : 'Kimi',
            family: version ? `K${version}` : 'Kimi',
        }
    }
    if (provider === 'GLM') {
        const major = lower.match(/^(?:chat)?glm-(?<major>\d+)/)?.groups?.major
        const group = major ? `GLM ${major}` : 'GLM'
        return { provider, generation: group, family: group }
    }
    if (provider === 'MiniMax') {
        const version = lower.match(/(?:^|-)m(?<version>\d+(?:\.\d+)?)/)?.groups?.version
        return {
            provider,
            generation: 'MiniMax',
            family: version ? `M${version}` : 'MiniMax',
        }
    }

    return { provider, generation: provider, family: provider === 'Other' ? titleCase(model) || 'Other' : provider }
}

function catalogModelName(label: string): string {
    return label
        .trim()
        .toLowerCase()
        .replace(/^.*\//, '')
        .replace(/[\s_]+/g, '-')
        .replace(/^openai(?:-|$)/, '')
}

const dashedCatalogVersion = /^(?<prefix>gpt-|gemini-|grok-|deepseek-v)(?<major>\d{1,2})-(?<minor>\d{1,2})(?=-|\[|$)/

function catalogModelMetadata(name: string): ModelMetadata {
    const metadata = getModelMetadata(name.replace(dashedCatalogVersion, '$<prefix>$<major>.$<minor>'))
    if (metadata.provider === 'Claude') {
        const version = name.match(/^claude-(?:[a-z]+-)?(?<version>\d{1,2}(?:[.-]\d{1,2})?)(?=-|\[|$)/)?.groups?.version
        return { ...metadata, generation: version ? `Claude ${version.replace('-', '.')}` : 'Claude' }
    }
    if (metadata.provider === 'DeepSeek' || metadata.provider === 'MiniMax') {
        return { ...metadata, generation: metadata.family }
    }
    return metadata
}

export function getCatalogModelGrouping(entry: {
    name: string
    display_name?: string
    provider?: string
    group?: string
    channel?: string
    runtime_only?: boolean
}): { provider: string; group: string } {
    const name = catalogModelName(entry.name)
    const byName = catalogModelMetadata(name)
    const byDisplayName = catalogModelMetadata(catalogModelName(entry.display_name ?? ''))
    const {
        provider: inferredProvider,
        generation,
        family,
    } = (byName.generation === byName.provider || byName.generation === `${byName.provider} Other`) &&
    (byName.provider === 'Other' || byName.provider === byDisplayName.provider)
        ? byDisplayName
        : byName
    const storedProvider = entry.provider?.trim() ?? ''
    const configuredProvider =
        modelProviderOrder.find(item => item.toLowerCase() === storedProvider.toLowerCase()) ?? storedProvider
    // A runtime-only provider can be derived solely from the protocol channel.
    const knownRuntimeProvider = entry.runtime_only && modelProviderOrder.includes(configuredProvider)
    const provider =
        inferredProvider !== 'Other' ? inferredProvider : knownRuntimeProvider ? 'Other' : configuredProvider || 'Other'
    const storedGroup = entry.group?.trim() ?? ''
    const groupKey = storedGroup.toLowerCase()
    const groupProvider = (configuredProvider || provider).toLowerCase()
    const gptVersion =
        provider === 'GPT' ? groupKey.match(/^gpt[- ](?<version>\d+(?:\.\d+)?)$/)?.groups?.version : undefined
    const claudeFamilyGroup =
        (inferredProvider === 'Claude' && groupKey === family.toLowerCase()) ||
        (groupProvider === 'claude' && groupKey === claudeFamily(name)?.toLowerCase())
    const dashedMajor = name.match(dashedCatalogVersion)?.groups?.major
    const dashedMajorGroup = dashedMajor
        ? inferredProvider === 'DeepSeek'
            ? `v${dashedMajor}`
            : `${inferredProvider.toLowerCase()} ${dashedMajor}`
        : undefined

    if (
        storedGroup &&
        groupKey !== provider.toLowerCase() &&
        groupKey !== groupProvider &&
        groupKey !== `${groupProvider} other` &&
        !claudeFamilyGroup &&
        !(gptVersion && generation.startsWith(`GPT-${gptVersion}.`)) &&
        groupKey !== dashedMajorGroup
    ) {
        return { provider, group: gptVersion ? `GPT-${gptVersion}` : storedGroup }
    }

    const group =
        generation !== inferredProvider ? generation : provider === 'Other' ? 'Other Models' : `${provider} Other`
    return { provider, group }
}

export function getModelProviderChannels(provider: string): string[] {
    return providerChannels[provider] ?? []
}

export function sortModelProviders(left: string, right: string): number {
    const leftIndex = modelProviderOrder.indexOf(left)
    const rightIndex = modelProviderOrder.indexOf(right)
    if (leftIndex !== -1 || rightIndex !== -1) {
        return (
            (leftIndex === -1 ? Number.MAX_SAFE_INTEGER : leftIndex) -
            (rightIndex === -1 ? Number.MAX_SAFE_INTEGER : rightIndex)
        )
    }
    return left.localeCompare(right)
}

const modelLabelCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

function generationGroupLabel(provider: string, generation: string, family: string): string {
    const candidates = [generation, family]
    for (const candidate of candidates) {
        const label = candidate.trim()
        if (label && label.toLowerCase() !== provider.toLowerCase()) {
            return label
        }
    }
    return `${provider} Other`
}

function compareModelLabels(firstLabel: string, secondLabel: string): number {
    return modelLabelCollator.compare(firstLabel, secondLabel)
}

export function buildModelTree(
    models: Array<
        | string
        | {
              model: string
              group?: string
              provider?: string
          }
    >
): ModelTreeNode[] {
    const providers = new Map<string, Map<string, string[]>>()
    for (const item of models) {
        const trimmed = (typeof item === 'string' ? item : item.model).trim()
        const customGroup = typeof item === 'string' ? '' : (item.group?.trim() ?? '')
        const customProvider = typeof item === 'string' ? '' : (item.provider?.trim() ?? '')
        if (!trimmed) {
            continue
        }
        const metadata = getModelMetadata(trimmed)
        const provider = customProvider || metadata.provider
        if (!providers.has(provider)) {
            providers.set(provider, new Map())
        }
        const groups = providers.get(provider)!
        const group = customGroup || generationGroupLabel(provider, metadata.generation, metadata.family)
        if (!groups.has(group)) {
            groups.set(group, [])
        }
        groups.get(group)!.push(trimmed)
    }

    return Array.from(providers.entries())
        .sort(([left], [right]) => sortModelProviders(left, right))
        .map(([provider, groups]) => ({
            id: `provider:${provider}`,
            label: provider,
            provider,
            kind: 'provider' as const,
            children: Array.from(groups.entries())
                .sort(([left], [right]) => compareModelLabels(left, right))
                .map(([group, groupModels]) => ({
                    id: `group:${provider}:${group}`,
                    label: group,
                    provider,
                    kind: 'group' as const,
                    children: groupModels.sort(compareModelLabels).map(model => ({
                        id: model,
                        label: model,
                        provider,
                        kind: 'model' as const,
                    })),
                })),
        }))
}

export function modelLeaves(node: ModelTreeNode): string[] {
    if (node.kind === 'model') {
        return [node.id]
    }
    return (node.children ?? []).flatMap(modelLeaves)
}

export function countModelLeaves(nodes: ModelTreeNode[]): number {
    return nodes.reduce((count, node) => count + modelLeaves(node).length, 0)
}

export function selectionState(node: ModelTreeNode, selected: Set<string>): 'none' | 'partial' | 'all' {
    const leaves = modelLeaves(node)
    if (leaves.length === 0) {
        return 'none'
    }
    const selectedCount = leaves.filter(model => selected.has(model)).length
    if (selectedCount === 0) {
        return 'none'
    }
    return selectedCount === leaves.length ? 'all' : 'partial'
}

export function modelKeyCandidates(model: string): string[] {
    const key = model.trim().toLowerCase()
    if (!key) {
        return []
    }
    const withoutModels = key.startsWith('models/') ? key.slice('models/'.length) : key
    return Array.from(new Set([key, withoutModels, `models/${withoutModels}`]))
}

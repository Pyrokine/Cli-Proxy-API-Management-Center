import {
    currentExcludedModelRulesDraft,
    editExcludedModelRulesDraft,
    formatExcludedModelsText,
    isModelExcludedByRules,
    matchesExcludedModelRule,
    normalizeExcludedModelRules,
    parseExcludedModelsText,
    replaceCustomExcludedModelRules,
    splitExcludedModelRules,
    toggleExcludedModelRule,
} from '@/utils/excludedModels'
import { describe, expect, test } from 'bun:test'

describe('excluded model rules', () => {
    test('normalizes newline input without reordering surviving rules', () => {
        const rules = parseExcludedModelsText(` GPT-5-*
gpt-5-*
 retired-model `)
        expect(rules).toEqual(['GPT-5-*', 'retired-model'])
        expect(parseExcludedModelsText(formatExcludedModelsText(rules))).toEqual(rules)
    })

    test('matches only * as a wildcard and escapes regex punctuation', () => {
        expect(matchesExcludedModelRule('gpt-4.*', 'gpt-4.1-mini')).toBe(true)
        expect(matchesExcludedModelRule('gpt-4.*', 'gpt-4x1-mini')).toBe(false)
        expect(matchesExcludedModelRule('gpt-5', 'gpt-5-mini')).toBe(false)
    })

    test('splits catalog selections from custom and unknown rules', () => {
        expect(
            splitExcludedModelRules(['GPT-5-Codex', 'gpt-5-*', 'retired-model'], ['gpt-5-codex', 'claude-opus'])
        ).toEqual({
            selectedIds: ['gpt-5-codex'],
            wildcardRules: ['gpt-5-*'],
            unknownRules: ['retired-model'],
            customRules: ['gpt-5-*', 'retired-model'],
        })
    })

    test('selection changes preserve custom rules and clear explicit models', () => {
        const rules = normalizeExcludedModelRules(['gpt-5-codex', 'gpt-5-*', 'retired-model'])
        expect(toggleExcludedModelRule(rules, 'GPT-5-CODEX', false)).toEqual(['gpt-5-*', 'retired-model'])
        expect(replaceCustomExcludedModelRules(rules, ['gpt-5-codex'], 'new-*')).toEqual(['gpt-5-codex', 'new-*'])
        expect(isModelExcludedByRules(['gpt-5-*'], 'GPT-5-Mini')).toBe(true)
    })
})

test('keeps raw rule input and its selection baseline across catalog updates', () => {
    const first = editExcludedModelRulesDraft('  retired\n', 'account-a', ['catalog'], ['catalog'], null)
    expect(first.published).toBe('catalog\nretired')
    const editing = currentExcludedModelRulesDraft(first, 'account-a', first.published)
    expect(editing?.text).toBe('  retired\n')

    const next = editExcludedModelRulesDraft(
        'different*\n',
        'account-a',
        parseExcludedModelsText(first.published),
        ['catalog', 'retired'],
        editing
    )
    expect(next.published).toBe('catalog\ndifferent*')
    expect(next.text).toBe('different*\n')
})

test('external rule updates and account changes discard the prior editing baseline', () => {
    const draft = editExcludedModelRulesDraft('temporary\n', 'account-a', ['old'], ['old'], null)
    expect(currentExcludedModelRulesDraft(draft, 'account-b', draft.published)).toBeNull()
    const reset = currentExcludedModelRulesDraft(draft, 'account-a', 'external')
    expect(reset).toBeNull()
    expect(editExcludedModelRulesDraft('actual', 'account-a', ['external'], ['external'], reset).published).toBe(
        'external\nactual'
    )
})

test('commas belong to one model rule and survive formatting, custom editing and wildcard matching', () => {
    expect(parseExcludedModelsText('a,b\nkeep')).toEqual(['a,b', 'keep'])
    expect(parseExcludedModelsText(formatExcludedModelsText(['a,b', 'keep']))).toEqual(['a,b', 'keep'])
    expect(matchesExcludedModelRule('a,b', 'a')).toBe(false)
    expect(matchesExcludedModelRule('a,b', 'a,b')).toBe(true)
    expect(matchesExcludedModelRule('a,b*', 'a,b-suffix')).toBe(true)
    expect(replaceCustomExcludedModelRules(['catalog', 'a,b'], ['catalog'], 'a,b\nunknown')).toEqual([
        'catalog',
        'a,b',
        'unknown',
    ])
})

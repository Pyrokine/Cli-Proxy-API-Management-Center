import { resolveClaudePlanType } from '@/utils/quota/resolvers'
import { describe, expect, test } from 'bun:test'

describe('Claude organization plan', () => {
    test('uses an active Team organization before personal subscription flags', () => {
        expect(
            resolveClaudePlanType({
                account: { has_claude_max: true, has_claude_pro: true },
                organization: {
                    organization_type: 'claude_team',
                    subscription_status: 'active',
                },
            })
        ).toBe('Team')
    })

    test('does not report an inactive Team organization as an active Team subscription', () => {
        expect(
            resolveClaudePlanType({
                account: { has_claude_max: true },
                organization: {
                    organization_type: 'claude_team',
                    subscription_status: 'inactive',
                },
            })
        ).toBe('Max')
    })

    test('uses the reported Max tier and preserves the generic Max for unknown tiers', () => {
        expect(resolveClaudePlanType({ organization: { rate_limit_tier: 'default_claude_max_5x' } })).toBe('Max 5x')
        expect(resolveClaudePlanType({ organization: { rateLimitTier: 'default_claude_max_20x' } })).toBe('Max 20x')
        expect(
            resolveClaudePlanType({
                account: { has_claude_max: true },
                organization: { rate_limit_tier: 'custom_claude_max_20x' },
            })
        ).toBe('Max')
    })

    test('normalizes boolean flags and preserves legacy Team metadata', () => {
        expect(
            resolveClaudePlanType({
                account: { has_claude_max: 'false', has_claude_pro: 'false' },
            })
        ).toBe('Free')
        expect(
            resolveClaudePlanType({
                organization: { organization_type: 'team' },
            })
        ).toBe('Team')
    })
})

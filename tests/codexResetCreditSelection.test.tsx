import { normalizeCodexResetCreditsPayload, selectableCodexResetCredits } from '@/utils/quota/codexResetCredits'
import { expect, test } from 'bun:test'

const future = '2099-01-01T00:00:00Z'
const makeCredit = (id: unknown, expires = future, status = 'available') => ({
    id,
    expires_at: expires,
    status,
    reset_type: 'codex_rate_limits',
})

test('selection requires real unique provider IDs, availability and a future expiry', () => {
    const { credits } = normalizeCodexResetCreditsPayload({
        credits: [
            makeCredit('later', '2099-02-01T00:00:00Z'),
            makeCredit('first', future),
            makeCredit('same-expiry', future),
            makeCredit(' original-id ', future),
            makeCredit(undefined),
            makeCredit(''),
            makeCredit(42),
            makeCredit('past', '2000-01-01T00:00:00Z'),
            makeCredit('invalid', 'not-a-date'),
            makeCredit('used', future, 'consumed'),
            makeCredit('duplicated'),
            makeCredit('duplicated'),
        ],
    })
    const selected = selectableCodexResetCredits(credits)
    expect(selected.map(credit => credit.providerId)).toEqual(['first', 'same-expiry', ' original-id ', 'later'])
    expect(credits.find(credit => credit.id.startsWith('reset-credit-'))?.providerId).toBeUndefined()
    expect(selectableCodexResetCredits(credits, Date.parse('2100-01-01T00:00:00Z'))).toEqual([])
})

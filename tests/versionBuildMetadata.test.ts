import { compareLooseSemver, parseLooseSemver } from '@/utils/looseSemver'
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const transpiler = new Bun.Transpiler({ loader: 'ts' })
const systemSource = readFileSync(new URL('../src/pages/SystemPage.tsx', import.meta.url), 'utf8')
const systemHelpers = systemSource.slice(
    systemSource.indexOf('const compareVersions ='),
    systemSource.indexOf('export function SystemPage()')
)
const { compareVersions } = runInNewContext(`${transpiler.transformSync(systemHelpers)}\n({compareVersions})`, {
    parseLooseSemver,
    compareLooseSemver,
}) as { compareVersions: (latest: string, current: string) => number | null }

describe('release version build metadata', () => {
    test('orders release candidates numerically before stable and augmented builds', () => {
        expect(compareVersions('v8.1.11-rc10+build.1', 'v8.1.11-rc.2+build.9')).toBeGreaterThan(0)
        expect(compareVersions('v8.1.11-rc.10+build.2', 'v8.1.11-rc10+build.1')).toBe(0)
        expect(compareVersions('v8.1.11', 'v8.1.11-rc.10')).toBeGreaterThan(0)
        expect(compareVersions('v8.1.11-sync.20261202', 'v8.1.11-sync.20261201')).toBeGreaterThan(0)
        expect(compareVersions('v8.1.11-sync.20261201', 'v8.1.11-RC10')).toBeGreaterThan(0)
        expect(compareVersions('v8.1.11', 'v8.1.11-sync.20261202')).toBeGreaterThan(0)
        expect(compareVersions('v8.1.11-aug.0', 'v8.1.11')).toBeGreaterThan(0)
        expect(compareVersions('v8.1.11-aug.1', 'v8.1.11-augmented.0')).toBeGreaterThan(0)
        expect(compareVersions('v8.1.11+', 'v8.1.11')).toBeNull()
    })

    test.each([
        ['v1.17.14-aug.2+dirty.8bb826eee218', 'v1.22.2-aug.1'],
        ['v7.2.67-aug.3+dirty.8f1a76e34d62', 'v7.2.127-aug.1'],
        ['v1.17.14-augmented.2+build.20260914', 'v1.22.2-aug.1'],
        ['v7.3.2-sync.20260924+dirty.a97a9b8b7430', 'v7.3.2-aug.1'],
        ['v1.23.1-sync.20260923+dirty.95123dbeb4b1', 'v1.23.1-aug.1'],
    ])('keeps the upgrade direction for %s', (current, target) => {
        const currentParsed = parseLooseSemver(current, 'release')
        const targetParsed = parseLooseSemver(target, 'tag')
        if (!currentParsed || !targetParsed) {
            throw new Error('Release version could not be parsed')
        }
        expect(compareLooseSemver(currentParsed, targetParsed)).toBeLessThan(0)
        expect(compareLooseSemver(targetParsed, currentParsed)).toBeGreaterThan(0)
        expect(compareVersions(target, current)).toBeGreaterThan(0)
    })

    test.each(['dirty.8bb826eee218', 'build.20260914', 'linux-amd64.123'])(
        'ignores %s in release precedence',
        metadata => {
            const plain = 'v1.22.2-aug.1'
            const annotated = `${plain}+${metadata}`
            expect(parseLooseSemver(annotated, 'release')).toEqual(parseLooseSemver(plain, 'tag'))
            expect(parseLooseSemver(annotated, 'tag')).toBeNull()
            expect(compareVersions(plain, annotated)).toBe(0)
            expect(compareVersions(annotated, plain)).toBe(0)
        }
    )

    test.each([
        'dev',
        'master',
        'v1.2.3-aug.3-candidate',
        'v1.2.3-rc.9007199254740992',
        'v1.2.3-sync.foo',
        'v1.2.3-sync.20260924.extra',
        'v1.2.3+',
        'v1.2.3+dirty..hash',
        'v1.2.3+dirty/hash',
    ])('rejects unsupported or malformed history version %s', value => {
        expect(parseLooseSemver(value, 'tag')).toBeNull()
    })
})

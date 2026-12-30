import { translations } from '@/i18n/locales'
import type { Language } from '@/types'
import { compareLooseSemver, parseLooseSemver } from '@/utils/looseSemver'
import { describe, expect, mock, test } from 'bun:test'
import path from 'node:path'
import type { ReactElement } from 'react'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import viteConfig from '../vite.config'
import { sourceCallback, sourceExpression } from './sourceCallbacks'

const minServerVersion = JSON.parse(viteConfig.define!.__COMPAT_MIN_SERVER__) as string

const packageVersion = '{"version":"9.1.2"}'

test.each([
    { scenario: 'explicit VERSION', version: 'v9.8.7', expected: 'v9.8.7', warnings: 0 },
    { scenario: 'Git describe', git: 'v9.7.1-3-gdeadbeef\n', expected: 'v9.7.1-3-gdeadbeef', warnings: 0 },
    { scenario: 'package version', manifest: packageVersion, expected: '9.1.2', warnings: 1 },
    { scenario: 'empty Git output', git: '\n', manifest: packageVersion, expected: '9.1.2', warnings: 1 },
    { scenario: 'placeholder version', manifest: '{"version":"0.0.0"}', expected: 'dev', warnings: 2 },
    { scenario: 'nonstring version', manifest: '{"version":123}', expected: 'dev', warnings: 2 },
    { scenario: 'malformed manifest', manifest: '{', expected: 'dev', warnings: 2 },
    { scenario: 'missing manifest', expected: 'dev', warnings: 2 },
])('resolves panel build metadata from $scenario', ({ version, git, manifest, expected, warnings }) => {
    const execFileSync = mock(() => {
        if (git === undefined) {
            throw new Error('Git fixture unavailable')
        }
        return git
    })
    const readManifest = mock(() => {
        if (manifest === undefined) {
            throw new Error('package fixture unavailable')
        }
        return manifest
    })
    const warn = mock()
    const projectRoot = path.resolve(import.meta.dirname, '..')
    const getVersion = sourceExpression<() => string>(
        '../vite.config.ts',
        node => ts.isFunctionDeclaration(node) && node.name?.text === 'getVersion',
        {
            process: { env: { VERSION: version } },
            execFileSync,
            fs: { readFileSync: readManifest },
            path,
            projectRoot,
            console: { warn },
        }
    )
    expect(getVersion()).toBe(expected)
    expect(execFileSync).toHaveBeenCalledTimes(version ? 0 : 1)
    if (!version) {
        expect(execFileSync).toHaveBeenCalledWith(
            'git',
            ['describe', '--tags'],
            expect.objectContaining({ cwd: projectRoot })
        )
    }
    expect(readManifest).toHaveBeenCalledTimes(warnings > 0 ? 1 : 0)
    expect(warn).toHaveBeenCalledTimes(warnings)
    if (warnings === 2) {
        expect(warn).toHaveBeenLastCalledWith(expect.stringContaining('using dev'))
    }
})

interface Mismatch {
    reason: 'server_too_old' | 'panel_too_old'
    panelVersion: string
    serverVersion: string
    minServerVersion: string
    minPanelVersion: string
}

function bannerHarness({
    panelVersion = 'v1.29.9-aug.2',
    serverVersion = 'v8.1.38-aug.3',
    minPanelVersion = 'v1.29.9-aug.1',
    locale = 'en' as Language,
    dismissed = false,
} = {}) {
    const file = 'components/common/VersionCompatBanner.tsx'
    const detectMismatch = sourceCallback<(panel: string, server: string, minPanel: string) => Mismatch | null>(
        file,
        'detectMismatch',
        {
            parseLooseSemver,
            compareLooseSemver,
            __COMPAT_MIN_SERVER__: minServerVersion,
        }
    )
    const dictionary: Partial<Record<string, Record<string, unknown>>> = translations[locale]
    const t = (key: string, values: Record<string, unknown> = {}) => {
        const [group, entry] = key.split('.')
        return String(dictionary[group]?.[entry] ?? values.defaultValue ?? key).replace(
            /\{\{(?<field>\w+)}}/g,
            (_match, field: string) => String(values[field] ?? '')
        )
    }
    const component = sourceCallback<() => ReactElement | null>(file, 'VersionCompatBanner', {
        React: { createElement },
        useTranslation: () => ({ t }),
        useAuthStore: () => ({ serverVersion, serverMinPanelVersion: minPanelVersion }),
        useState: () => [dismissed, () => undefined],
        detectMismatch,
        __APP_VERSION__: panelVersion,
        styles: new Proxy({}, { get: (_object, key) => String(key) }),
    })
    return {
        markup: renderToStaticMarkup(createElement(component)),
        mismatch: detectMismatch(panelVersion, serverVersion, minPanelVersion),
        t,
    }
}

describe('version compatibility', () => {
    test('compares augmented versions after their semantic base version', () => {
        expect(parseLooseSemver('v7.2.67-aug.1')).toEqual([7, 2, 67, 1])
        expect(parseLooseSemver('v7.2.67-augmented.2')).toEqual([7, 2, 67, 2])
        expect(compareLooseSemver([7, 2, 67, null], [7, 2, 67, 0])).toBeLessThan(0)
        expect(compareLooseSemver([7, 2, 67, 2], [7, 2, 67, 1])).toBeGreaterThan(0)
        expect(compareLooseSemver([7, 2, 68, null], [7, 2, 67, 9])).toBeGreaterThan(0)
    })

    test('treats development and unknown versions as unavailable', () => {
        expect(parseLooseSemver('dev')).toBeNull()
        expect(parseLooseSemver('unknown')).toBeNull()
        expect(parseLooseSemver('-')).toBeNull()
    })

    test('requires the backend that confirms usage filters and reports pricing coverage by group', () => {
        expect(minServerVersion).toBe('8.1.38-aug.3')
        expect(compareLooseSemver([8, 1, 38, null], [8, 1, 38, 1])).toBeLessThan(0)
        expect(parseLooseSemver('v8.1.38-aug.1-candidate')).toEqual([8, 1, 38, 1])
        for (const serverVersion of ['v8.1.38-aug.1', 'v8.1.38-aug.2']) {
            expect(bannerHarness({ serverVersion }).mismatch?.reason).toBe('server_too_old')
        }
    })

    test.each(['en', 'zh-CN', 'zh-TW', 'ru'] as const)(
        'renders the backend-upgrade warning from the actual component in %s',
        locale => {
            const view = bannerHarness({ serverVersion: 'v8.1.31-aug.2', locale })
            expect(view.mismatch).toEqual({
                reason: 'server_too_old',
                panelVersion: '1.29.9-aug.2',
                serverVersion: '8.1.31-aug.2',
                minServerVersion: '8.1.38-aug.3',
                minPanelVersion: '1.29.9-aug.1',
            })
            expect(view.markup).toContain('role="alert"')
            const message = view.t('compat.server_too_old', {
                panel: '1.29.9-aug.2',
                server: '8.1.31-aug.2',
                min: '8.1.38-aug.3',
            })
            expect(view.markup).toContain(
                renderToStaticMarkup(createElement('span', { className: 'message' }, message))
            )
        }
    )

    test.each(['en', 'zh-CN', 'zh-TW', 'ru'] as const)(
        'renders the panel-upgrade warning from the actual component in %s',
        locale => {
            const view = bannerHarness({ panelVersion: 'v1.29.8-aug.3', minPanelVersion: 'v1.29.9-aug.1', locale })
            expect(view.mismatch).toEqual({
                reason: 'panel_too_old',
                panelVersion: '1.29.8-aug.3',
                serverVersion: '8.1.38-aug.3',
                minServerVersion: '8.1.38-aug.3',
                minPanelVersion: '1.29.9-aug.1',
            })
            expect(view.markup).toContain('role="alert"')
            const message = view.t('compat.panel_too_old', {
                panel: '1.29.8-aug.3',
                server: '8.1.38-aug.3',
                min: '1.29.9-aug.1',
            })
            expect(view.markup).toContain(
                renderToStaticMarkup(createElement('span', { className: 'message' }, message))
            )
        }
    )

    test.each([
        {},
        { panelVersion: 'v1.29.9-aug.1' },
        { serverVersion: 'v8.1.38-aug.4' },
        { panelVersion: 'dev', serverVersion: 'unknown', minPanelVersion: '' },
    ])('keeps compatible or unavailable version data without an alert: %j', options => {
        const view = bannerHarness(options)
        expect(view.mismatch).toBeNull()
        expect(view.markup).toBe('')
    })

    test('keeps a dismissed mismatch hidden', () => {
        const view = bannerHarness({ serverVersion: 'v8.1.31-aug.2', dismissed: true })
        expect(view.mismatch?.reason).toBe('server_too_old')
        expect(view.markup).toBe('')
    })
})

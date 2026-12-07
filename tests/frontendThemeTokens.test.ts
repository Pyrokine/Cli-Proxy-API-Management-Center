import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { compile } from 'sass'

const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8')

test('shared dropdown focus and selection follow the current primary token', () => {
    for (const component of ['Select', 'MultiSelect']) {
        const source = read(`components/ui/${component}.module.scss`)
        expect(source).toContain('@include dropdown-trigger')
        expect(source).toContain('@include dropdown-option-active')
        const css = compile(new URL(`../src/components/ui/${component}.module.scss`, import.meta.url).pathname).css
        expect(css).toContain('var(--primary-color) 18%')
        expect(css).toContain('var(--primary-color) 50%')
        expect(css).toContain('var(--primary-color) 10%')
    }
})

test('shared error and danger controls consume inherited theme tokens without changing the palette', () => {
    const css = compile(new URL('../src/styles/components.scss', import.meta.url).pathname).css
    expect(css).toMatch(/\.btn\.btn-danger\s*\{[^}]*background-color: var\(--danger-color\)/)
    expect(css).toMatch(/\.error-box\s*\{[^}]*background: var\(--failure-badge-bg\)/)
    expect(css).toMatch(/\.error-box\s*\{[^}]*color: var\(--failure-badge-text\)/)
    const themes = read('styles/themes.scss')
    for (const token of [
        'primary-color',
        'danger-color',
        'failure-badge-bg',
        'failure-badge-text',
        'failure-badge-border',
    ]) {
        expect(themes).toContain(`--${token}:`)
    }
    expect(themes).toContain("[data-theme='white']")
    expect(themes).toContain("[data-theme='dark']")
})

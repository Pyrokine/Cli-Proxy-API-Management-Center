import { expect, mock, test } from 'bun:test'
import { compile } from 'sass'
import { contrast, minimumTextContrast } from './fixtures/contrast'
import { sourceCallback } from './sourceCallbacks'

const file = 'components/layout/MainLayout.tsx'
const css = (name: string) => compile(new URL(`../src/styles/${name}.scss`, import.meta.url).pathname).css

test('14px primary buttons and navigation text meet 4.5:1 in each theme, including hover, focus and selection', () => {
    const themes = css('themes')
    const components = css('components')
    const layout = css('layout')
    const tokens = (selector: string) =>
        Object.fromEntries(
            Array.from(
                themes
                    .split(`${selector} {`)[1]
                    .split('}')[0]
                    .matchAll(/--(?<token>[\w-]+):\s*(?<value>#[\da-fA-F]{6});/g),
                match => [match.groups!.token, match.groups!.value]
            )
        )
    expect(components).toMatch(/\.btn\.btn-primary\s*\{[^}]*color: var\(--primary-contrast/)
    expect(components).toMatch(/\.btn\.btn-primary:hover[^}]*var\(--primary-hover\)/)
    expect(components).toMatch(/\.btn\.btn-primary:active[^}]*var\(--primary-active\)/)
    expect(components).toMatch(/\.btn:focus-visible\s*\{[^}]*outline: 2px solid var\(--text-primary\)/)
    expect(layout).toMatch(/\.nav-badge\s*\{[^}]*color: var\(--text-primary\)/)
    expect(layout).toMatch(/\.nav-item\.active\s*\{[^}]*color: var\(--text-primary\)/)
    expect(layout).toMatch(/\.language-menu-option\.active\s*\{[^}]*color: var\(--text-primary\)/)
    for (const theme of [':root', '[data-theme=white]', '[data-theme=dark]']) {
        const colors = { ...tokens(':root'), ...tokens(theme) }
        for (const [text, background] of [
            ['primary-contrast', 'primary-color'],
            ['primary-contrast', 'primary-hover'],
            ['primary-contrast', 'primary-active'],
            ['text-primary', 'bg-primary'],
            ['text-primary', 'bg-secondary'],
            ['text-primary', 'bg-tertiary'],
        ]) {
            expect(contrast(colors[text], colors[background]), `${theme} ${text}/${background}`).toBeGreaterThanOrEqual(
                minimumTextContrast
            )
        }
    }
})

test.each(['theme', 'language'])(
    '%s menu moves focus, wraps arrows, dismisses outside and returns focus on Escape',
    menu => {
        let focused = -1
        const items = [0, 1, 2].map(index => ({
            focus: () => {
                focused = index
            },
            getAttribute: () => String(index === 1),
        }))
        const trigger = { focus: mock() }
        const container = {
            querySelectorAll: () => items,
            querySelector: () => trigger,
            contains: (target: (typeof items)[number]) => items.includes(target),
        }
        type Listener = (event: { target: unknown; key?: string; preventDefault?: () => void }) => void
        const listeners = new Map<string, Listener>()
        const setMenu = mock()
        const cleanup = sourceCallback<() => () => void>(
            file,
            'useEffect',
            {
                menu,
                setMenu,
                languageMenuRef: { current: container },
                themeMenuRef: { current: container },
                document: {
                    addEventListener: (event: string, listener: Listener) => listeners.set(event, listener),
                    removeEventListener: (event: string) => listeners.delete(event),
                },
            },
            'menuitemradio'
        )()
        const press = (key: string) =>
            listeners.get('keydown')!({ key, target: items[focused], preventDefault: mock() })
        expect(focused).toBe(1)
        press('End')
        expect(focused).toBe(2)
        press('ArrowDown')
        expect(focused).toBe(0)
        press('ArrowLeft')
        expect(focused).toBe(2)
        press('Home')
        expect(focused).toBe(0)
        press('Escape')
        expect(setMenu).toHaveBeenCalledWith(null)
        expect(trigger.focus).toHaveBeenCalledTimes(1)
        setMenu.mockClear()
        listeners.get('focusin')!({ target: {} })
        expect(setMenu).toHaveBeenCalledWith(null)
        cleanup()
        expect(listeners.size).toBe(0)
    }
)

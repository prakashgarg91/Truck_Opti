import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import TyrePositionPicker from './TyrePositionPicker'

// Issue #134: the diagram picker on its own: layouts, taken positions, keyboard and the typed fallback.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | null = null
let container: HTMLElement | null = null

function Harness({ initial, occupied }: { initial: string; occupied: Record<string, string> }) {
    const [value, setValue] = useState(initial)
    return createElement('div', null,
        createElement('p', { id: 'pos-label' }, 'Position'),
        createElement(TyrePositionPicker, { id: 'pos', labelId: 'pos-label', value, onChange: setValue, occupied }),
    )
}

async function mount(initial = '', occupied: Record<string, string> = { FL: 'TY-1' }) {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root!.render(createElement(Harness, { initial, occupied })))
}

afterEach(async () => {
    if (root) await act(async () => root!.unmount())
    root = null
    container?.remove()
    container = null
})

const q = (sel: string) => (container as HTMLElement).querySelector(sel) as HTMLElement | null
const buttonByText = (t: string) => Array.from((container as HTMLElement).querySelectorAll('button')).find((b) => b.textContent === t) as HTMLButtonElement
const click = (el: Element | null) => act(async () => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
const key = (el: Element, k: string) => act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })) })

describe('TyrePositionPicker', () => {
    it('names the diagram from the visible label and makes one free tyre the tab stop', async () => {
        await mount()
        const group = q('#pos')!
        expect(group.getAttribute('role')).toBe('radiogroup')
        expect(group.getAttribute('aria-labelledby')).toBe('pos-label')
        const tabStops = Array.from(group.querySelectorAll('button[tabindex="0"]'))
        expect(tabStops.map((b) => b.getAttribute('data-code'))).toEqual(['FR'])
        expect((q('button[data-code="FL"]') as HTMLButtonElement).disabled).toBe(true)
    })

    it('moves with the arrow keys, skipping taken positions', async () => {
        await mount('FR')
        const fr = q('button[data-code="FR"]')!
        fr.focus()
        await key(fr, 'ArrowRight')
        expect(document.activeElement?.getAttribute('data-code')).toBe('R1LO')
        expect(q('button[data-code="R1LO"]')?.getAttribute('aria-checked')).toBe('true')
        await key(document.activeElement!, 'ArrowLeft')
        expect(document.activeElement?.getAttribute('data-code')).toBe('FR')
        await key(document.activeElement!, 'ArrowLeft')
        expect(document.activeElement?.getAttribute('data-code')).toBe('SP')
        await key(document.activeElement!, 'Home')
        expect(document.activeElement?.getAttribute('data-code')).toBe('FR')
    })

    it('opens on the layout that fits the fitted tyres and switches layouts', async () => {
        await mount('', { R2LO: 'TY-2' })
        expect(buttonByText('10 wheels').getAttribute('aria-pressed')).toBe('true')
        expect(q('button[data-code="R3RO"]')).toBeNull()
        await click(buttonByText('14 wheels'))
        await click(q('button[data-code="R3RO"]'))
        expect(q('[data-testid="tyre-position-selected"]')?.textContent).toBe('Selected: Rear axle 3, right outer')
    })

    it('clears a picked wheel that a smaller layout does not have', async () => {
        await mount()
        await click(buttonByText('14 wheels'))
        await click(q('button[data-code="R3RO"]'))
        await click(buttonByText('6 wheels'))
        expect(q('button[data-code="R3RO"]')).toBeNull()
        expect(q('[data-testid="tyre-position-selected"]')?.textContent).toBe('No position selected')
        await click(q('button[data-code="R1LO"]'))
        await click(buttonByText('10 wheels'))
        expect(q('button[data-code="R1LO"]')?.getAttribute('aria-checked')).toBe('true')
    })

    it('keeps a typed position and goes back to the diagram on request', async () => {
        await mount('RR2')
        const box = q('#pos') as HTMLInputElement
        expect(box.tagName).toBe('INPUT')
        expect(box.value).toBe('RR2')
        await click(buttonByText('Choose from diagram'))
        expect(q('#pos')?.getAttribute('role')).toBe('radiogroup')
        expect(q('[data-testid="tyre-position-selected"]')?.textContent).toBe('No position selected')
        await click(buttonByText('Other position'))
        expect(q('#pos')?.tagName).toBe('INPUT')
    })
})

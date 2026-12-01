export async function copyToClipboard(text: string): Promise<boolean> {
    try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text)
            return true
        }
    } catch {
        // fallback below
    }

    try {
        if (typeof document === 'undefined') {
            return false
        }
        if (!document.body) {
            return false
        }

        if (typeof document.execCommand !== 'function') {
            return false
        }
        const activeElement = document.activeElement as HTMLElement | null

        const textarea = document.createElement('textarea')
        textarea.value = text
        textarea.setAttribute('readonly', '')
        textarea.style.position = 'fixed'
        textarea.style.opacity = '0'
        textarea.style.pointerEvents = 'none'
        textarea.style.left = '-9999px'
        textarea.style.top = '0'
        textarea.style.width = '1px'
        textarea.style.height = '1px'
        textarea.style.padding = '0'
        textarea.style.border = '0'

        try {
            document.body.appendChild(textarea)
            textarea.focus()
            textarea.select()
            textarea.setSelectionRange(0, textarea.value.length)
            return document.execCommand('copy')
        } finally {
            textarea.remove()
            try {
                activeElement?.focus?.()
            } catch {
                // 焦点恢复失败时仍返回实际的复制结果
            }
        }
    } catch {
        return false
    }
}

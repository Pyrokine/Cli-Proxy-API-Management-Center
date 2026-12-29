export const minimumTextContrast = 4.5

function luminance(hex: string) {
    const rgb = [1, 3, 5].map(index => {
        const value = parseInt(hex.slice(index, index + 2), 16) / 255
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]
}

export function contrast(foreground: string, background: string) {
    const a = luminance(foreground)
    const b = luminance(background)
    const offset = 0.05
    return (Math.max(a, b) + offset) / (Math.min(a, b) + offset)
}

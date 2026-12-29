import type { ChangeSet } from '@codemirror/state'
import { parseAllDocuments, Parser } from 'yaml'

export type ConfigYamlEncoding = 'utf-8' | 'utf-8-bom' | 'utf-16le' | 'utf-16be'

function detectEncoding(bytes: Uint8Array): ConfigYamlEncoding {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) {
        return 'utf-16le'
    }
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
        return 'utf-16be'
    }
    return bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 'utf-8-bom' : 'utf-8'
}

export function decodeConfigYamlBytes(data: ArrayBuffer | Uint8Array): {
    content: string
    encoding: ConfigYamlEncoding
} {
    const bytes = ArrayBuffer.isView(data) ? data : new Uint8Array(data)
    const encoding = detectEncoding(bytes)
    return {
        content: new TextDecoder(encoding === 'utf-8-bom' ? 'utf-8' : encoding, {
            fatal: true,
            ignoreBOM: true,
        }).decode(bytes),
        encoding,
    }
}

export function encodeConfigYamlBytes(content: string, encoding: ConfigYamlEncoding = 'utf-8'): Uint8Array {
    if (/[\uD800-\uDFFF]/u.test(content)) {
        throw new Error('Configuration contains an unpaired Unicode surrogate')
    }
    const source = encoding !== 'utf-8' && !content.startsWith('\uFEFF') ? '\uFEFF' + content : content
    if (encoding === 'utf-8' || encoding === 'utf-8-bom') {
        return new TextEncoder().encode(source)
    }
    const bytes = new Uint8Array(source.length * Uint16Array.BYTES_PER_ELEMENT)
    const view = new DataView(bytes.buffer)
    const littleEndian = encoding === 'utf-16le'
    for (let index = 0; index < source.length; index++) {
        view.setUint16(index * Uint16Array.BYTES_PER_ELEMENT, source.charCodeAt(index), littleEndian)
    }
    return bytes
}

export const configYamlParseText = (source: string): string => source.replace(/\r(?!\n)/g, '\n')

export function splitConfigYamlStream(source: string): { active: string; suffix: string } {
    let firstDocument = false
    for (const token of new Parser().parse(configYamlParseText(source))) {
        if (token.type === 'document') {
            if (firstDocument) {
                return { active: source.slice(0, token.offset), suffix: source.slice(token.offset) }
            }
            firstDocument = true
        } else if (firstDocument && (token.type === 'doc-end' || token.type === 'directive')) {
            return { active: source.slice(0, token.offset), suffix: source.slice(token.offset) }
        }
    }
    return { active: source, suffix: '' }
}

export const activeConfigYaml = (source: string): string => configYamlParseText(splitConfigYamlStream(source).active)

export function validateConfigYamlStream(source: string): void {
    for (const document of parseAllDocuments(configYamlParseText(source), { merge: true, intAsBigInt: true })) {
        if (document.errors.length) {
            throw new Error(document.errors[0].message)
        }
        document.toJS({ maxAliasCount: 100 })
    }
}

export function joinConfigYamlStream(active: string, suffix: string): string {
    return (
        active + (suffix && active && !/[\r\n]$/.test(active) ? (active.match(/\r\n|\r|\n/)?.[0] ?? '\n') : '') + suffix
    )
}

export function mergeConfigYamlSuffix(draft: string, baseline: string, latest: string): string {
    const local = splitConfigYamlStream(draft)
    const original = splitConfigYamlStream(baseline)
    const server = splitConfigYamlStream(latest)
    if (local.suffix === original.suffix) {
        return joinConfigYamlStream(local.active, server.suffix)
    }
    if (server.suffix !== original.suffix && local.suffix !== server.suffix) {
        throw new Error('Archived YAML changed on the server; reload configuration before editing it')
    }
    return draft
}

export function applyConfigSourceChanges(source: string, changes: Pick<ChangeSet, 'iterChanges'>): string {
    let rawOffset = 0
    let editorOffset = 0
    const rawPosition = (position: number) => {
        while (editorOffset < position && rawOffset < source.length) {
            if (source[rawOffset] === '\r' && source[rawOffset + 1] === '\n') {
                rawOffset++
            }
            rawOffset++
            editorOffset++
        }
        return rawOffset
    }
    const lineEnding = source.match(/\r\n|\r|\n/)?.[0] ?? '\n'
    let result = ''
    let cursor = 0
    changes.iterChanges((from, to, _fromB, _toB, inserted) => {
        const start = rawPosition(from)
        result += source.slice(cursor, start) + inserted.toString().replace(/\n/g, lineEnding)
        cursor = rawPosition(to)
    })
    return result + source.slice(cursor)
}

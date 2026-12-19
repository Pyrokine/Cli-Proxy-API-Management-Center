import { decodeVisualConfigYaml, encodeVisualConfigYaml } from '@/hooks/visualConfigCodec'
import { yamlConfigField } from '@/hooks/visualConfigFields'
import { ConfigEditorRevisionState } from '@/pages/configEditorRevision'
import { findYamlFieldRange } from '@/pages/configYamlSearch'
import { apiClient } from '@/services/api/client'
import { configFileApi } from '@/services/api/configFile'
import {
    applyConfigSourceChanges,
    configYamlParseText,
    decodeConfigYamlBytes,
    encodeConfigYamlBytes,
    joinConfigYamlStream,
    mergeConfigYamlSuffix,
    splitConfigYamlStream,
    validateConfigYamlStream,
} from '@/utils/configYaml'
import { EditorState } from '@codemirror/state'
import { expect, spyOn, test } from 'bun:test'

const archived = '... # end\r\n# retained archive\r---\rarchived: [1, 2]\r\n---\nlast: 中文\n'

test('stream boundary comes from YAML tokens and preserves the entire archived suffix', () => {
    const active = '﻿---\r\ndebug: false\rtext: |\n  ---\r\n  ...\nquoted: "---"\n'
    const stream = active + archived
    expect(splitConfigYamlStream(stream)).toEqual({ active, suffix: archived })
    expect(joinConfigYamlStream(active, archived)).toBe(stream)
    expect(splitConfigYamlStream('debug: true\n---\nnext: 1\n')).toEqual({
        active: 'debug: true\n',
        suffix: '---\nnext: 1\n',
    })
    validateConfigYamlStream(stream)
    expect(() => validateConfigYamlStream(active + '...\n---\ninvalid: [')).toThrow()
})

test('UTF-8 and UTF-16 BOM files round trip without rewriting bytes or big integers', () => {
    for (const encoding of ['utf-8', 'utf-16le', 'utf-16be'] as const) {
        for (const bom of encoding === 'utf-8' ? ['', '﻿'] : ['﻿']) {
            const source = bom + 'exact: 9223372036854775807\r\nlabel: 中文 😀\n' + archived
            const bytes = encodeConfigYamlBytes(source, encoding)
            const decoded = decodeConfigYamlBytes(bytes)
            expect(decoded).toEqual({ content: source, encoding: encoding === 'utf-8' && bom ? 'utf-8-bom' : encoding })
            expect(encodeConfigYamlBytes(decoded.content, decoded.encoding)).toEqual(bytes)
        }
    }
    for (const encoding of ['utf-8', 'utf-16le', 'utf-16be'] as const) {
        expect(() => encodeConfigYamlBytes('invalid: \uD800', encoding)).toThrow('unpaired Unicode surrogate')
    }
    for (const bytes of [
        new Uint8Array([0xc0, 0xaf]),
        new Uint8Array([0xff, 0xfe, 0x41]),
        new Uint8Array([0xfe, 0xff, 0xd8, 0x00]),
    ]) {
        expect(() => decodeConfigYamlBytes(bytes)).toThrow()
    }
})

test('source changes keep all unedited mixed line endings, BOM, archive and trailing-newline state', () => {
    const source = '﻿debug: false\r\nport: 8317\rnote: 中文😀\n' + archived
    const state = EditorState.create({ doc: source })
    const start = state.doc.toString().indexOf('false')
    const transaction = state.update({ changes: { from: start, to: start + 5, insert: 'true' } })
    const edited = applyConfigSourceChanges(source, transaction.changes)
    expect(edited).toBe(source.replace('false', 'true'))
    const next = transaction.state.update({
        changes: [
            { from: 1, to: 1, insert: '# new\n' },
            { from: transaction.state.doc.length, insert: 'tail: yes' },
        ],
    })
    expect(applyConfigSourceChanges(edited, next.changes)).toBe(
        edited.slice(0, 1) + '# new\r\n' + edited.slice(1) + 'tail: yes'
    )
    const singleLine = 'debug: false'
    const noNewline = EditorState.create({ doc: singleLine })
    expect(
        applyConfigSourceChanges(singleLine, noNewline.update({ changes: { from: 7, to: 12, insert: 'true' } }).changes)
    ).toBe('debug: true')
})

test('unedited archives adopt the latest server suffix and competing archive edits require reload', () => {
    const original = 'debug: false\n' + archived
    const draft = original.replace('false', 'true')
    const latest = original.replace('last: 中文', 'last: latest')
    expect(mergeConfigYamlSuffix(draft, original, latest)).toBe(latest.replace('false', 'true'))
    const editedArchive = draft.replace('last: 中文', 'last: edited')
    expect(mergeConfigYamlSuffix(editedArchive, original, original)).toBe(editedArchive)
    expect(() => mergeConfigYamlSuffix(editedArchive, original, latest)).toThrow('Archived YAML changed')
    expect(configYamlParseText('a\rb\r\nc\n')).toBe('a\nb\r\nc\n')
})

test('archive expansion limits are checked before a full configuration write', () => {
    const source =
        'debug: true\n---\na: &a [a,a,a,a,a,a,a,a,a,a]\n' +
        'b: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a,*a]\n' +
        'c: [*b,*b,*b,*b,*b,*b,*b,*b,*b,*b]\n'
    expect(() => validateConfigYamlStream(source)).toThrow()
})

test('production visual codec changes only the active document and source revisions merge the latest archive', () => {
    const source = '\uFEFFdebug: false\r\nexact: 9223372036854775807\r\n' + archived
    const decoded = decodeVisualConfigYaml(source)
    const edited = encodeVisualConfigYaml(
        source,
        { ...decoded.values, debug: true },
        decoded.values,
        decoded.apiKeysStorage,
        source
    )
    expect(splitConfigYamlStream(edited).suffix).toBe(archived)
    expect(edited.startsWith('\uFEFF')).toBe(true)
    expect(edited).toContain('9223372036854775807')
    const state = new ConfigEditorRevisionState()
    state.resetSource(source)
    const editor = EditorState.create({ doc: source })
    const at = editor.doc.toString().indexOf('false')
    const update = editor.update({ changes: { from: at, to: at + 5, insert: 'true' } })
    expect(state.editSource(update.state.doc.toString(), update.changes)).toBe(true)
    expect(state.sourceYaml).toBe(source.replace('false', 'true'))
    const latest = source.replace('last: 中文', 'last: latest')
    expect(state.buildSaveDraft(latest, 'source', value => value)).toBe(latest.replace('false', 'true'))
    const range = findYamlFieldRange(source, yamlConfigField('debug')!)
    expect(editor.doc.sliceString(range.from, range.to)).toBe('debug')
})

test('full config API reads, validates and saves original encoded bytes under the full-file ETag', async () => {
    for (const encoding of ['utf-8', 'utf-16le', 'utf-16be'] as const) {
        const source = '\uFEFFdebug: true\r\nlabel: 中文 😀\n' + archived
        const bytes = encodeConfigYamlBytes(source, encoding)
        const get = spyOn(apiClient, 'getRaw').mockResolvedValue({
            data: bytes.buffer,
            headers: { etag: '"raw-bytes"' },
        } as never)
        const validate = spyOn(apiClient, 'post').mockResolvedValue({ valid: true, errors: [], warnings: [] })
        const put = spyOn(apiClient, 'put').mockResolvedValue({})
        try {
            const snapshot = await configFileApi.fetchConfigYaml()
            expect(snapshot).toEqual({
                content: source,
                encoding: encoding === 'utf-8' ? 'utf-8-bom' : encoding,
                etag: '"raw-bytes"',
            })
            expect(get.mock.calls[0]?.[1]).toHaveProperty('responseType', 'arraybuffer')
            await configFileApi.validateConfigYaml(source, source, snapshot.encoding)
            await configFileApi.saveConfigYaml(source, snapshot.etag, snapshot.encoding)
            expect(validate.mock.calls[0]?.[1]).toEqual(bytes)
            expect(put.mock.calls[0]?.[1]).toEqual(bytes)
            expect(put.mock.calls[0]?.[2]?.headers?.['If-Match']).toBe('"raw-bytes"')
            await expect(
                configFileApi.saveConfigYaml(source + '---\ninvalid: [', snapshot.etag, encoding)
            ).rejects.toThrow()
            expect(put).toHaveBeenCalledTimes(1)
        } finally {
            get.mockRestore()
            validate.mockRestore()
            put.mockRestore()
        }
    }
})

test('visual scalar edits preserve untouched mixed line endings and archived bytes in every encoding', () => {
    const source = '﻿debug: false\r\nport: 8317\rlabel: 中文\n... # boundary\r\n---\rarchive: keep\n'
    const decoded = decodeVisualConfigYaml(source)
    const edited = encodeVisualConfigYaml(
        source,
        { ...decoded.values, debug: true },
        decoded.values,
        decoded.apiKeysStorage,
        source
    )
    expect(edited).toBe(source.replace('false', 'true'))
    for (const encoding of ['utf-8-bom', 'utf-16le', 'utf-16be'] as const) {
        expect(encodeConfigYamlBytes(edited, encoding)).toEqual(
            encodeConfigYamlBytes(source.replace('false', 'true'), encoding)
        )
    }
})

test('visual changes leave unrelated field formatting and the original final-newline state intact', () => {
    for (const ending of ['', '\n']) {
        const source = 'debug: false\r\nport:   8317\rlabel: 中文\nunknown: {  nested: [ 1,  2 ] }' + ending
        const loaded = decodeVisualConfigYaml(source)
        const output = encodeVisualConfigYaml(
            source,
            { ...loaded.values, debug: true },
            loaded.values,
            loaded.apiKeysStorage,
            source
        )
        expect(output).toBe(source.replace('false', 'true'))
    }
    const source = 'port:   8317'
    const loaded = decodeVisualConfigYaml(source)
    const output = encodeVisualConfigYaml(
        source,
        { ...loaded.values, debug: true },
        loaded.values,
        loaded.apiKeysStorage,
        source
    )
    expect(output).toContain('port:   8317')
    expect(decodeVisualConfigYaml(output).values.debug).toBe(true)
})

for (const source of [
    'routing:\r\n  strategy:   round-robin\r  session-affinity: false\n  session-affinity-ttl:   "1h"\r\n' +
        'unknown: {  x: [ 1,  2 ] }',
    'routing: { strategy:   round-robin, session-affinity: false, session-affinity-ttl: "1h" }\r\n' +
        'unknown: {  x: [ 1,  2 ] }\r',
    'routing:   {  strategy:   round-robin, session-affinity:   false, session-affinity-ttl:   "1h"  }',
    '﻿%YAML 1.2\r\n---\rrouting:\n   strategy:   round-robin\r\n' +
        '   session-affinity: false   # retained\r   session-affinity-ttl:   "1h"\n' +
        '... # end\r\n---\rarchived: keep\n',
]) {
    test('nested scalar edits preserve every unchanged block/flow sibling and parent separator', () => {
        const loaded = decodeVisualConfigYaml(source)
        const output = encodeVisualConfigYaml(
            source,
            { ...loaded.values, routingSessionAffinity: true },
            loaded.values,
            loaded.apiKeysStorage,
            source
        )
        const expected = source.replace(/session-affinity:(?<spacing> +)false/, 'session-affinity:$<spacing>true')
        expect(output).toBe(expected)
        for (const encoding of ['utf-8-bom', 'utf-16le', 'utf-16be'] as const) {
            expect(encodeConfigYamlBytes(output, encoding)).toEqual(encodeConfigYamlBytes(expected, encoding))
        }
    })
}

test('a whole-source replacement retains the snapshot BOM and encoding at the byte boundary', () => {
    for (const encoding of ['utf-8-bom', 'utf-16le', 'utf-16be'] as const) {
        const original = encodeConfigYamlBytes('\uFEFFdebug: false\n', encoding)
        const snapshot = decodeConfigYamlBytes(original)
        const edited = encodeConfigYamlBytes('debug: true\n', snapshot.encoding)
        expect(decodeConfigYamlBytes(edited)).toEqual({ content: '\uFEFFdebug: true\n', encoding })
    }
})

test('full-file archived documents remain separate from single-document field snippets', () => {
    const source = 'debug: false\n' + archived
    const loaded = decodeVisualConfigYaml(source)
    const value = { ...loaded.values, oauthModelAliasText: 'codex: [{name: source, alias: public}]\n---\nclaude: []\n' }
    expect(() => encodeVisualConfigYaml(source, value, loaded.values, loaded.apiKeysStorage, source)).toThrow()
    const shared = decodeVisualConfigYaml(
        'routing: &routing {session-affinity-rebind-on-models: [model-a]}\nother: *routing\n'
    )
    expect(shared.values.yamlFields['routing.session-affinity-rebind-on-models']?.shared).toBe(true)
})

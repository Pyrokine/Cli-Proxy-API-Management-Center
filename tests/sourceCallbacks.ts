import { readFileSync } from 'node:fs'
import ts from 'typescript'

function evaluateSource<T>(expression: string, scope: Record<string, unknown>): T {
    const transpiler = new Bun.Transpiler({ loader: 'tsx', tsconfig: { compilerOptions: { jsx: 'react' } } })
    const code = transpiler.transformSync(`return (${expression})`)
    return new Function(...Object.keys(scope), code)(...Object.values(scope)) as T
}

export function sourceCallback<T>(
    file: string,
    name: string,
    scope: Record<string, unknown>,
    effectIndex: number | string = 0
): T {
    const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    let callback: string | undefined
    let effect = 0
    const visit = (node: ts.Node) => {
        if (
            (name === 'useEffect' || name === 'useLayoutEffect') &&
            ts.isCallExpression(node) &&
            node.expression.getText(tree) === name
        ) {
            const body = node.arguments[0]?.getText(tree)
            const matches =
                typeof effectIndex === 'string'
                    ? body?.replace(/\s+/g, '').includes(effectIndex.replace(/\s+/g, ''))
                    : effect === effectIndex
            ++effect
            if (matches) {
                callback = body
            }
        } else if (
            ts.isVariableDeclaration(node) &&
            node.name.getText(tree) === name &&
            node.initializer &&
            ts.isCallExpression(node.initializer)
        ) {
            callback = node.initializer.arguments[0]?.getText(tree)
        } else if (
            ts.isPropertyAssignment(node) &&
            node.name.getText(tree) === name &&
            (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
        ) {
            callback = node.initializer.getText(tree)
        } else if (ts.isFunctionDeclaration(node) && node.name?.getText(tree) === name) {
            callback = node.getText(tree).replace(/^export\s+(?:default\s+)?/, '')
        }
        ts.forEachChild(node, visit)
    }
    visit(tree)
    if (!callback) {
        throw new Error(`Missing callback ${file}.${name}`)
    }
    return evaluateSource<T>(callback, scope)
}

export function sourceInitializer<T>(file: string, name: string, scope: Record<string, unknown>): T {
    const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    let initializer: string | undefined
    const visit = (node: ts.Node) => {
        if (
            ts.isVariableDeclaration(node) &&
            node.initializer &&
            (node.name.getText(tree) === name ||
                (ts.isArrayBindingPattern(node.name) &&
                    node.name.elements.some(
                        element => ts.isBindingElement(element) && element.name.getText(tree) === name
                    )))
        ) {
            initializer = node.initializer.getText(tree)
        }
        ts.forEachChild(node, visit)
    }
    visit(tree)
    if (!initializer) {
        throw new Error(`Missing initializer ${file}.${name}`)
    }
    return evaluateSource<T>(initializer, scope)
}

function findSourceText(file: string, matches: (node: ts.Node, tree: ts.SourceFile) => boolean): string {
    const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    let text: string | undefined
    const visit = (node: ts.Node) => {
        if (text === undefined && matches(node, tree)) {
            text = node.getText(tree)
        }
        ts.forEachChild(node, visit)
    }
    visit(tree)
    if (text === undefined) {
        throw new Error(`Missing matching source node in ${file}`)
    }
    return text
}

export function sourceExpression<T>(
    file: string,
    matches: (node: ts.Node, tree: ts.SourceFile) => boolean,
    scope: Record<string, unknown>
): T {
    return evaluateSource<T>(findSourceText(file, matches), scope)
}

export function runSourceStatement(
    file: string,
    matches: (node: ts.Node, tree: ts.SourceFile) => boolean,
    scope: Record<string, unknown>
): void {
    evaluateSource<() => void>(`() => {\n${findSourceText(file, matches)}\n}`, scope)()
}

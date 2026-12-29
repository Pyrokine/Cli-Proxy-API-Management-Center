import { readFileSync } from 'node:fs'
import ts from 'typescript'

function sourceTree(file: string) {
    const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
    return ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
}

function evaluateSource<T>(expression: string, scope: Record<string, unknown>, declarations = ''): T {
    const transpiler = new Bun.Transpiler({ loader: 'tsx', tsconfig: { compilerOptions: { jsx: 'react' } } })
    const code = transpiler.transformSync(`${declarations}\nreturn (${expression})`)
    return new Function(...Object.keys(scope), code)(...Object.values(scope)) as T
}

export function jsxAttribute(node: ts.Node): ts.JsxAttribute | undefined {
    const expression = node.parent
    if (expression && ts.isJsxExpression(expression) && ts.isJsxAttribute(expression.parent)) {
        return expression.parent
    }
}

function namedCallback(node: ts.Node, name: string, tree: ts.SourceFile, previous?: string): string | undefined {
    if (ts.isFunctionDeclaration(node) && node.name?.getText(tree) === name) {
        return node.getText(tree).replace(/^export\s+(?:default\s+)?/, '')
    }
    if (ts.isVariableDeclaration(node) && node.name.getText(tree) === name) {
        const call = node.initializer
        if (call && ts.isCallExpression(call)) {
            return call.arguments[0]?.getText(tree)
        }
    }
    if (ts.isPropertyAssignment(node) && node.name.getText(tree) === name) {
        const callback = node.initializer
        if (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) {
            return callback.getText(tree)
        }
    }
    return previous
}

export function sourceCallback<T>(
    file: string,
    name: string,
    scope: Record<string, unknown>,
    effectIndex: number | string = 0
): T {
    const tree = sourceTree(file)
    const isEffect = name === 'useEffect' || name === 'useLayoutEffect'
    let callback: string | undefined
    let effect = 0
    const visit = (node: ts.Node) => {
        if (isEffect && ts.isCallExpression(node) && node.expression.getText(tree) === name) {
            const body = node.arguments[0]?.getText(tree)
            const matches =
                typeof effectIndex === 'string'
                    ? body?.replace(/\s+/g, '').includes(effectIndex.replace(/\s+/g, ''))
                    : effect === effectIndex
            ++effect
            if (matches) {
                callback = body
            }
        } else {
            callback = namedCallback(node, name, tree, callback)
        }
        ts.forEachChild(node, visit)
    }
    visit(tree)
    if (!callback) {
        throw new Error(`Missing callback ${file}.${name}`)
    }
    return evaluateSource<T>(callback, scope)
}

function matchesBinding(binding: ts.BindingName, name: string, tree: ts.SourceFile) {
    if (binding.getText(tree) === name) {
        return true
    }
    return (
        ts.isArrayBindingPattern(binding) &&
        binding.elements.some(element => ts.isBindingElement(element) && element.name.getText(tree) === name)
    )
}

export function sourceInitializer<T>(
    file: string,
    name: string,
    scope: Record<string, unknown>,
    includeGlobals = false
): T {
    const tree = sourceTree(file)
    let initializer: string | undefined
    const visit = (node: ts.Node) => {
        if (ts.isVariableDeclaration(node) && node.initializer && matchesBinding(node.name, name, tree)) {
            initializer = node.initializer.getText(tree)
        }
        ts.forEachChild(node, visit)
    }
    visit(tree)
    if (!initializer) {
        throw new Error(`Missing initializer ${file}.${name}`)
    }
    if (!includeGlobals) {
        return evaluateSource<T>(initializer, scope)
    }
    const globals = tree.statements
        .filter(
            node =>
                ts.isVariableStatement(node) ||
                (ts.isFunctionDeclaration(node) && !node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword))
        )
        .map(node => node.getText(tree))
        .join('\n')
    return evaluateSource<T>(initializer, scope, globals)
}

function findSourceText(file: string, matches: (node: ts.Node, tree: ts.SourceFile) => boolean): string {
    const tree = sourceTree(file)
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

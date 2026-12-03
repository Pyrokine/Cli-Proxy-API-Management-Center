type LooseSemver = [number, number, number, number | null, string[]?]

const versionPattern = new RegExp(
    String.raw`^v?(?<major>\d+)\.(?<minor>\d+)(?:\.(?<patch>\d+))?(?:-(?<suffix>[\da-z-]+(?:\.[\da-z-]+)*))?` +
        String.raw`(?<build>\+[\da-z-]+(?:\.[\da-z-]+)*)?$`,
    'i'
)
const releaseSuffixPattern = /^(?:rc\.?(?<rc>\d+)|sync\.\d{8}|(?:aug|augmented)\.\d+|augmented)$/

export function parseLooseSemver(input: string, mode?: 'release' | 'tag' | 'stable'): LooseSemver | null {
    const parts = input.trim().match(versionPattern)?.groups
    if (!parts || (mode === 'tag' && parts.build)) {
        return null
    }
    const suffix = parts.suffix?.toLowerCase() ?? ''
    if (mode === 'stable' && (!parts.patch || (suffix && !/^aug\.\d+$/.test(suffix)))) {
        return null
    }
    if (mode && suffix) {
        const match = suffix.match(releaseSuffixPattern)
        if (!match || (match.groups?.rc && !Number.isSafeInteger(Number(match.groups.rc)))) {
            return null
        }
    }
    const augmented =
        suffix === 'augmented' ? '0' : suffix.match(/^(?:aug|augmented)\.(?<revision>\d+)(?:-|$)/)?.groups?.revision
    const augmentation = augmented === undefined ? null : Number(augmented)
    const core: LooseSemver = [Number(parts.major), Number(parts.minor), Number(parts.patch ?? 0), augmentation]
    if (!core.every(value => value === null || Number.isSafeInteger(value))) {
        return null
    }
    if (suffix && augmentation === null) {
        core.push(suffix.replace(/^rc(?<number>\d+)(?=\.|$)/, 'rc.$<number>').split('.'))
    }
    return core
}

export function compareLooseSemver(a: LooseSemver, b: LooseSemver): number {
    const coreDifference = a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || (a[3] ?? -1) - (b[3] ?? -1)
    if (coreDifference || (!a[4] && !b[4])) {
        return coreDifference
    }
    if (!a[4] || !b[4]) {
        return a[4] ? -1 : 1
    }
    for (const [index, left] of a[4].entries()) {
        const right = b[4][index]
        if (right === undefined) {
            return 1
        }
        if (left === right) {
            continue
        }
        const leftNumeric = /^\d+$/.test(left)
        const rightNumeric = /^\d+$/.test(right)
        if (leftNumeric && rightNumeric) {
            const order = BigInt(left) - BigInt(right)
            if (order === 0n) {
                continue
            }
            return order > 0n ? 1 : -1
        }
        if (leftNumeric !== rightNumeric) {
            return leftNumeric ? -1 : 1
        }
        return left < right ? -1 : 1
    }
    return a[4].length - b[4].length
}

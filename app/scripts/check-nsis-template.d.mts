export function fingerprint(root: string, prefix?: string, normalizeLineEndings?: boolean): Record<string, string>
export function changedFiles(expected: Record<string, string>, actual: Record<string, string>): string[]
export function checkLocalChanges(expected: Record<string, string>, actual: Record<string, string>, reasons: Record<string, string>): number
export function checkTemplate(): number

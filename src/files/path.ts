import { posix } from 'node:path'

export function filePath(value: string): string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.includes('\0') || value.length > 16384 || value.split('/').includes('..')) throw new Error('FILE_INVALID_PATH')
  return posix.normalize(value)
}
export function relativeFilePath(value: string): string {
  if (!value || value.startsWith('/') || value.includes('\\') || value.includes('\0') || value.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('FILE_INVALID_PATH')
  return value
}
export function childFilePath(root: string, relative: string): string { return filePath(posix.join(filePath(root), relativeFilePath(relative))) }
export function assertChild(parent: string, child: string): void {
  if (posix.dirname(filePath(child)) !== filePath(parent)) throw new Error('FILE_INVALID_ENTRY')
}
export function assertNotRoot(path: string): void { if (filePath(path) === '/') throw new Error('FILE_ROOT_PROTECTED') }

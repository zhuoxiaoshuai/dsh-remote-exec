/**
 * 窗口页兼容层：部署环境仍有较旧浏览器时，缺少下列内置方法会让整个 bundle 抛错，
 * 表现为「打开窗口一片空白」。这里只补窗口页实际用到的 API，且仅影响窗口页。
 */

function define(target: object, name: string, value: unknown): void {
  if (typeof (target as Record<string, unknown>)[name] === 'function') return
  Object.defineProperty(target, name, { value, writable: true, configurable: true })
}

/** 幂等安装；重复调用无副作用。 */
export function installWindowCompat(): void {
  define(Object, 'hasOwn', function hasOwn(this: unknown, object: object, key: PropertyKey) {
    return Object.prototype.hasOwnProperty.call(object, key)
  })
  const array = Array.prototype as unknown as Record<string, unknown>
  define(array, 'at', function at(this: unknown[], index: number) {
    const length = this.length
    let position = Math.trunc(index) || 0
    if (position < 0) position += length
    return position < 0 || position >= length ? undefined : this[position]
  })
  define(array, 'findLastIndex', function findLastIndex(this: unknown[], predicate: (value: unknown, index: number, list: unknown[]) => unknown) {
    for (let index = this.length - 1; index >= 0; index -= 1) if (predicate(this[index], index, this)) return index
    return -1
  })
  define(array, 'findLast', function findLast(this: unknown[], predicate: (value: unknown, index: number, list: unknown[]) => unknown) {
    for (let index = this.length - 1; index >= 0; index -= 1) if (predicate(this[index], index, this)) return this[index]
    return undefined
  })
  define(Promise, 'withResolvers', function withResolvers<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void
    let reject!: (reason?: unknown) => void
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
    return { promise, resolve, reject }
  })
  const cryptoApi = globalThis.crypto
  if (cryptoApi && typeof cryptoApi.randomUUID !== 'function' && typeof cryptoApi.getRandomValues === 'function') {
    Object.defineProperty(cryptoApi, 'randomUUID', {
      configurable: true,
      value: (): string => {
        const bytes = cryptoApi.getRandomValues(new Uint8Array(16))
        bytes[6] = (bytes[6] & 0x0f) | 0x40
        bytes[8] = (bytes[8] & 0x3f) | 0x80
        const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
      },
    })
  }
}

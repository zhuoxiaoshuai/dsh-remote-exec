import type { RemoteExecAdapter, RemoteExecConnectOptions, RemoteExecSession, RemoteExecRuntime } from '../adapter.ts'
import type { SourceDefinition } from './source-definitions.ts'
const CAPABILITIES = new Set(['terminal', 'command', 'discovery', 'tunnel', 'files'])
const validKind = (kind: string) => /^[a-z][a-z0-9-]*$/.test(kind)

export interface ProviderTarget {
  serviceId: string
  endpoint: string
  signal: AbortSignal
}

export interface ConnectionProvider {
  kind: string
  apiVersion: 1
  capabilities: readonly ('terminal' | 'command' | 'discovery' | 'tunnel' | 'files')[]
  adapter?: RemoteExecAdapter
  source?: SourceDefinition
  /** Resolve authentication/recovery before opening a new generation. */
  prepare?(target: ProviderTarget): Promise<RemoteExecConnectOptions | undefined>
  connect(endpoint: string, signal?: AbortSignal, options?: RemoteExecConnectOptions): Promise<RemoteExecSession>
  openRuntime?(endpoint: string, signal?: AbortSignal, options?: RemoteExecConnectOptions): Promise<RemoteExecRuntime>
}

/** Registration is explicit; adapters remain a thin compatibility entry. */
export class ProviderRegistry {
  sourceList(): SourceDefinition[] { return [...this.sources.values()] }
  private readonly providers = new Map<string, ConnectionProvider>()
  private readonly sources = new Map<string, SourceDefinition>()
  registerSource(source: SourceDefinition): void {
    if (!validKind(source.kind) || ['hydrate', 'recover', 'snapshot', 'clone', 'supply', 'drop'].some(method => typeof source[method as keyof SourceDefinition] !== 'function')) throw new Error('Invalid source contract')
    if (this.sources.has(source.kind)) throw new Error(`Source already registered: ${source.kind}`)
    this.sources.set(source.kind, source)
  }
  source(kind: string): SourceDefinition | undefined { return this.sources.get(kind) }
  register(provider: ConnectionProvider): void {
    if (!validKind(provider.kind) || provider.apiVersion !== 1 || typeof provider.connect !== 'function' || !Array.isArray(provider.capabilities) || provider.capabilities.some(capability => !CAPABILITIES.has(capability))) throw new Error('Invalid provider contract')
    if (this.providers.has(provider.kind)) throw new Error(`Provider already registered: ${provider.kind}`)
    if (provider.source) {
      if (provider.source.kind !== provider.kind) throw new Error('Provider/source kind mismatch')
      this.registerSource(provider.source)
    }
    this.providers.set(provider.kind, provider)
  }
  adapter(adapter: RemoteExecAdapter, prepare?: ConnectionProvider['prepare']): void {
    if (!validKind(adapter.kind) || typeof adapter.connect !== 'function') throw new Error('Invalid adapter contract')
    const existing = this.providers.get(adapter.kind)
    // An old subclass that overrides connect owns its opening semantics until
    // it explicitly adopts openRuntime as well.
    const prototype = Object.getPrototypeOf(adapter)
    const legacyOverride = (Object.hasOwn(adapter, 'connect') && !Object.hasOwn(adapter, 'openRuntime'))
      || (Object.hasOwn(prototype, 'connect') && !Object.hasOwn(prototype, 'openRuntime'))
    this.providers.set(adapter.kind, {
      kind: adapter.kind, apiVersion: 1,
      capabilities: existing?.capabilities ?? adapter.capabilities ?? ['terminal', 'command'],
      prepare: prepare ?? existing?.prepare,
      adapter,
      source: existing?.source ?? this.sources.get(adapter.kind),
      connect: (endpoint, signal, options) => adapter.connect(endpoint, signal, options),
      ...(adapter.openRuntime && !legacyOverride ? { openRuntime: (endpoint: string, signal?: AbortSignal, options?: RemoteExecConnectOptions) => adapter.openRuntime!(endpoint, signal, options) } : {}),
    })
  }
  get(kind: string): ConnectionProvider | undefined { return this.providers.get(kind) }
  native(kind: string): RemoteExecAdapter | undefined { return this.providers.get(kind)?.adapter }
  list(): Array<{ kind: string; capabilities: ConnectionProvider['capabilities'] }> {
    return [...this.providers.values()].map(provider => ({ kind: provider.kind, capabilities: [...provider.capabilities] }))
  }
}

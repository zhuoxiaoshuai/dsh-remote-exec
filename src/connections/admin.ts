import { randomUUID } from 'node:crypto'
import { isSavedDocker, isSavedDockerEngine, isSavedDockerSsh, isSavedSsh, type SavedConnection, type SavedDocker, type SavedDockerSsh, type SavedSsh, type SavedSshJump } from '../connection-store.ts'
import type { SessionSpec, SessionState } from '../foundation/session-registry.ts'
import type { TreeNode, TreeSnapshot } from '../workspace/connection-tree.ts'
import { assertSshAccount, errorMessage, normalizeSshHost, sameTarget } from './validation.ts'

/**
 * 连接记录的管理面（不连接、不执行、不写运行态之外的字段）。
 *
 * 以前这些成员长在 `service.ts` 里，使它同时是编排枢纽与记录仓库；
 * 现在名册归属仍在 `SessionRegistry`，编排层只保留生命周期与连接流程。
 */
export interface ConnectionAdminPort {
  readonly records: Map<string, SavedConnection>
  readonly states: Map<string, SessionState>
  readonly creating: Set<string>
  readonly names: Map<string, number>
  /** 按记录类型取 provider 的 hydrate 结果（含 spec）；类型不可用时返回 undefined。 */
  hydrate(row: SavedConnection): { spec: SessionSpec } | undefined
  /** 按连接类型走 provider 的持久化编码；无 codec 时原样返回。 */
  encode(row: SavedConnection): SavedConnection
  ensureState(spec: SessionSpec): SessionState
  save(strict?: boolean): void
  warn(message: string): void
  /** 目标变化后的自动重连由编排层执行。 */
  restart(id: string): void
  forgetSecrets(id: string): void
  supplySecrets(row: SavedSsh | SavedDockerSsh, values: Record<string, unknown>): boolean
  tree?: { snapshot(): TreeSnapshot; mutate(action: string, params: Record<string, unknown>): unknown }
}

export class ConnectionAdmin {
  constructor(private readonly port: ConnectionAdminPort) {}

  /**
   * 连接显示名以连接记录为准：树行与终端标签同源。baseName 决定重连/克隆名称，必须一起改。
   * 采用「后写覆盖」：不校验 expectedRevision，也不推进树 revision。
   */
  rename(params: Record<string, unknown>): void {
    const name = typeof params.name === 'string' ? params.name.trim().normalize('NFC') : ''
    if (!name || [...name].length > 80) throw new Error('TREE_INVALID_NAME')
    const row = typeof params.id === 'string' ? this.port.records.get(params.id) : undefined
    if (!row) throw new Error('TREE_NODE_NOT_FOUND')
    this.port.records.set(row.id, { ...row, name, baseName: name })
    const state = this.port.states.get(row.id)
    if (state) state.spec.name = name
    this.port.save()
  }

  /**
   * 克隆一条已保存的连接：复制记录、生成新 id、名称追加「· 副本」，
   * 再插回原连接所在分组的相邻位置。克隆只创建离线记录，不建立会话。
   */
  clone(params: Record<string, unknown>): void {
    const source = typeof params.id === 'string' ? this.port.records.get(params.id) : undefined
    if (!source) throw new Error('TREE_NODE_NOT_FOUND')
    if (!isSavedSsh(source) && !isSavedDocker(source)) throw new Error('TREE_CLONE_UNSUPPORTED: 此连接类型暂不支持克隆')
    const copy = { ...source, id: `${source.type}-${randomUUID()}`, name: this.cloneName(source), baseName: source.baseName || source.name } as SavedConnection
    const hydrated = this.port.hydrate(copy)
    if (!hydrated) throw new Error('TREE_CLONE_UNSUPPORTED: 此连接类型暂不支持克隆')
    this.port.records.set(copy.id, copy)
    this.port.ensureState(hydrated.spec)
    this.port.save()
    this.placeAfter(copy.id, source.id)
  }

  private cloneName(source: SavedConnection): string {
    const base = [...(source.baseName || source.name)].slice(0, 70).join('')
    const stem = `${base} · 副本`
    const taken = new Set([...this.port.records.values()].map(row => row.name))
    if (!taken.has(stem)) return stem
    for (let number = 2; number < 1000; number++) {
      const name = `${stem} ${number}`
      if (!taken.has(name)) return name
    }
    return `${stem} ${randomUUID().slice(0, 4)}`
  }

  /** 把新节点移动到锚点连接的后一个位置；失败时保留在根节点末尾并记录提示。 */
  private placeAfter(serviceId: string, anchorId: string): void {
    const store = this.port.tree
    if (!store) return
    const snapshot = store.snapshot()
    const locate = (nodes: TreeNode[], parentId: string | null): { siblings: TreeNode[]; index: number; parentId: string | null } | undefined => {
      for (let index = 0; index < nodes.length; index++) {
        const node = nodes[index]
        if (node.kind === 'connection' && node.serviceId === anchorId) return { siblings: nodes, index, parentId }
        if (node.kind === 'folder') {
          const found = locate(node.children, node.id)
          if (found) return found
        }
      }
      return undefined
    }
    const found = locate(snapshot.tree.roots, null)
    if (!found) return
    const next = found.siblings[found.index + 1]
    const before = next ? (next.kind === 'folder' ? { kind: 'folder' as const, id: next.id } : { kind: 'connection' as const, serviceId: next.serviceId }) : null
    try {
      store.mutate('move', { nodes: [{ kind: 'connection', serviceId }], parentId: found.parentId, before, expectedRevision: snapshot.tree.revision })
    } catch (error) {
      this.port.warn(`克隆连接已创建，但未能放到原连接旁边：${errorMessage(error)}`)
    }
  }

  /**
   * 更新已保存连接的配置（名称、目标、认证方式）。
   * 目标变化且连接处于 online/connecting 时，保存后异步按新目标重连；
   * offline/error 仍保持“下次连接生效”的语义，改名不触发重连。
   */
  update(params: Record<string, unknown>): void {
    const row = typeof params.id === 'string' ? this.port.records.get(params.id) : undefined
    if (!row) throw new Error('TREE_NODE_NOT_FOUND')
    const name = typeof params.name === 'string' ? params.name.trim().normalize('NFC') : ''
    if (!name || [...name].length > 80) throw new Error('TREE_INVALID_NAME')
    const baseName = name === row.name ? row.baseName : name
    // 覆盖层记录（如 FinOS）的目标由宿主 provider 的持久化编解码器校验，校验失败不写运行态。
    if (!isSavedSsh(row) && !isSavedDocker(row)) {
      const target = params.target && typeof params.target === 'object' && !Array.isArray(params.target)
        ? params.target as Record<string, string>
        : undefined
      // 目标比较只针对目标本身；改名不触发重连。
      const targetChanged = target !== undefined && !sameTarget((row as SavedOverlayRow).target, target)
      const live = this.isLive(row.id)
      const candidate = (target ? { ...row, name, baseName, target } : { ...row, name, baseName }) as SavedConnection
      this.apply(this.port.encode(candidate))
      if (targetChanged && live) this.port.restart(row.id)
      return
    }
    // Docker 记录允许修改目标容器；本机引擎没有 SSH 目标，只更新名称与容器。
    let dockerContainerId: string | undefined
    let dockerContainerName: string | undefined
    let containerIdChanged = false
    if (isSavedDocker(row)) {
      const hasContainerId = params.containerId !== undefined
      const hasContainerName = params.containerName !== undefined
      if (hasContainerId && typeof params.containerId !== 'string') throw new Error('连接配置无效：容器 ID 无效')
      if (hasContainerName && typeof params.containerName !== 'string') throw new Error('连接配置无效：容器名称无效')
      const nextId = hasContainerId ? (params.containerId as string).trim().toLowerCase() : row.containerId
      if (!/^[a-f0-9]{12,64}$/.test(nextId)) throw new Error('连接配置无效：容器 ID 无效')
      const nextName = hasContainerName ? (params.containerName as string).trim() : (nextId === row.containerId ? row.containerName : '')
      if (nextName.length > 255) throw new Error('连接配置无效：容器名称过长')
      dockerContainerId = nextId
      dockerContainerName = nextName
      containerIdChanged = nextId !== row.containerId
      if (isSavedDockerEngine(row)) {
        const live = this.isLive(row.id)
        this.apply({ ...row, name, baseName, containerId: nextId, containerName: nextName })
        // 容器切换只重建会话；仅改名称或容器显示名不打断现有终端。
        if (containerIdChanged && live) this.port.restart(row.id)
        return
      }
    }
    let host: string
    let port: number
    let user: string
    try {
      host = normalizeSshHost(typeof params.host === 'string' && params.host.trim() ? params.host : row.host)
      port = typeof params.port === 'number' ? params.port : row.port
      user = typeof params.user === 'string' && params.user.trim() ? params.user.trim() : row.user
      assertSshAccount(port, user)
    } catch (error) {
      throw new Error(`连接配置无效：${errorMessage(error)}`)
    }
    const requested = params.authKind === 'default' ? undefined : params.authKind
    const authKind = requested === 'password' || requested === 'publickey' || requested === 'keyboard-interactive'
      ? requested
      : params.authKind === undefined ? row.authKind : undefined
    // 'default' 表示沿用默认密钥：原本就是默认密钥时保留解析出的私钥路径，其他来源清空认证残留。
    const identityFile = authKind === 'publickey'
      ? String(params.identityFile ?? (row.authKind === 'publickey' ? row.identityFile : '') ?? '').trim()
      : params.authKind === undefined || (params.authKind === 'default' && row.authKind === undefined) ? row.identityFile : undefined
    if (authKind === 'publickey' && !identityFile) throw new Error('请填写私钥文件路径')
    // 跳板机与主目标同表单：关闭时清空，开启时校验后写回记录。
    const jumpOn = params.jumpEnabled !== false
    const jump = jumpOn && typeof params.jump === 'object' && params.jump ? (() => {
      const input = params.jump as Record<string, unknown>
      try {
        const jumpHost = normalizeSshHost(typeof input.host === 'string' ? input.host : '')
        const jumpPort = typeof input.port === 'number' ? input.port : Number.NaN
        const jumpUser = typeof input.user === 'string' ? input.user.trim() : ''
        assertSshAccount(jumpPort, jumpUser)
        const kind = input.authKind === 'password' || input.authKind === 'publickey' || input.authKind === 'keyboard-interactive' ? input.authKind : undefined
        const key = kind === 'publickey' ? String(input.identityFile ?? '').trim() : undefined
        if (kind === 'publickey' && !key) throw new Error('请填写跳板私钥路径')
        return { host: jumpHost, port: jumpPort, user: jumpUser, authKind: kind, identityFile: key } satisfies SavedSshJump
      } catch (error) {
        throw new Error(`跳板机配置无效：${errorMessage(error)}`)
      }
    })() : undefined
    const jumpChanged = JSON.stringify(jump ?? null) !== JSON.stringify(row.jump ?? null)
    const sshChanged = host !== row.host || port !== row.port || user !== row.user || authKind !== row.authKind || identityFile !== row.identityFile || jumpChanged
    const targetChanged = sshChanged || containerIdChanged
    const live = this.isLive(row.id)
    const nextRow = isSavedDockerSsh(row)
      ? { ...row, name, baseName, host, port, user, authKind, identityFile, jump, passwordAuth: authKind === 'password' ? row.passwordAuth : false, containerId: dockerContainerId ?? row.containerId, containerName: dockerContainerName ?? row.containerName }
      : { ...row, name, baseName, host, port, user, authKind, identityFile, jump, passwordAuth: authKind === 'password' ? row.passwordAuth : false }
    this.apply(nextRow)
    // SSH 目标或凭据方式变化后，旧凭据不再可信；仅切换容器不动 SSH 凭据。
    if (sshChanged) this.port.forgetSecrets(row.id)
    // 表单里新填的口令只更新内存凭据，不回显也不落盘。
    const secret = typeof params.password === 'string' ? params.password : ''
    const jumpSecret = typeof params.jumpCredential === 'string' ? params.jumpCredential : ''
    const hasSecret = secret || jumpSecret || ['passphrase', 'keyboardInteractive', 'jumpPassphrase', 'jumpKeyboardInteractive'].some(key => typeof params[key] === 'string' && params[key])
    const saved = this.port.records.get(row.id)
    if (saved && hasSecret && (isSavedSsh(saved) || isSavedDockerSsh(saved))) {
      this.port.supplySecrets(saved, {
        ...(secret ? { password: secret } : {}), ...(jumpSecret ? { jumpCredential: jumpSecret } : {}),
        ...(typeof params.passphrase === 'string' && params.passphrase ? { passphrase: params.passphrase } : {}),
        ...(typeof params.keyboardInteractive === 'string' && params.keyboardInteractive ? { keyboardInteractive: params.keyboardInteractive } : {}),
        ...(typeof params.jumpPassphrase === 'string' && params.jumpPassphrase ? { jumpPassphrase: params.jumpPassphrase } : {}),
        ...(typeof params.jumpKeyboardInteractive === 'string' && params.jumpKeyboardInteractive ? { jumpKeyboardInteractive: params.jumpKeyboardInteractive } : {}),
      })
      this.port.save()
    }
    // 保存立即成功；重连异步进行，失败由协调器状态/恢复入口暴露。
    if (targetChanged && live) this.port.restart(row.id)
  }

  private isLive(id: string): boolean {
    const status = this.port.states.get(id)?.status
    return status === 'online' || status === 'connecting'
  }

  private apply(row: SavedConnection): void {
    const hydrated = this.port.hydrate(row)
    if (!hydrated) throw new Error('TREE_UNSUPPORTED: 此连接类型暂不支持编辑')
    this.port.records.set(row.id, row)
    const state = this.port.states.get(row.id)
    if (state) {
      const live = state.status === 'online' || state.status === 'connecting'
      state.spec = live
        ? { ...state.spec, name: row.name, baseName: row.baseName }
        : { ...hydrated.spec, adapter: state.spec.adapter ?? hydrated.spec.adapter }
      state.pendingSpec = live ? { ...hydrated.spec, name: row.name, baseName: row.baseName } : undefined
      if (!live) state.activeConnection = undefined
    } else this.port.ensureState(hydrated.spec)
    this.port.save()
  }

  allocateName(key: string, baseName: string): string {
    const number = (this.port.names.get(key) ?? 0) + 1
    this.port.names.set(key, number)
    return number === 1 ? baseName : `${baseName} · ${number}`
  }

  putConnection(row: SavedConnection): void {
    this.port.records.set(row.id, this.port.encode(row))
    this.port.save()
  }
}

/** 覆盖层记录在类型上没有 `target` 声明，编辑时按宽形状读取。 */
type SavedOverlayRow = SavedConnection & { target?: unknown }

import type { SshProfileInput } from '../ssh-profiles.ts'

/** 编辑弹窗需要的连接配置；由 workspace-tree-get 的快照附带返回，不含任何凭据。 */
export interface EditableConnection {
  id: string
  name: string
  type: string
  status?: string
  engine?: boolean
  host?: string
  port?: number
  user?: string
  authKind?: 'password' | 'publickey' | 'keyboard-interactive'
  identityFile?: string
  passwordAuth?: boolean
  jump?: { host?: string; port?: number; user?: string; authKind?: string; identityFile?: string }
  containerId?: string
  containerName?: string
  /** 覆盖层连接（如 FinOS）的可编辑目标；由对应覆盖层面板解释。 */
  target?: Record<string, unknown>
}

/** 把树快照里的配置映射成新建表单的预填值；密码类字段一律留空。 */
export function editInitial(row: EditableConnection): Partial<SshProfileInput> {
  const jump = row.jump
  const jumpAuth = jump?.authKind
  return {
    name: row.name,
    host: row.host,
    port: row.port,
    user: row.user,
    authKind: row.authKind,
    identityFile: row.identityFile,
    jump: jump?.host && jump.port && jump.user
      ? { host: jump.host, port: jump.port, user: jump.user, authKind: jumpAuth === 'password' || jumpAuth === 'publickey' || jumpAuth === 'keyboard-interactive' ? jumpAuth : undefined, identityFile: jump.identityFile }
      : undefined,
  }
}

function credential(row: Record<string, unknown>, kind: unknown): string {
  const field = kind === 'publickey' ? 'passphrase' : kind === 'keyboard-interactive' ? 'keyboardInteractive' : kind === 'password' ? 'password' : undefined
  return field && typeof row[field] === 'string' ? row[field] as string : ''
}

/** 表单值 → updateConnection 参数；空口令不覆盖已存凭据。 */
export function connectionEditParams(current: EditableConnection, values: Record<string, unknown>): Record<string, unknown> {
  const name = typeof values.name === 'string' && values.name.trim() ? values.name.trim() : current.name
  const docker = current.type === 'docker'
  const addContainer = (params: Record<string, unknown>): Record<string, unknown> => {
    if (!docker) return params
    if (typeof values.containerId === 'string' && values.containerId.trim()) params.containerId = values.containerId.trim()
    if (typeof values.containerName === 'string') params.containerName = values.containerName
    return params
  }
  // 本机 Docker 引擎没有 SSH 目标：只提交名称与容器目标，避免把表单里的空 host/port 写到引擎记录上。
  if (docker && current.engine === true) return addContainer({ id: current.id, name })
  const authKind = typeof values.authKind === 'string' ? values.authKind : 'password'
  const typedCredential = credential(values, authKind)
  const params: Record<string, unknown> = {
    id: current.id,
    name,
    host: values.host,
    port: values.port,
    user: values.user,
    authKind: current.authKind === undefined && authKind === 'password' && !typedCredential ? 'default' : authKind,
  }
  if (authKind === 'publickey' && typeof values.identityFile === 'string') params.identityFile = values.identityFile
  if (typedCredential) params.password = typedCredential
  const jump = values.jump && typeof values.jump === 'object' && !Array.isArray(values.jump) ? values.jump as Record<string, unknown> : undefined
  if (jump) {
    params.jumpEnabled = true
    const jumpKind = typeof jump.authKind === 'string' ? jump.authKind : undefined
    const jumpCredential = credential(jump, jumpKind)
    const normalizedKind = current.jump?.authKind === undefined && jumpKind === 'password' && !jumpCredential ? undefined : jumpKind
    params.jump = { host: jump.host, port: jump.port, user: jump.user, ...(normalizedKind ? { authKind: normalizedKind } : {}), identityFile: jump.identityFile }
    if (jumpCredential) params.jumpCredential = jumpCredential
  } else {
    params.jumpEnabled = false
  }
  return addContainer(params)
}

/** 请求失败文案不得回显表单里的任何凭据（包括跳板机凭据）。 */
export function formSecrets(extra: Record<string, unknown>): string[] {
  const jump = extra.jump
  const row = jump && typeof jump === 'object' && !Array.isArray(jump) ? jump as Record<string, unknown> : undefined
  return [extra.password, extra.jumpCredential, extra.passphrase, extra.keyboardInteractive, row?.password, row?.passphrase, row?.keyboardInteractive]
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
}

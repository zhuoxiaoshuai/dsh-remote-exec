import { randomUUID } from 'node:crypto'
import type { SshTrustChallenge } from './contracts.ts'
import type { SessionState } from './foundation/session-registry.ts'
import type { SshHostTrust } from './ssh-host-trust.ts'
import { normalizeSshHost, trustKey } from './connections/validation.ts'

export interface SshTrustPort {
  readonly states: Map<string, SessionState>
  state(id: string): SessionState
  readonly trust?: SshHostTrust
}

/** 指纹变化时随错误返回的对比信息 enum；与 `protocol.ts` 的线上形状一致。 */
interface ChangedHostKey {
  hop: 'jump' | 'target'
  key: string
  host: string
  port: number
  user: string
}

/**
 * SSH 主机指纹的 pending / challenge / 确认流程。
 *
 * 状态只有两张表：每个 service 的 pending key，以及一次性 challenge。
 * 握手侧写入 pending，表单侧只接受「真实握手写过且未过期」的指纹，避免信任库被写成任意值。
 */
export class SshTrustFlow {
  private readonly pending = new Map<string, string>()
  private readonly challenges = new Map<string, SshTrustChallenge>()

  constructor(private readonly port: SshTrustPort) {}

  /** 握手/失败路径记录本轮待确认的 trust key。 */
  hold(id: string, key: string): void { this.pending.set(id, key) }

  /** 关闭、删除、重连换目标时清掉两张表；pending 没有确认入口就不会再被使用。 */
  forget(id: string): void {
    this.pending.delete(id)
    this.challenges.delete(id)
  }

  pendingFingerprint(id: string): string | undefined {
    const st = this.port.state(id)
    if (!['ssh', 'docker'].includes(st.spec.adapter ?? '') || !this.port.trust || !st.spec.host || !st.spec.user) return undefined
    const key = this.pending.get(id) ?? trustKey(st.spec.host, st.spec.port ?? 22, st.spec.user)
    return this.port.trust.pendingFingerprint(key)
  }

  challenge(id: string): SshTrustChallenge | undefined {
    const st = this.port.states.get(id)
    if (!st || !['ssh', 'docker'].includes(st.spec.adapter ?? '') || st.status !== 'error' || !st.spec.host || !st.spec.user || !this.port.trust) { this.challenges.delete(id); return }
    const key = this.pending.get(id) ?? trustKey(st.spec.host, st.spec.port ?? 22, st.spec.user)
    const fingerprint = this.port.trust.pendingFingerprint(key)
    if (!fingerprint) { this.challenges.delete(id); return }
    const existing = this.challenges.get(id)
    if (existing && existing.generation === st.generation && existing.fingerprint === fingerprint && existing.expiresAt > Date.now()) return { ...existing }
    const targetKey = trustKey(st.spec.host, st.spec.port ?? 22, st.spec.user)
    const challenge: SshTrustChallenge = { challengeId: randomUUID(), serviceId: id, attempt: st.generation, generation: st.generation, fingerprint, hop: key === targetKey ? 'target' : 'jump', expiresAt: Date.now() + 300_000 }
    this.challenges.set(id, challenge)
    return { ...challenge }
  }

  confirm(id: string, fingerprint: string, binding?: Pick<SshTrustChallenge, 'challengeId' | 'attempt' | 'generation'>): void {
    const st = this.port.state(id)
    const trust = this.port.trust
    if (!['ssh', 'docker'].includes(st.spec.adapter ?? '') || !trust || !st.spec.host || !st.spec.user) throw new Error('SSH host trust is unavailable')
    if (binding) {
      const challenge = this.challenges.get(id)
      if (!challenge || challenge.challengeId !== binding.challengeId || challenge.attempt !== binding.attempt || challenge.generation !== binding.generation || st.generation !== challenge.generation || st.status !== 'error' || challenge.fingerprint !== fingerprint || challenge.expiresAt <= Date.now()) throw new Error('HOST_CHALLENGE_STALE: 请重新检查当前 SSH 指纹')
    }
    const key = this.pending.get(id) ?? trustKey(st.spec.host, st.spec.port ?? 22, st.spec.user)
    trust.confirm(key, fingerprint)
    this.pending.delete(id)
    this.challenges.delete(id)
  }

  /**
   * 表单侧显式确认指纹变化后更新已知主机。
   * 只接受当前 pending 的指纹：pending 由真实握手写入，伪造或过期值一律拒绝。
   */
  trustHost(host: string, port: number, user: string, fingerprint: string): void {
    const trust = this.port.trust
    if (!trust) throw new Error('SSH host trust is unavailable')
    const key = trustKey(normalizeSshHost(host), port, user)
    if (trust.pendingFingerprint(key) !== fingerprint) throw new Error('HOST_CHALLENGE_STALE: SSH host confirmation has expired')
    trust.confirm(key, fingerprint)
  }

  changedError(trustKeys: ChangedHostKey[]): Error | undefined {
    const trust = this.port.trust
    for (const item of trustKeys) {
      if (!trust?.isChanged(item.key)) continue
      // 带上新旧指纹和目标身份：表单侧要展示完整对比，并据此发起显式确认。
      const known = trust.trustedFingerprint(item.key)
      const received = trust.pendingFingerprint(item.key)
      return Object.assign(new Error(`HOST_KEY_CHANGED: ${item.hop === 'jump' ? 'Jump' : 'Target'} SSH server fingerprint changed。不要另开终端`), {
        hostKey: { hop: item.hop, host: item.host, port: item.port, user: item.user, known, received },
      })
    }
    return undefined
  }
}

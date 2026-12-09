import ssh2 from 'ssh2'

/**
 * ssh2 的 generateKeyPairSync 自身偶发产出无法解析的键（实测 3000 次约 12 次）。
 * 生成后立即 parseKey 校验，失败则重试，避免把库的随机缺陷暴露成产品测试闪烁。
 */
export function keyPair(type = 'ed25519', options) {
  let failure = 'parseKey 返回空值'
  for (let attempt = 0; attempt < 20; attempt++) {
    const pair = ssh2.utils.generateKeyPairSync(type, options)
    const parsed = ssh2.utils.parseKey(pair.private, options?.passphrase)
    if (parsed && !(parsed instanceof Error)) return pair
    failure = parsed instanceof Error ? parsed.message : 'parseKey 返回空值'
  }
  throw new Error(`无法生成可解析的测试密钥（${type}）：${failure}`)
}

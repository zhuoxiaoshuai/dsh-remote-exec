/** 全半角折叠：终端查找与日志全文搜索共用的匹配规约。 */
export function toHalfWidth(input: string): string {
  let out = ''
  for (const ch of input) {
    const code = ch.codePointAt(0)
    if (code === 0x3000) out += ' '
    else if (code !== undefined && code >= 0xff01 && code <= 0xff5e) out += String.fromCharCode(code - 0xfee0)
    else out += ch
  }
  return out
}

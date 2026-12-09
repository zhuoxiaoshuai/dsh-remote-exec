/** 远端 shell 单引号转义：路径整体作为字面量，避免空格、$、反引号被解释。 */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** 生成「转到命令行」的输入：切到终端后直接执行 cd 并回车。 */
export function terminalCdCommand(path: string): string {
  return `cd ${shellQuote(path)}\n`
}

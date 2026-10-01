# SSH 密码记忆补齐

日期：2026-09-15。源码和构建已更新，未替换现用插件或重启现用 DSH。

## 本次实现

- 保留原 SSH 新建表单的「记住密码」，补填恢复密码页面也提供同一选择，默认关闭。
- AI 新建连接支持 `rememberPassword:true`。已有在线连接可通过 `remote_remember_password` 使用宿主内存中的密码保存，不新增 Shell，不要求用户再次把密码发给 AI。
- 仅成功认证后保存；失败不保存。存储不可用或加密失败返回 passwordSaved=false 和中文原因，不谎报成功。保存的密码不会返回给页面或工具。
- 沿用原 Windows DPAPI 存储及按主机、端口、用户名区分的历史。现有「忘记密码」与「删除记录」继续有效。

## 验证

- 密码、历史桥接、重启恢复与共享终端相关 31 项测试通过：`artifacts/remember-password-targeted.log`。
- 完整构建、类型与 DSH 模块兼容检查通过：`artifacts/remember-password-build.log`。
- 全量检查通过。本轮没有把密码验收和其它无关失败混在一起。
- 真实安装的 Harness 使用临时 profile、本地受控 SSH 服务：首次不保存 → 重启后补填密码并勾选保存 → 再次重启直接在线。全过程没有手工重新添加连接，三次启动各一个 Shell。报告：`../artifacts/harness-startup/run-zy2P2K/report.json`。
- 页面截图：`../artifacts/harness-startup/run-zy2P2K/repair-remember-password.png`。

本轮没有使用真实服务器密码，没有重启用户正在使用的 DSH。AI 工具处理路径经过自动化测试，未调用真实模型验证自然语言选择工具。密码加密数据绑定当前 Windows 账户；更换账户或丢失 DSH 数据目录后需要重新输入。

备份：`G:/ai/DSH/backups/remember-password-20260915-085101`。

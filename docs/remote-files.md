# 统一远程文件组件

本轮实现时间：2026-10-06。SSH、Docker 共用业务服务和客户端组件，FinOS 等待原生文件接口。

## 实现与资源归属

```mermaid
flowchart TD
  UI[统一文件面板] --> Control[现有对话控制通道]
  Control --> Service[FileService]
  UI --> Data[经过宿主信任检查的二进制传输通道]
  Data --> Service
  Service --> Store[OperationStore 操作与逐项回执]
  Service --> Budget[文件调度预算]
  Service --> Handle[FileHandle 能力句柄]
  Handle --> SFTP[SSH SFTP]
  Handle --> Docker[Docker 文件后端]
  Docker --> Engine[本地 Engine 非 PTY exec]
  Docker --> SSH[SSH 非 PTY docker exec]
  Runtime[连接运行时] --> Terminal[一个共享交互终端]
  Runtime --> Handle
  Runtime --> Tunnel[SSH 隧道]
```

`RemoteExecAdapter.openRuntime` 创建连接所有者，`ensureTerminal` 按需打开唯一 PTY，`openFiles` 创建独立文件能力。旧 `connect` 保持兼容；只覆盖旧 `connect` 的适配器继续走旧入口。RemoteExecService 按运行时缓存文件句柄，避免每次浏览重复打开 SFTP 通道。关闭能力不关闭同级能力，显式断开服务统一取消并释放资源。

文件任务的权威 phase/outcome 位于 OperationStore；`fileDetails` 保存逐项结果。内存中的任务结构负责执行上下文和进度，不能覆盖终态或重新派发未知写入。进度不逐块写磁盘，明细按时间节流并在结束时保存。控制事件携带摘要，明细默认每页 200 项。

## 公共接口与扩展步骤

公共类型和 FileService 从插件主入口导出；来源扩展注册仍使用 ProviderRegistry。

| 接口 | 责任 |
| --- | --- |
| FileCapabilities | read/write/mkdir/rename/remove 及可选大小限制 |
| FileEntry | path/name/type/size/mtimeMs/version；version 是来源的不透明标识 |
| FileHandle | list/stat/read/beginWrite/mkdir/rename/remove/close |
| FileWriteStage | write、commit(expectedVersion)、abort；null 要求目标不存在 |
| FileTarget | handle、generation、targetRevision、signal、isCurrent |
| FileServiceOptions | 同一 OperationStore、目标解析、授权回调、进度事件、资源限制 |

新增来源先实现 FileHandle，再在 provider 声明 `files`，通过 `openRuntime` 提供能力句柄。认证和资源身份由连接层持有；来源只实现文件原语，递归遍历、清单、覆盖和重试全部复用 FileService。执行现有契约案例，增加来源实际协议验证，再验证统一界面。

生产授权由宿主派生，禁止接收浏览器传入的 actorKey。当前人工文件入口固定为 `host:user`；禁用人工输入的配置同时禁止远端文件修改，浏览和下载仍可用。FileService 提供结构化授权回调。AI 文件工具（`remote_file_upload` / `remote_file_download`）已经注册，启动前必须通过宿主 `approval.request` 取得人工批准；拒绝、取消或审批服务不可用时不会传输，也不能借内部 Docker shell 绕过。人工文件入口不弹审批。

FinOS 当前不声明文件能力，查询返回未接入，不建立终端模拟文件传输。取得原生接口后实现对应 FileHandle，并绑定平台身份、Pod UID、容器和连接代次。

## 控制与传输

控制方法 `files.request` 对应兼容帧 `files-request`。支持 capabilities/list/stat/readText/saveText/mkdir/rename/planDelete/delete/prepareUpload/prepareDownload/task/cancel/retry/rejectTransfer/completeEntry。

- `prepareUpload`：先验证相对路径、条目与深度、所有目标冲突和目录结构，再创建目录、签发逐文件票据。默认跳过同名文件，替换需明确选择。
- `prepareDownload`：返回有界目录清单及文件票据；`acknowledgeDirectories: true` 时目录等待本地创建确认。
- `readText`：返回 UTF-8 文本、不透明版本加内容哈希、generation 和 targetRevision。`saveText` 必须携带这三项绑定。
- `planDelete`：返回有效期五分钟的清单 ID 和数量；delete 绑定同一目标及路径，重新检查成员与版本，再从子项向父目录删除。
- `rejectTransfer`：记录尚未领取票据的本地失败；`completeEntry` 确认下载目录的创建结果。已失败条目不能被成功通知覆盖。
- `retry`：只重新准备已确认失败项；未知项禁止重试。上传重试默认跳过已存在文件，覆盖需重新确认。

文件字节使用 `/plugins/remote-exec/files?conversationId=...&ticket=...`。由 webServer 默认的 required Host admission 准入，票据绑定操作、对话服务、actor、目标代次、方向与大小，十分钟有效并只领取一次。该入口不接收文件路径。

传输协议：ready → 二进制块/ack → end/complete。每块最多 64 KiB，一个块在途；ACK 在目标 write 完成后发送。下载 complete 在本地 writable.close 完成后发送，再结算成功。错误、断线、超时或取消分别形成失败、取消或未知回执；关闭数据通道不影响 PTY。

控制协议硬上限为 32 MiB，以容纳清单和文本；其他控制请求仍限制 128 KiB。文件调度预算独立于终端命令：Host 四路，单服务两路，同一服务写入串行，排队最多 512 项。

## 一致性与限制

- 文本编辑最多 2 MiB，严格 UTF-8，保留 BOM 和换行；同尺寸但内容改变也会触发保存冲突。
- 暂存文件与目标同目录，创建时独占并限制权限。失败或取消尝试清理自己的暂存文件，清理失败保留在逐项结果中；成功替换保留已有文件权限。
- SSH 使用同目录暂存文件，提交依赖标准 SFTP RENAME（目标已存在时失败，不依赖服务器扩展）：覆盖先把原文件改名为唯一备份并复核版本，安装失败则改名恢复，成功后再删除备份。Docker 探测 GNU/BusyBox 所需工具和选项，不安装工具或提权。
- 递归最多 10 万条目、128 层。预检超限不开始写入；符号链接不跟随，删除只删除链接本身，根目录删除被拒绝。
- 普通逐项错误继续，连接或目标变化停止任务。取消保留已完成项，结果说明部分完成，不提供目录事务回滚或断点续传。
- 原生文件选择器提供流式保存。缺少选择器时，文件或目录 ZIP 回退上限 64 MiB；ZIP 包含空目录和 UTF-8 名称。回退下载只证明内容交给浏览器，无法证明用户最终保存到磁盘。
- 不支持的本地文件名、大小写冲突、本地覆盖拒绝均明确报告。目录选择器缺失时，webkitdirectory 无法枚举空目录，界面会提示。
- 版本检查不是跨进程事务锁。来源 metadata 精度有限；上传、下载的同尺寸并发外部修改仍受来源 version 精度约束，文本保存额外使用内容哈希。断线后的写入未知不自动重放。
- 当前 Docker 文件能力支持具备所需 POSIX 工具的 Linux 容器；没有 shell 的镜像和 Windows 容器不能使用本后端。

## 验证与验收

自动化覆盖核心、客户端传输、二进制 WebSocket、浏览器信任与作用域、SSH 生命周期、来源契约，以及现有项目回归。包括部分完成、取消、未知提交、旧编辑身份、空目录本地失败、最终保存失败、文件名、符号链接和过期票据。

真实隔离环境使用 `test/files-live-docker.test.mjs`，只创建本测试命名的容器并按返回的完整 ID 清理，不操作现有服务。显式运行：

```powershell
$env:DSH_FILES_LIVE_DOCKER='1'
node --experimental-strip-types --test --test-concurrency=1 test/files-live-docker.test.mjs
```

GNU、BusyBox 都验证本地 Engine 和隔离 SSH Docker。真实 OpenSSH 验证 SFTP、安全覆盖、懒创建 PTY、终端与文件并发、SFTP 关闭后终端继续。三组还执行同一 FileService 的递归上传下载、文本保存、冲突和递归删除。最终结果见下方实施记录。

实际安装的 DSH Web/Desktop 浏览器、用户外部 SSH 目标和 FinOS 文件接口保持 `NOT_RUN`；本轮不安装、不重启、不发布插件。

## 实施记录

- 真实隔离 GNU、BusyBox、OpenSSH：最终源码 3/3 通过；公共服务与底层契约均执行。
- `npm run check`：458 项，453 pass、0 fail、5 skipped；完整构建、包兼容、Host ESM 与客户端 ModuleLoader 包装通过。
- 默认跳过项：普通沙箱无法访问本机 Docker 管道、Windows 无 POSIX shell fixture、三项显式开启的隔离真实测试。三个真实测试已另行开启并 3/3 通过；普通 gate 的跳过不等于 Engine 不可用。
- `npm run typecheck`：公共及私有 overlay 类型通过。
- `node scripts/public-pack.cjs`：公共构建与敏感配置排除检查通过；`restore` 已恢复本地私有 overlay 构建。
- `git diff --check`：通过。

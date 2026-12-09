# 控制协议与提供方扩展

本轮将公共和私有控制操作迁移到同一注册表，保留现有 v2 方法名称及线上信封，兼容旧版扁平请求。业务 handler 不再接收协议字段和业务参数合并后的对象。

## 数据流

客户端调用 `ClientRequests.request(channel.sendRequest, method, params)`。请求管理器创建关联 ID，ConversationControl 根据已协商版本编码。Host 从所属连接取得对话、服务及权限，解码成：

```ts
interface ControlInvocation {
  meta: { requestId: string; method: string; wireVersion: 1 | 2 }
  params: Record<string, unknown>
}
```

公共与私有 handler 接收 `context` 和 `params`，返回业务数据；使用 `context.progress(type, data)` 发进度。业务参数不含宿主赋予的身份。关联 ID 可以作为操作记录幂等标识传给应用服务，不能由业务参数覆盖。

控制响应走 `receiveControl()`，状态事件走 `receive()`。请求管理器按响应或进度信封判定完成，并在完成、超时或清理时释放关联；迟到响应不更新服务投影。FinOS 登录另外检查已确认的 operationId，错误操作的结果不能完成当前登录。

WebSocket 打开后先等待有效 hello/snapshot 完成协商，再将连接标记为可用。协商前的控制调用明确报等待错误；请求不会抢先使用 URL 中的预期版本。已协商为 v1 时，响应的业务 kind/version 不参与信封分流。已关联且类型明确的非法进度转换为 PROTOCOL_INVALID 失败响应，立即结束等待；非法成功结果不更新业务状态。

## 操作契约

公共操作定义在 `src/control-contract.ts`，私有定义在 `private/control-contract.ts`。每项声明 method、legacyType、responseType、progressTypes，以及参数、结果、进度校验。ControlOperationMap、ControlResultMap、ControlProgressMap 描述业务类型；私有模块通过声明扩展提供私有类型，并由 overlay 注册运行时定义。公共源码不导入私有实现。

注册时拒绝重复方法和旧名称。未知方法不能进入业务处理。旧 responseType 只用于兼容编解码和现有界面结果识别，handler 不填写 type/requestId，也不决定协议版本。

添加操作时应同时添加契约、handler 和至少一项经过生产客户端及宿主入口的行为测试。仅验证业务函数不能证明协议衔接成功。

## 字段与版本兼容

| 组合 | 行为 |
| --- | --- |
| 新 Client + 新 Host | 协商 v2；信封元数据与 params 分离 |
| 旧 Client + 新 Host | v1 入口按已注册 type 解码，转到相同 handler |
| 新 Client + 旧 Host | 收到旧 hello 后使用 v1 编解码 |

FinOS 的 `params.kind`、文件的 `params.version` 和 `target.kind` 都是业务字段，不因与信封同名被全局禁止。v1 的顶层 type/requestId 仍为元数据，业务字段与它们发生不可表达的冲突时明确拒绝，不覆盖关联。

v2 严格拒绝错误版本、混合帧及未知方法。v1 依据注册的 type 判断控制操作，不把工作负载 kind 或文件 version 单独当成信封。presence 和 PTY 使用独立入口；控制解析结束立即返回，解析失败不得继续进入 PTY。递归拒绝原型污染键，保留帧大小、并发请求和浏览器信任限制。

## 验证边界

文件集成测试覆盖实际 WebSocket 的读取、编辑保存、重命名、外部修改冲突和过期连接身份。FinOS 集成与浏览器测试使用生产客户端、注册路由、私有 handler、API 和适配器，仅外部平台、认证交互与远端环境由受控环境提供。

验证结果与产物标识见 `docs/control-protocol-validation.md`。受控测试通过不代表真实 FinOS 内网或真实 DSH 安装环境已经验收。

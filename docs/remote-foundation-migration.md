# 存储迁移与回滚

日期：2026-10-06。实现：`src/foundation/storage-migration.ts`。这是显式调用的迁移工具，生产启动流程没有自动调用它。本次验证只使用临时目录，没有迁移用户的 DSH 数据。

## 接口和执行顺序

1. 停止目标数据目录的写入者。迁移锁只排斥其他迁移调用，不会停止 ConnectionStore、OperationStore 或旧版本插件。
2. 指定一个已经存在的绝对 `directory`，给出唯一迁移 `id`、整数 `fromVersion/toVersion` 和目录内的相对 source/target 映射。
3. 提供 `validate(bytes, {path,version,phase})`：分别验证原始格式和转换后的格式。提供 `transform(bytes, {source,target})`：明确白名单和版本转换，不靠字段名猜测秘密。
4. 调用 `await migrateStorage(options)`。工具先备份全部原件并校验 SHA-256，再暂存和验证转换数据，最后逐个替换目标文件。每阶段原子写入带校验的 manifest，文件替换前执行 fsync。
5. 中断后使用相同 id、版本和文件计划再次调用。已替换文件按散列识别；目标被其他写入者改动时拒绝继续，不覆盖新数据。
6. 回滚调用 `await rollbackStorage({directory,id})`。先归档当前所有受影响目标，包括迁移后新增数据，再恢复迁移前目标或删除原先不存在的输出。不会删除归档和备份。

导出 API：

| API | 行为 |
| --- | --- |
| `migrateStorage(options)` | 备份、验证、暂存、替换、重入 |
| `rollbackStorage({directory,id})` | 归档新数据、恢复原数据、重入 |
| `inspectStorageMigration(directory,id)` | 只读查看版本、状态、散列和进度 |
| `inspectStorageMigrationLock(directory,id)` | 只读查看 PID 与锁校验值 |
| `recoverStorageMigrationLock(directory,id,checksum)` | 仅恢复已经退出且校验值一致的锁；归档原锁 |

备份位于指定目录的 `.remote-migrations/<id>/originals`，转换文件在 `staged`，回滚前数据在 `rollback-archive`。原件备份可能含旧格式的秘密，按目标目录的访问权限管理；工具不会将内容打印到日志。没有自动清理或删除备份的行为。

## 防护与验证边界

- 拒绝绝对输入路径、越界、符号链接、指向工具自身归档的映射和重复目标。
- 默认单文件最多 32 MiB；显式上限必须是正整数。
- 损坏的 manifest、备份或暂存数据会阻断继续执行，保留原件。
- 目录范围的独占锁覆盖所有迁移 id。活跃 PID 的锁不能恢复，检查与恢复之间的锁变化会被拒绝。
- 恢复工具不处理外部写入者；启动前停写是调用方要求。断电情况下的目录元数据持久性受 Windows/文件系统保证限制，受控测试不代表断电验收。

`test/storage-migration.test.mjs` 的 10 项测试覆盖：多文件中断重入、暂存失败、格式验证、回滚归档、回滚中断、损坏文件、越界/符号链接、并发写变化、目录锁和死进程锁恢复。

现有 SSH profile v1→v2 兼容读取继续由 `SshProfiles` 负责；本工具没有冒充已完成全部历史格式的生产迁移。具体版本升级仍需要逐来源 recipe、安装验收和保留期限。

# Third-party notices — dsh-remote-exec

本包包含或衍生自以下第三方作品。各组件仍归其作者所有，不因本项目采用 Apache-2.0 而改变。

## dsh-web-shell 0.1.1

- 许可证：MIT
- 版权：© JesmonX
- 来源：https://github.com/JesmonX/dsh-web-shell
- 用于本项目的部分：终端信任校验与终端帧结构（README「Limits」一节已注明）
- 义务：保留原始版权与 MIT 许可文本。本项目在其基础上新增的修改可按 Apache-2.0 分发，原作品的 MIT 条款继续适用于原始部分。

## xterm.js（@xterm/xterm、@xterm/addon-fit、@xterm/addon-search）

- 许可证：MIT
- 版权：© 2014-2026 The xterm.js authors；其终端设计的早期参考为 Fabrice Bellard 的实现，原作署名须一并保留
- 用于本项目的部分：内联进 `lib/client.js` 的终端渲染
- 义务：随分发保留版权行与 MIT 许可文本。

## 其余依赖

`ssh2`、`ws`、`schemastery` 等以 npm 依赖方式安装，不内联进本包；随包分发时无需附带其许可文本，但再分发这些依赖本身仍受各自许可约束。

商标名称与标识不在本许可范围内。

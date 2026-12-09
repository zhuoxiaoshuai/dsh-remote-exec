# 图标替换规范（`src/client/icons/`）

替换图标只需要覆盖 `svg/` 目录下的同名 `.svg` 文件，**不需要改任何配置、注册表或行组件**。缺失的类型会自动回退到 `default.svg`，再缺失则使用内置图标。

## 1. 目录结构

```
src/client/icons/
  README.md          # 本规范
  svg/               # 只改这里
    directory.svg
    symlink.svg
    executable.svg
    archive.svg
    image.svg
    video.svg
    audio.svg
    config.svg
    other.svg
    file.svg
    default.svg      # 任意类型缺失时的兜底
  generated.ts       # 由脚本生成，不要手改
  file-kinds.ts      # 内置兜底图标（正常替换不会用到）
  index.ts           # 选择 svg 遮罩或内置图标
  contract.ts        # 内置图标外壳
  tree.ts            # 文件夹与折叠箭头
```

构建时 `scripts/gen-file-icons.cjs` 会扫描 `svg/`，把 SVG 转成遮罩数据写入 `generated.ts`。替换文件后运行：

```powershell
pnpm build
```

`pnpm dev` 启动时也会先扫描一次；替换后需要重启 `pnpm dev` 或直接运行 `pnpm build`。

## 2. 文件名与类型

| 文件名 | 对应类型 |
| --- | --- |
| `directory.svg` | 文件夹 |
| `symlink.svg` | 符号链接 |
| `executable.svg` | 有执行位的文件 |
| `archive.svg` | 压缩包 |
| `image.svg` | 图片 |
| `video.svg` | 视频 |
| `audio.svg` | 音频 |
| `config.svg` | 配置文件 |
| `other.svg` | 服务端返回的 other 类型 |
| `file.svg` | 普通文件 |
| `default.svg` | 任意类型缺失时的默认图标 |

回退顺序：`<kind>.svg` → `default.svg` → 内置图标。

## 3. 图片要求

| 项目 | 要求 |
| --- | --- |
| 文件类型 | **只接受 SVG**；不接受 PNG / JPG / WebP / GIF / ICO / Base64 位图 |
| 显示尺寸 | 文件列表固定 **20×20 px**，由行内槽位决定；连接树与工具条图标不受影响 |
| 画布 `viewBox` | 必须正方形；推荐 `0 0 16 16`，允许 `0 0 20 20`、`0 0 24 24`，建议不超过 `0 0 32 32` |
| 单个 SVG 源文本 | 建议 **≤ 2 KB**，硬上限 **4 KB** |
| 单条路径命令 | 建议 **≤ 40 条**，硬上限 **80 条** |
| 单文件大小 | 建议 **≤ 8 KB** |
| 颜色 | 图标会作为遮罩按类型着色，文件内部颜色会被覆盖；建议统一用 `#000` |
| 描边 | 线条图标建议 `stroke="#000"`、`fill="none"`、`stroke-width="1.35"`、圆头圆角 |

说明：

- 图标是**单色遮罩**，不是彩色插画。多色图标会被压成单色轮廓。
- 不写 `width` / `height`，由 20×20 槽位决定；写了也会被忽略。
- `viewBox` 必须正方形；非正方形会按正方形缩放，可能变形。
- 换成 24 / 32 画布时，脚本会自动加 `vector-effect="non-scaling-stroke"`，描边不会变细。
- 位图在 20px 下会发虚，也无法参与遮罩着色，因此不支持。

## 4. SVG 内容限制

只允许这些元素：

`path`、`rect`、`circle`、`ellipse`、`line`、`polyline`、`polygon`、`g`

禁止：

- `<script>`、`<style>`、事件属性（`onclick` 等）
- `<image>`、Base64、外链、`<use href>`
- `<text>`（不同系统字体会错位）
- `href`、`xlink:href`、`url(...)`、`javascript:`
- 滤镜、动画、`<foreignObject>`

脚本会跳过包含以上内容的文件，并回退到默认图标，构建不会中断。

## 5. 替换步骤

1. 找一张符合要求的 SVG，改成目标文件名，例如 `archive.svg`。
2. 覆盖 `src/client/icons/svg/archive.svg`。
3. 运行 `pnpm build`（或重启 `pnpm dev`）。
4. 不需要改 `index.ts`、`generated.ts` 或任何配置。

如果暂时没有某个图标，直接删除对应 `.svg` 即可，运行时会走 `default.svg`。

## 6. 新增类型（不常用）

只有新增文件类型时才需要改代码：

1. 在 `src/client/file-kind.ts` 的 `FileKind` 联合类型和 `fileKind()` 判定中增加新类型。
2. 在 `svg/` 增加 `<新类型>.svg`。
3. 运行 `pnpm build`。

普通替换、删除、换图都不需要这一步。

## 7. 验收清单

- [ ] 文件放在 `src/client/icons/svg/`，文件名为上表中的类型名。
- [ ] SVG 源文本 ≤ 4 KB，单文件 ≤ 8 KB。
- [ ] `viewBox` 为正方形，建议 ≤ 32。
- [ ] 没有位图、Base64、外链、`<style>`、滤镜、动画。
- [ ] 20×20 下图形清晰，不贴边。
- [ ] 浅色和深色主题下都能辨认。
- [ ] `pnpm test` 与 `pnpm build` 通过。

## 8. 取舍说明

- 使用遮罩而不是直接内联 SVG：这样可以按文件类型统一着色，也避免运行时解析 SVG 或使用 `innerHTML`。
- 只支持单色：目录/文件图标需要跟随主题和类型色，单色轮廓最稳定。
- `default.svg` 独立存在：删除某个类型文件时不会出现空白行，始终有兜底图标。

# dsh-ui-zoom

DSH 界面缩放插件：`Ctrl+=` 放大、`Ctrl+-` 缩小、`Ctrl+0` 还原，`Ctrl` + 鼠标滚轮同样可用，比例按 profile 持久化。

## 为什么需要它

DSH 没有原生 zoom 通道（preload 桥、DESKTOP_IPC、client Service 都没有窗口缩放能力），Electron 的 `webFrame.setZoomFactor` 也没有暴露给插件。所以这个插件走 CSS `zoom`：

- 给 `documentElement` 设 `zoom`，整页等比缩放，百分比高度链保持正常；
- 对 `vh` / `vw` 单位做反算（`zoom` 不会自动除以缩放系数），修掉放大后弹层超出视口的问题；
- 对 `position: fixed` 的右键菜单、tooltip、锚点定位浮层单独反抵消，避免坐标被放大导致右下漂移；
- 与 `dsh-better-sidebar` 的面板高度自检兼容（只反抵消面板宿主那一层，内层仍随全页缩放）。

## 快捷键

| 操作 | 行为 |
| --- | --- |
| `Ctrl` `=` / `Ctrl` `+` | 放大一档 |
| `Ctrl` `-` | 缩小一档 |
| `Ctrl` `0` | 还原 100% |
| `Ctrl` + 滚轮 | 连续缩放 |

输入框内不拦截，避免影响正常编辑。

## 安装

```bash
dsh plugin --profile <profile> add github:Emilelu/dsh-plugins#<commit>
```

或在 DSH 插件市场添加索引 `https://raw.githubusercontent.com/Emilelu/dsh-plugins/main/index.json`。

> 注意：npm 上的 `dsh-ui-zoom` 是另一位作者的包（sjrzhy）。本仓库通过 git 源分发，两者没有关系。

## 实现要点

- `client.js` 是唯一有逻辑的部分：键盘/滚轮监听、档位计算、`applyZoom()`、视口修复器（`createViewportFixer`）、MutationObserver（批量 120 ms）扫描新插入的浮层；
- `index.js` 是空 Host 半部，只为让 bundle patch 能挂上 client 模块；
- 缩放比例写在 `localStorage`，按 profile 独立；
- 修改插件文件后由 client 模块按 mtime 热加载，无需重启 DSH。

## 已知限制

- 极端比例（< 67% 或 > 300%）下，个别第三方面板的自检可能退化；
- 图片查看器的拖拽缩放与 `Ctrl` + 滚轮冲突时，插件会让位于图片查看器；
- 无原生窗口级缩放，打印和截图仍按 100% 布局计算。

## License

MIT

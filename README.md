# dsh-plugins

Emilelu 的 DeepSeek Harness（DSH）插件集合，附带一份 **DSH 插件市场索引**（`index.json`），可以直接加进 DSH 的插件市场。

## 添加市场索引

DSH → 设置 → 插件市场 → 索引源，添加：

```
https://raw.githubusercontent.com/Emilelu/dsh-plugins/main/index.json
```

之后「发现」页会列出本仓库的插件，点安装即可（索引里的版本固定到具体 commit，不会跟随分支漂移）。

## 插件

### `dsh-lean-seed`

恢复会话时裁剪旧轮次的内存投影，降低 Host 堆常驻。把旧轮次的 `assistant/message.data.stream` 缩成空数组，正文与工具输出不动；磁盘日志不修改。长期多会话场景实测常驻内存减半。

[docs](packages/dsh-lean-seed/README.md)

### `dsh-ui-zoom`

界面缩放：`Ctrl+=` / `Ctrl+-` / `Ctrl+0` 与 `Ctrl` + 滚轮，比例按 profile 持久化。处理了 `vh`/`vw` 反算、右键菜单与 tooltip 的坐标漂移，并兼容 `dsh-better-sidebar` 的面板自检。

[docs](packages/dsh-ui-zoom/README.md)

## 直接安装（不经市场）

```bash
dsh plugin --profile desktop add github:Emilelu/dsh-plugins#<commit>
```

单包安装需要带子目录：

```bash
dsh plugin --profile desktop add "github:Emilelu/dsh-plugins#<commit>&path:packages/dsh-lean-seed"
```

## 许可

MIT

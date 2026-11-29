# dsh-plugins

DSH 插件市场索引仓库。索引文件 `index.json` 可以直接加进 DeepSeek Harness 的插件市场。

## 添加市场索引

DSH → 设置 → 插件市场 → 索引源，添加：

```
https://raw.githubusercontent.com/Emilelu/dsh-plugins/main/index.json
```

「发现」页里会列出收录的插件，点安装即可。索引里的版本固定到具体 commit，不跟随分支漂移。

## 收录

### `dsh-lean-seed` — 会话历史瘦身

恢复会话时把旧轮次的 `assistant/message.data.stream` 缩成空数组，正文与工具输出不动，磁盘日志不修改。多长会话并行时常驻内存约减半（实测 6 条线 3,142 MB → 1,547 MB）。

源码与文档：[Emilelu/dsh-lean-seed](https://github.com/Emilelu/dsh-lean-seed)

## 直接安装（不经市场）

```bash
dsh plugin --profile desktop add github:Emilelu/dsh-lean-seed#<commit>
```

## 关于 `dsh-ui-zoom`

本仓库历史上准备收录一个页面缩放插件，现已不再发布——同类插件已经有更成熟的实现，直接装现有的即可。`packages/dsh-ui-zoom` 目录仅作存档保留。

## 许可

MIT

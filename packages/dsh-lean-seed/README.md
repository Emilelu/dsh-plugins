# dsh-lean-seed

DSH 插件：在 agent **恢复会话**、把磁盘日志种进 `Session` 之前，对「旧轮次」的历史做一次内存投影，降低 Host 堆常驻占用。

## 它解决什么

DSH 的会话日志里，`assistant/message.data.stream` 保存每个 token 增量的逐 chunk 文本与计时。同一个会话跑上几百轮之后，这份「轨迹数据」会占整份日志的 40%–50%，而它只服务于轨迹回放动画。

`dsh-lean-seed` 在恢复时把**旧轮次**的 `data.stream` 缩成 `[]`，其余字段一字不动：

- 正文、工具输入输出、推理、系统提示词、元数据全部保留；
- 磁盘上的 `session.v4.jsonl.zstd` 不做任何修改；
- 冷读、导出、备份不受影响。

受影响的范围只有「轨迹」视图里旧轮次的逐 token 回放与计时（TTFT / tok/s）。最近 `keepTurns` 轮完全不动。

实测（6 条长期会话、211k 事件 / 358 MB JSON）：恢复后的常驻从 3,142 MB 降到 1,547 MB（−50.8%），单条最大会话 654 MB → 240 MB（−63.3%）。插件自身的峰值开销约 +28 MB。

## 安装

```bash
dsh plugin --profile <profile> add github:Emilelu/dsh-plugins#<commit>
```

或在 DSH 插件市场添加索引 `https://raw.githubusercontent.com/Emilelu/dsh-plugins/main/index.json` 后一键安装。

## 配置（环境变量，重启生效）

| 变量 | 默认 | 作用 |
| --- | --- | --- |
| `DSH_LEAN_SEED` | `1` | 设为 `0` 关闭插件（原样恢复） |
| `DSH_LEAN_SEED_KEEP_TURNS` | `50` | 保留最近 N 轮不动 |
| `DSH_LEAN_SEED_INTERN` | `1` | 旧 `request/header.tools` 按内容共享冻结数组 |
| `DSH_LEAN_SEED_INTERN_MIN` | `64` | 参与共享的最小工具定义长度 |
| `DSH_LEAN_SEED_STATUS` | `1` | 写状态文件（测试时可关掉，避免污染真实启动的数据） |

状态文件默认写到 `~/.dsh/plugins-data/lean-seed/status.json`，包含 `pid`、恢复次数、裁剪事件数、`topPrepared` / `topCallers`（哪条日志被反复恢复、谁在调 `prepare`）。

## 边界与安全

- 只改内存里的种子事件，不写回磁盘；
- 保留 `stream` 字段本身（置空数组），因为 `Session.fromRestore` 会校验 `Array.isArray(data.stream)`；
- 种子数组的长度与顺序保持不变（`snapshot.seq === index` 是硬校验）；
- 只处理 `turn < maxTurn - keepTurns + 1` 的轮次；
- 宿主缺少 `sessions` 服务时不加载（`inject: ['sessions']`）。

## License

MIT

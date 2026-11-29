// dsh-lean-seed — 在 agent 恢复会话、把磁盘日志种进 Session 之前，
// 对「旧轮次」的 assistant/message.stream 做一次内存投影。
//
// 为什么只动 stream：
//   Session.fromRestore 会校验种子事件（packages/core/session/src/index.ts 的
//   assertAssistantSettlementShape 要求 assistant/message 的 data.stream 必须是数组，
//   assertMessageEventShape 要求 tool/result 必须带完整 message，assertCurrentLlmShape
//   要求 request/header 必须带 header.config），所以这些字段不能删，删了会话直接恢复失败。
//   stream 可以合法地缩成 []，其余字段原样保留 —— 对话正文、工具输出、元数据一律不动。
//
// 收益（211k 事件 / 358 MB JSON 的真实会话实测）：stream 占整份日志 45%，
// 是「同一条助手消息存了两遍」里那份逐 chunk 增量文本 + 每 chunk 计时数组。
// 磁盘日志一字不改。注意：live 会话的历史读取自内存 Session.log（不是磁盘），
// 所以裁掉的旧轮次 stream，客户端上翻时也看不到。但正文、工具输出、推理、
// 系统/提示词结构一律保留，聊天视图完全正常；损失仅限「轨迹」视图里旧轮次的
// 逐 token 回放动画与计时（TTFT/tok/s）。冷读 / 导出 / 备份不受影响。
//
// 开关（环境变量，重启生效）：
//   DSH_LEAN_SEED=0            关闭（默认开启）
//   DSH_LEAN_SEED_KEEP_TURNS=N 保留最近 N 轮原样（默认 50）

export const name = 'lean-seed'
/** 依赖宿主的内存会话存储；服务缺失时插件不加载，不会拖垮启动。 */
export const inject = ['sessions']

const KEEP_TURNS = Math.max(0, Number.parseInt(process.env.DSH_LEAN_SEED_KEEP_TURNS ?? '50', 10) || 0)
const ENABLED = !/^(0|false|off|no)$/i.test(String(process.env.DSH_LEAN_SEED ?? '1').trim())
const INTERN = !/^(0|false|off|no)$/i.test(String(process.env.DSH_LEAN_SEED_INTERN ?? '1').trim())
const INTERN_MIN = Math.max(16, Number.parseInt(process.env.DSH_LEAN_SEED_INTERN_MIN ?? '64', 10) || 64)
/**
 * Status file switch. Isolated test harnesses run this exact module, so they write
 * the same file; turn it off there (`DSH_LEAN_SEED_STATUS=0`) so a real boot's
 * numbers are not polluted. The file also records `pid`/`processStart`, which is
 * how you tell a host boot apart from a test run.
 */
const STATUS = !/^(0|false|off|no)$/i.test(String(process.env.DSH_LEAN_SEED_STATUS ?? '1').trim())

/**
 * 长字符串去重（无损，原地改写）。
 *
 * 日志里同一段长文本会以多个「内容相同但互不相同的字符串对象」反复出现：
 * 实测最大会话 342 MB JSON 里有 79 MB 是重复的长字符串，V8 不会自动合并 JSON.parse
 * 出来的字符串，所以每个副本都各自占一份。把它们指回同一个规范实例，形状与内容完全不变
 * （字符串是原始值，`===` 语义不会改变），只是内存不再重复。
 *
 * 池子是**每次恢复调用新建**的局部 Map：调用结束即可回收，不会跨会话驻留。
 * 已经冻结的对象跳过（写不进去），它们本来就是裁掉后的轻量副本。
 *
 * **默认开启**（`DSH_LEAN_SEED_INTERN=0` 关闭）。早先「单会话量不出差别」是测量错误：
 * 那时测量脚本仍持有未裁剪的源数组，原始字符串与池里的规范实例同时活着，收益被掩盖。
 * 改用「一个会话一个进程 + 丢弃源数组后再 GC」的口径重测，四个会话的结果高度一致：
 *   69e1dbb6 242.4→199.8、9905f58a 296.3→244.9、a264f60b 186.4→154.3、d1bada35 191.9→156.1 MB
 * 即额外节省 17–19%，且完全无损（字符串是原始值）。代价是恢复时多 0.2–0.8 s
 * （prepareMs 93–440 → 296–1195），换来每个热会话再多几十 MB。
 */
function internInPlace(value, pool) {
  if (value === null || typeof value !== 'object') return
  if (Object.isFrozen(value)) return
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const child = value[i]
      if (typeof child === 'string') {
        if (child.length >= INTERN_MIN) {
          const hit = pool.get(child)
          if (hit === undefined) pool.set(child, child)
          else if (hit !== child) value[i] = hit
        }
      } else {
        internInPlace(child, pool)
      }
    }
    return
  }
  for (const key of Object.keys(value)) {
    const child = value[key]
    if (typeof child === 'string') {
      if (child.length >= INTERN_MIN) {
        const hit = pool.get(child)
        if (hit === undefined) pool.set(child, child)
        else if (hit !== child) value[key] = hit
      }
    } else {
      internInPlace(child, pool)
    }
  }
}

/** 冻结一层：Session 期望种子事件是 frozen 的（eventState: 'shared-frozen'）。 */
function freezeEvent(event) {
  const data = event.data
  if (data !== undefined && data !== null && typeof data === 'object' && !Object.isFrozen(data)) Object.freeze(data)
  return Object.isFrozen(event) ? event : Object.freeze(event)
}

/**
 * 对种子事件做投影。
 * 必须保持长度与顺序不变：Session 用 `log[seq]` 直接索引，seq 即数组下标，
 * 且构造时校验 `snapshot.seq === index`。
 */
export function leanSeed(seed, keepTurns = KEEP_TURNS) {
  if (!Array.isArray(seed) || seed.length === 0) return seed

  let maxTurn = Number.NEGATIVE_INFINITY
  for (const event of seed) {
    const turn = event?.data?.turn
    if (typeof turn === 'number' && turn > maxTurn) maxTurn = turn
  }
  const cutoff = Number.isFinite(maxTurn) ? maxTurn - keepTurns + 1 : Number.NEGATIVE_INFINITY

  // `request/header` events carry no `turn`, so anchor them on the seq where the
  // cutoff turn starts (the log is ordered, seq === index).
  let cutoffSeq = Number.POSITIVE_INFINITY
  for (const event of seed) {
    const turn = event?.data?.turn
    if (typeof turn === 'number' && turn >= cutoff && event.seq < cutoffSeq) cutoffSeq = event.seq
  }

  let trimmed = 0
  let chars = 0
  let removedChars = 0
  let headersScanned = 0
  let headersShared = 0
  /** Canonical tool list → one frozen array shared by every old header that used it. */
  const toolPool = new Map()

  // 无损第一步：长字符串去重（先做，后面的复制会继承规范实例）。
  let internPool = 0
  if (INTERN) {
    const pool = new Map()
    for (const event of seed) internInPlace(event, pool)
    internPool = pool.size
  }

  const out = new Array(seed.length)

  for (let index = 0; index < seed.length; index += 1) {
    const event = seed[index]

    // request/header: the assembled tool schemas dominate the event (99.7% of the
    // bytes, measured), and every header carries its own copy. Old headers that
    // agree on the same schema list may share ONE frozen array — lossless.
    //
    // Scope is one restore call on purpose: a process-wide pool measured out at
    // <0.1 MB across 8 sessions (only 1 of 60 distinct lists was identical between
    // two sessions), so it would buy nothing for a process-lifetime cache.
    if (event?.type === 'request/header' && event.seq < cutoffSeq && Array.isArray(event.data?.header?.tools)) {
      headersScanned += 1
      const key = JSON.stringify(event.data.header.tools)
      let pooled = toolPool.get(key)
      if (pooled === undefined) {
        pooled = Object.freeze(event.data.header.tools.slice())
        toolPool.set(key, pooled)
      } else {
        headersShared += 1
      }
      const header = { ...event.data.header, tools: pooled }
      Object.freeze(header)
      out[index] = freezeEvent({ ...event, data: { ...event.data, header } })
      continue
    }

    const turn = event?.data?.turn
    const stream = event?.data?.stream

    if (
      event?.type !== 'assistant/message'
      || typeof turn !== 'number'
      || turn >= cutoff
      || !Array.isArray(stream)
      || stream.length === 0
    ) {
      out[index] = event
      continue
    }

    // 合法的最小形态：仍是数组（assertAssistantSettlementShape 要求），内容清空。
    out[index] = freezeEvent({ ...event, data: { ...event.data, stream: Object.freeze([]) } })
    trimmed += 1
    chars += stream.length
    // The payload we just dropped, in characters — the runtime-independent half of
    // the evidence. Cheap to compute: it is a walk over the arrays we are discarding.
    for (const record of stream) {
      const payload = record?.texts ?? record?.args
      if (Array.isArray(payload)) {
        for (const piece of payload) if (typeof piece === 'string') removedChars += piece.length
      } else if (record?.type === 'chunk') {
        removedChars += 16
      }
    }
  }

  if (trimmed > 0 || headersShared > 0 || internPool > 0) {
    leanSeed.lastReport = {
      events: seed.length,
      trimmed,
      chunks: chars,
      removedChars,
      headersScanned,
      headersShared,
      distinctToolLists: toolPool.size,
      internPool,
      keepTurns,
      cutoff,
    }
  }
  return out
}

leanSeed.lastReport = undefined

/**
 * Cumulative counters + a status file, so the effect can be verified after a
 * restart without attaching a debugger: `~/.dsh/lean-seed-status.json`.
 *
 * `heap` numbers are raw `process.memoryUsage().heapUsed` deltas taken inside the
 * host around one restore. They are a **signal, not a measurement**: nothing here
 * forces a collection, so they include garbage that V8 has not reclaimed yet.
 * The trustworthy, runtime-independent part is `removedChars` (the JSON payload
 * actually dropped) — and even that is an upper bound on memory saved, because
 * V8's per-string overhead is not linear in characters.
 */
const totals = { sessions: 0, events: 0, trimmed: 0, chunks: 0, removedChars: 0 }

function heapMB() {
  try {
    return Math.round((process.memoryUsage().heapUsed / 1048576) * 10) / 10
  } catch {
    return undefined
  }
}

async function recordStatus(report, heap) {
  if (!STATUS) return
  totals.sessions += 1
  totals.events += report.events
  totals.trimmed += report.trimmed
  totals.chunks += report.chunks
  totals.removedChars += report.removedChars ?? 0
  try {
    const { homedir } = await import('node:os')
    const { writeFile } = await import('node:fs/promises')
    const { join } = await import('node:path')
    await writeFile(
      join(homedir(), '.dsh', 'lean-seed-status.json'),
      `${JSON.stringify(
        {
          ...totals,
          // Which process wrote this: a real host boot is identifiable by `pid`
          // plus `processStart`, a test harness by neither.
          pid: process.pid,
          processStart: new Date(Date.now() - process.uptime() * 1000).toISOString(),
          removedMB: Math.round((totals.removedChars / 1048576) * 10) / 10,
          // Which switches this boot actually ran with: without them the file cannot
          // tell a trimmed boot from an untrimmed one.
          intern: INTERN,
          // `sessions` counts restores; `uniqueSessions` counts distinct ids. A large
          // gap means the host keeps re-seeding the same logs (see PREPARED).
          uniqueSessions: PREPARED.size,
          repeatRestores: [...PREPARED.values()].reduce((extra, n) => extra + (n - 1), 0),
          // The ids that dominate the repeat count, so a re-seeding host can be named
          // without a debugger: `[['<id>', 20], …]` means that log was decoded 20 times.
          topPrepared: [...PREPARED.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6),
          // Which call sites drive those restores (see CALLERS). Only the frames that
          // differ matter: one dominant entry names the mechanism.
          topCallers: [...CALLERS.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4),
          keepTurns: report.keepTurns,
          cutoff: report.cutoff,
          // Raw occupancy around the most recent restore. Nothing forces a collection,
          // and the untrimmed events stay reachable until `prepare` returns, so these
          // numbers do NOT show the saving — `removedMB` is the evidence.
          lastRestore: heap === undefined
            ? undefined
            : {
                heapBeforeTrimMB: heap.beforeTrimMB,
                heapAfterTrimMB: heap.afterTrimMB,
                heapAfterPrepareMB: heap.afterPrepareMB,
                note: 'raw heapUsed samples, not a saving measurement',
              },
          updatedAt: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
      'utf8',
    )
  } catch {
    // A status file is a convenience; never let it break a session restore.
  }
}

/**
 * One wrapper per sessions service, shared by every fiber that applies this plugin.
 *
 * `ctx.sessions` is a cordis **bound view**, not the store: the view object itself
 * is NOT stable (`ctx.sessions !== ctx.sessions`), and every property read returns
 * a freshly bound function (`view.prepare !== view.prepare`). Two consequences,
 * both measured against a real `Context`:
 *   - a WeakMap keyed by the view never hits, so wrappers would stack per remount;
 *   - an `identity`-based restore can never match, so a dispose that compares
 *     `view.prepare === patched` silently leaves the store wrapped.
 * `view.store` IS stable across reads and forwards writes to the real target, so
 * that is the key — and instead of unwrapping on dispose (unprovable through the
 * view) the wrapper stays installed and passes straight through while no fiber
 * holds it. `prepare` runs once per session resume, so one extra bound call is free.
 */
const INSTALLS = new WeakMap()

/**
 * How many times each session id was seeded in this process. A session can be
 * prepared, detached, and prepared again (the store refuses a duplicate id, but
 * not a re-prepare after detach), and every prepare re-decodes the whole log.
 * Keeping the count tells a host that holds 200 distinct sessions apart from one
 * that re-seeds the same 17 over and over — a different problem with a different fix.
 */
const PREPARED = new Map()

/**
 * Who asked for a seed, keyed by the first few frames above this plugin. The
 * count alone names the log; the caller names the mechanism that keeps asking
 * for it, which is what has to change.
 */
const CALLERS = new Map()

function recordCaller(id) {
  const stack = new Error().stack
  if (typeof stack !== 'string') return
  const frames = stack
    .split('\n')
    .slice(1)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('at ') && !line.includes('dsh-lean-seed'))
    .slice(0, 3)
    .join(' | ')
  if (frames === '') return
  CALLERS.set(frames, (CALLERS.get(frames) ?? 0) + 1)
}

function resolveKey(sessions) {
  const holder = sessions?.store
  const usable = holder !== null && (typeof holder === 'object' || typeof holder === 'function')
  if (usable && holder === sessions.store) return holder
  return sessions
}

export function apply(ctx) {
  if (!ENABLED) {
    ctx.logger?.('lean-seed')?.info?.('disabled by DSH_LEAN_SEED=0')
    return
  }

  const sessions = ctx.sessions
  if (sessions === undefined || typeof sessions.prepare !== 'function') {
    ctx.logger?.('lean-seed')?.warn?.('sessions service unavailable; lean seed not installed')
    return
  }

  const key = resolveKey(sessions)
  let install = INSTALLS.get(key)
  if (install === undefined) {
    const original = sessions.prepare
    const state = { refs: 0, original, patched: undefined }
    state.patched = function prepare(id, options) {
      if (state.refs === 0) return original.call(this, id, options)
      if (options !== undefined && options !== null && Array.isArray(options.seed)) {
        if (typeof id === 'string') {
          PREPARED.set(id, (PREPARED.get(id) ?? 0) + 1)
          recordCaller(id)
        }
        const before = heapMB()
        const seed = leanSeed(options.seed)
        const afterTrim = heapMB()
        const session = original.call(this, id, { ...options, seed })
        const afterPrepare = heapMB()
        if (leanSeed.lastReport !== undefined) {
          void recordStatus(leanSeed.lastReport, { beforeTrimMB: before, afterTrimMB: afterTrim, afterPrepareMB: afterPrepare })
        }
        return session
      }
      return original.call(this, id, options)
    }
    sessions.prepare = state.patched
    INSTALLS.set(key, state)
    install = state
  }
  install.refs += 1

  ctx.effect(() => () => {
    install.refs = Math.max(0, install.refs - 1)
  })

  ctx.logger?.('lean-seed')?.info?.(`active: keep last ${KEEP_TURNS} turns' streams intact, older assistant streams emptied`)
}

# dsh-astra-mode · DSH 的 Astra 风格持久模式

[![npm](https://img.shields.io/npm/v/dsh-astra-mode.svg)](https://www.npmjs.com/package/dsh-astra-mode)
[![CI](https://github.com/TryWorld2026/dsh-astra-mode/actions/workflows/ci.yml/badge.svg)](https://github.com/TryWorld2026/dsh-astra-mode/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

> 给 DeepSeek Harness（DSH）原生 goal 循环装上一块 **∞ 按钮**、一个 **验收官** 和一副 **刹车**。
> 不是另起一套持久循环，也不接管模型/推理强度：目标和轮次始终由 DSH 原生 goal 服务驱动。

> **0.4.0 定位（实验版 / 自用工具，尚无真实用户验证）**：它是“无人值守跑 DSH goal 时的验收闸门”，不提升模型能力，也不宣称与任何闭源“持久模式”等价。真实模型基准（20 个合成任务 × native/astra × 2 次 = 80 runs，`opencode-go/deepseek-v4.1-flash` via DSH 0.3.0-rc.4）：astra 40/40 隐藏验收通过、0 假完成；native 39/40、1 假完成；门槛 6/6 通过。样本小且单一模型/宿主版本，详见 `bench/report.md` 与“已知限制”。

[English README](./README.en.md)

![DSH 桌面端 0.2.1 真实运行：模型修好 cube 函数，验收退出码 0、耗时 754 ms、0 次失败](docs/screenshots/verified-panel.png)

> 0.2.1 真实运行（DSH Desktop 0.3.0-rc.4 · Windows · DeepSeek V4.1 Flash · OpenCode Go，已裁去左侧栏）：点一下 ∞，在普通输入框发出任务；模型修好 `.e2e-real/demo/cube.cjs` 后请求完成，闸门实际运行 `node .e2e-real/demo/verify.cjs`，退出码 0、754 ms、0 次失败。仅收起面板后的“一键待命”状态见 [另一张截图](docs/screenshots/one-click-pending.png)。

▶ **[看 30 秒演示](docs/assets/demo.mp4)**（1280×720，无声，可直接下载或内嵌） · 🌐 **[在线落地页](https://TryWorld2026.github.io/dsh-astra-mode/)**（安装、机制、真实运行与边界）

[![30 秒演示封面：模型改代码，闸门看结果](docs/assets/demo-poster.png)](docs/assets/demo.mp4)

## 它解决什么

DSH 0.3 自带的 goal 模式已经会“自己续跑”：你设一个目标，它一轮轮让 agent 往下干。但官方把两件事留给了未来：**自动化验收**与**预算/停滞控制**。于是常见情况是：

- 模型觉得“差不多了”，调用 `update_goal(action="complete")` 就真的算完成了；
- 它原地打转、反复读文件，轮数照烧，没人喊停；
- 你不知道它已经跑了多久，也没有一个明显的“进入持久模式”的开关。

`dsh-astra-mode` 不改 DSH 的目标驱动逻辑，只在外围补上三样：

| 能力 | 做法 |
| --- | --- |
| **∞ 开关** | 点一下输入区底部工具栏的 `∞ 持久模式` 进入待命，然后像平常一样在对话框发任务：这条消息自动成为 DSH 原生 goal 的目标，不用先开弹窗填表 |
| **机器验收闸门** | 拦截模型对 `update_goal` 的 `complete` 调用：先在会话工作目录跑你的验收命令（如 `npm test`），退出码 0 才放行；失败则拒绝完成并把退出码、耗时与输出尾部交还给模型继续修 |
| **刹车** | 墙钟上限到点自动暂停；连续 N 轮没有任何写工具成功执行则判定“原地打转”自动暂停；暂停后只能由你点“继续” |

“完成”由测试说了算，不由模型说了算。

0.4.0 追加的保障：

- **模型报“受阻”不再静默结束**：`update_goal(blocked)` 被闸门转成原生暂停（原因 `model-blocked`），由你决定继续、强制完成或清除。
- **冻结验收基线**：武装/继续时记录验收命令、工作目录、git HEAD 与受保护测试/夹具/配置/脚本的 sha256；模型改动它们想绕过验收会被拒绝并暂停（`baseline-changed`）；缺少基线的记录暂停为 `baseline-missing`；点“继续”即按当前文件重新冻结。
- **工作区快照与一键回滚**：非侵入式 git 快照（不改你的 index/refs/stash）；面板查看相对快照的改动文件，并可回滚（先暂停运行中的目标）。
- **记录损坏/丢失 fail-closed**：主记录 + `.bak` + `session→goalId` 所有权索引；两处都坏或记录丢失时拒绝放行完成并尽力暂停仍 armed 的原生目标。
- **插件卸载/禁用/宿主崩溃**：暂停所有仍 active+armed 的托管目标，重启后不会自动续跑。

## 安装

要求：DSH `>= 0.3.0-rc.1 < 0.4.0`，web / desktop profile（需要 Web UI）。

```bash
# Web/CLI profile：从 npm 安装
dsh plugin --profile web add dsh-astra-mode

# Web/CLI profile：从本地 tarball 安装（离线/开发）
npm pack
dsh plugin --profile web add ./dsh-astra-mode-0.4.0.tgz

# DSH 桌面端：打开 插件 → 添加插件，填入 dsh-astra-mode、Git 仓库地址或本地路径，启用后重启
# （桌面 profile 由 Electron 管理，不能直接用 dsh plugin CLI 写入）
```

GitHub 仓库：<https://github.com/TryWorld2026/dsh-astra-mode>（从 Git 仓库安装时，`npm install` 的 `prepare` 脚本会构建 `dist`）。

安装后重启 DSH 对应 profile。在 DSH 0.3.0-rc.4 的隔离 web profile 上已用 `scripts/mock-llm.mjs`（本地 OpenAI 兼容脚本模型）走通完整失败/刹车链路：验收首次失败拒绝 → 连续 3 轮无进展自动暂停 → 人工恢复 → 再次验收通过。桌面 DSH 0.3.0-rc.4 上另用真实模型走通了完整流程：点击 ∞ 只进入待命、不弹面板 → 普通对话框发送修 bug 任务 → 插件自动创建原生 goal → 模型修改文件并调用 `update_goal(complete)` → 闸门实际运行验收命令。0.2.1 的两次真实复验分别覆盖了：① 连续失败自动暂停 → 人工恢复 → 故意失败的验收被拒绝 → 模型继续修 → 第三次验收 exit 0、815 ms 通过；② 从新建会话开始的一键待命到验收通过，exit 0、754 ms、0 次失败（见 [CHANGELOG](CHANGELOG.md)）。

界面开关是输入区底部工具栏（`conversation.input.left`，与 `完全权限`、`+` 同排）里的紧凑分段控件：左边 **∞ 主按钮**负责一键待命/取消、点击状态文字打开面板，右边 **⌄ 高级选项**直接打开表单或状态。主按钮按状态着色（灰=关、陶土橙脉冲=运行、琥珀=暂停/未验收、绿=已验收、红=阻塞）。颜色用 `light-dark()` 跟随宿主注入的 `color-scheme`，不跟操作系统主题硬拼；面板与控件左边缘对齐，不盖住左侧导航栏。

## 使用

1. 打开任意会话（等当前回复结束），在输入区底部工具栏点一下 **`∞ 持久模式`**。主按钮变成陶土橙色的 **`∞ 待命中`**，不会弹面板。
2. 像平常一样在对话框里说出任务并发送。这条普通用户消息同时成为 DSH 原生 goal 的 objective（原文会保留为你的正常用户回合，不会变成隐藏指令）。再点一次 **∞** 主按钮可取消待命。
3. 想给一键创建的目标自动配验收命令：到 **设置 → Astra 持久模式** 填入 **默认验收命令**（例如 `npm test`）；它会在每个新目标完成前自动运行。留空则只续跑和刹车。验收超时、墙钟、无进展轮数、最大轮数以及**连续验收失败上限**也在设置页改默认值。
4. 需要一次性指定不同的目标、验收命令或刹车参数时，点右侧的 **⌄（高级选项）** 打开完整表单：填目标、验收命令与高级设置后点 **开始持久模式**。运行中/暂停/被阻塞时，点 **∞ 主按钮**可查看状态面板。
5. 运行期间主按钮显示状态与已运行时间（过长自动省略）；面板里能看到当前轮次、上次验收结果（通过/失败、退出码、耗时、输出尾部）与累计失败次数。**已验收完成**后，点主按钮可以为下一条消息重新进入一键待命；点 **⌄** 查看上次验收卡与清除记录。
6. 你可以随时 **暂停 / 继续 / 清除**；**强制完成** 需要二次确认，会跳过验收并记录为“人工确认完成”。

一键待命的细节：只有空闲会话能开启；当前仍有回复生成时先等它结束。下一条真正的用户消息被接收时，若已有未完成/暂停的原生 goal 或插件管理的未结束目标，自动创建会报错而不会改动旧目标；已经验收/人工完成/未验收完成或已清除的旧记录不阻挡新目标。待命状态只存在进程内存，重启后不会自动挂起。附件消息没有文本时用固定目标“完成我在本会话中发送的任务（含附件）。”，超长文本截断到 8000 字符。

## 行为细节

### 验收闸门

- 触发点：`tools/pre-execute` 钩子中，`exec.name === 'update_goal'` 且参数 `action === 'complete'`，并且该会话有由本插件托管的运行中目标、配置了验收命令。
- 执行：通过 DSH 的 shell 服务在会话工作目录运行命令，超时默认 600 秒，到期 `onExpiry: 'kill'`；输出保留尾部 2000 字符（配置常量）。命令继承原会话的沙箱策略（如“完全权限”会话可写工作区），与模型自己的工具权限一致；只读会话里的验收仍是只读，需要写入的验收应改用只读检查或在有权限的会话中运行。
- 通过条件：shell 正常返回、`exitCode === 0`、未超时、未取消。通过则记录 `verifiedBy = gate`，放行完成，状态为 **已验收完成**。
- 失败：本次 `complete` 被 `deny`，模型收到工具错误（含退出码/超时/取消状态与输出尾部），目标保持 active，官方循环继续。失败输出本身也算本轮有进展，并清零连续无进展计数，避免刚拿到报错就被刹车。同一次失败会让**连续验收失败计数 +1**；验收通过则清零。零退出码放行后，若原生 `update_goal` 最终仍报错，插件会撤销本次“闸门已放行”标记，不把之后的人工完成误记为已验收。
- 没有 shell 服务或验收命令无法执行，同样按失败处理，不会静默放行。
- 若目标在 DSH 原生入口（或别的途径）被完成，插件不会重新打开它，而是把状态标成 **已完成 · 未验收** 并给出提示；你始终是最终决定者。
- 模型本轮不调用 `complete` 就不会触发闸门——闸门是“宣布完成时的守门员”，不是持续运行的裁判。

### 刹车

- **墙钟**：从目标 armed（创建成功或你点“继续”恢复）开始计时，到点后调用官方 `pause`。点“继续”后重新计时。DSH 重启后原生目标默认 disarmed，计时器随之休眠，不会在后台偷偷继续。
- **停滞**：每个 goal 轮次开始时结算上一轮——只要该轮有任意一次成功的写工具调用（默认 `write`、`edit`、`apply_patch`、`str_replace_editor`），连续无进展计数清零，否则加一；达到上限即调用官方 `pause`。成功的验收运行会重置停滞计数。
- **连续验收失败**：同一目标连续 N 次验收未通过（退出码非 0、超时、取消、缺少 shell 等都属于未通过）后自动调用官方 `pause`，暂停原因记为 `verify-failures`。默认上限 3 次；设置 0 可只报告失败而不自动暂停。每次验收通过清零计数，用户点“继续”也会把连续计数清零（历史累计失败次数保留）；每次失败仍逐次计数，不会因为画面暂停就无限刷模型。
- 停滞检测是启发式的：只认写工具成功返回，不解析 diff，也不把 shell 命令里的副作用算作进展。只读分析型目标、或只靠脚本改文件的目标可能被误判；可调大阈值、改名单位或设 0 关闭。墙钟是硬上限。
- 本版没有 token / 费用预算，只有时间与轮次刹车。

### 与 DSH 原生目标的关系

- 状态（phase、activation、roundsStarted、revision）始终从 `ctx.goals.get(agent)` 读取并在 goal 事件后同步，插件不维护第二套目标状态机。
- 插件自己的持久记录只保存托管配置、暂停原因、最近一次验收结果与推进计数，按 `DSH_HOME` 落在插件数据目录。
- DSH 原生目标卡片、“清除”“编辑”等入口照常可用。你在原生入口暂停/清除后，插件会在下一次事件或刷新时对齐。
- 不修改模型选择、推理强度、系统提示主体或其他插件；仅在开启“向模型注入验收提示”且托管目标运行时追加一小段运行时提示，说明完成前会自动运行验收命令。

## 配置

全局默认值可在 **设置 → Astra 持久模式** 修改，也可直接调后台接口（需 DSH Web 会话认证）：

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `maxWallMinutesCeil` | 1440 | 单次墙钟上限的最大可配分钟数 |
| `maxStallRoundsCeil` | 50 | 连续无进展轮数上限的最大可配值 |
| `maxGoalRoundsCeil` | 256 | 最大轮数上限的最大可配值 |
| `maxVerifyFailuresCeil` | 20 | 连续验收失败上限的最大可配值 |
| `verifyTimeoutCeilMs` | 3600000 | 验收超时上限 |
| `defaultMaxWallMinutes` | 90 | 新建目标默认墙钟（0 关闭） |
| `defaultMaxStallRounds` | 3 | 新建目标默认无进展轮数（0 关闭） |
| `defaultMaxGoalRounds` | 64 | 新建目标默认最大轮数 |
| `defaultMaxVerifyFailures` | 3 | 新建目标默认连续验收失败上限（0 关闭） |
| `defaultVerifyCommand` | `''` | 一键待命/面板创建时默认使用的验收命令；空则不启用闸门 |
| `verifyTimeoutMs` | 600000 | 默认验收超时（毫秒） |
| `verifyOutputTailChars` | 2000 | 验收输出尾部保留字符数 |
| `progressTools` | `write, edit, apply_patch, str_replace_editor` | 视为进展的官方工具名 |
| `promptHint` | `true` | 是否向模型说明验收闸门 |

后台接口挂载在 `/api/plugins/astra-mode`：

- `GET  /state?sessionId=…` — 当前会话托管状态（无活体 agent 时 404 `AGENT_NOT_FOUND`）
- `GET  /config` · `POST /config` — 读取/保存默认值
- `POST /arm` — `{sessionId, objective, verifyCommand?, maxWallMinutes?, maxStallRounds?, maxGoalRounds?, maxVerifyFailures?, verifyTimeoutMs?}`
- `POST /pending` — `{sessionId, enabled: true|false}`，开启/取消下一条用户消息的一键待命
- `POST /pause` · `POST /resume` · `POST /clear` — `{sessionId}`
- `POST /force-complete` — `{sessionId, confirm: true}`
- `GET  /events?sessionId=…` — SSE 状态快照流（25 秒心跳）

## 开发

```bash
npm install
npm run typecheck
npm test          # vitest：11 个测试文件、157 个用例
npm run build     # tsup：host ESM → dist/index.js，client CJS（window.__ModuleLoader__）→ dist/client/index.js
npm run check     # typecheck + test + build
npm run e2e:host  # 真实 DSH Web Host E2E（临时 DSH_HOME 安装 dsh 0.3.0-rc.4 + 打包插件 + mock LLM，4 个场景）
npm run bench -- --model mock --mode both --tasks all --repeats 1 --gate   # 基准 harness 冒烟
# 真实模型基准（缺凭据以 BENCH_MISSING_CREDENTIAL 退出码 2 拒绝回退 mock）：
#   --provider deepseek 需 DEEPSEEK_API_KEY（默认模型 deepseek-flash）
#   --provider magpie   需 MAGPIE_GATEWAY_KEY（默认模型 opencode-go/deepseek-v4.1-flash）
npm run bench -- --model real --provider magpie --mode both --tasks all --repeats 2 --gate
```

目录结构：

```text
src/
  index.ts                 host 入口：配置、订阅 goal 事件、注册工具钩子/提示、挂载 HTTP
  host/governor.ts         核心：托管记录、验收闸门、墙钟/停滞刹车、状态快照
  host/http.ts             /api/plugins/astra-mode 路由与 SSE（基于 DSH webServer）
  host/store.ts            插件数据目录持久化（原子写、.bak 备份、所有权索引、schema 迁移）
  host/baseline.ts         验收基线冻结与漂移检测（受保护文件 sha256 + git HEAD）
  host/workspace.ts        git 工作区非侵入式快照、改动摘要与回滚
  client/index.tsx         注册 conversation.input.left 与 settings.section 槽位
  client/AstraDock.tsx     ∞ 按钮与弹层
  client/AstraSettings.tsx 设置页
  client/api.ts            后台 client 请求与 SSE 订阅
  client/styles.ts         样式注入（引用计数）
  shared/                  类型、默认配置、错误、中英文文案
tests/
  unit/                    基线、存储、工作区、默认配置单元测试
  integration/             governor / http / plugin 集成与对抗性回归测试
  client/                  API、一键待命、弹层与设置组件测试
e2e/                       真实 DSH Web Host 自动化 E2E（run-e2e.mjs + harness.mjs + fixtures）
bench/                     20 任务外部基准、门槛评估与报告（run-benchmark.mjs、evaluate.mjs、tasks.mjs）
scripts/mock-llm.mjs       隔离 E2E / 基准用的本地 OpenAI 兼容脚本模型（非运行时依赖）
```

## 已知限制

- 只支持 DSH 0.3.x；配置结构、HTTP 路由与槽位 API 若在 0.4 变化需要适配。
- 只提供 Web UI 入口（`conversation.input.left` / `settings.section`），无 TUI 界面；后台 API 与闸门逻辑不依赖具体 UI。
- 一键待命只针对本会话下一条普通用户文本消息，不持久化，也不会替其他来源（子智能体、定时任务等）建目标。
- 验收命令是你在会话工作目录里授权的任意 shell 命令，请自己保证它安全、幂等、不会在失败时破坏工作区。
- 轮数是 DSH 语义下的 goal 轮次，不等于 token 消耗；目前没有费用上限。
- 真实 DSH Web Host E2E 已脚本化并在 CI 运行（`npm run e2e:host`，mock 模型驱动）；真实模型只在基准的 20 个合成任务上跑过，尚未在真实仓库/真实用户任务上验证。
- 没有按项目区分的验收命令（仅一个全局默认命令）、没有验收命令预检、没有 token/费用预算、没有审计历史。
- 真实模型是否及时调用 `update_goal` 取决于模型行为，验收闸门只在它声明完成时兜底，不能替代模型自身能力；基准侧对隐藏验收脚本做了哈希防篡改，插件侧只保护受保护文件清单内的文件。

## License

MIT

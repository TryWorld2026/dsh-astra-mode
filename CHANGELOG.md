# Changelog

## 0.4.0 — 2026-12-22

### 可信性修复

- **模型“受阻”不再静默结束目标**：`update_goal(action="blocked")` 在托管目标上会被闸门拦截，改为调用原生 `goals.pause` 并记录 `pauseReason.code = "model-blocked"`（保留模型给出的 `blocked_reason`），等待用户点“继续”/“强制完成”/“清除”。自动暂停失败时拒绝本次 blocked 调用并保持目标 active，不会把失败伪装成暂停。
- **冻结验收基线**：武装目标时捕获验收命令、工作目录、git HEAD 以及受保护测试/测试夹具/测试与构建配置/验收命令直接引用脚本的 sha256 清单（记录 schema 升级到 3，旧 schema 1/2 原子迁移并把基线置空）。模型在完成前改动受保护文件、增删受保护文件或切换工作目录，闸门会拒绝完成并自动暂停，原因记为 `baseline-changed`（列出改动文件）；缺少基线的旧记录同样拒绝并暂停为 `baseline-missing`。用户点“继续”即为人工批准：按当前文件重新冻结基线。普通源码改动不触发。
- **关闭/崩溃窗口 fail-closed**：插件卸载/禁用时暂停所有仍为 active+armed 的托管目标（包括磁盘记录中本进程尚未见过的会话，通过 `agents` 服务解析），并把记录写为 `host` 暂停；`verifiedBy = "gate"` 只在当前进程内绑定目标与 revision，崩溃/重启后残留的临时放行会被清除，原生随后完成的目标标记为 `complete-unverified` 而不是 `complete-verified`。
- **工作区快照、改动摘要与一键回滚**：每个目标在武装（或人工继续）时用 git 临时索引（`GIT_INDEX_FILE`）为工作区生成非侵入式快照，不改用户的 index、refs、stash 或 hooks；记录 schema 升级到 4（旧记录迁移时 `workspace = null`）。面板可查看相对上次快照的改动文件；`POST /rollback`（需 `confirm: true`）会先暂停仍在运行的目标，再把工作区恢复到上次快照（还原修改/删除文件，删除快照后新增的非忽略文件）。非 git 目录明确返回 `NO_WORKSPACE_BASELINE`，不会先暂停目标。
- **闸门异常不再放行**：`tools/pre-execute` 钩子内部异常改为返回拒绝（`ASTRA_GATE_ERROR`），不再调用 `next()`；修复原先 catch 中重复调用 `next()` 的风险。
- 状态面板与中英文文案新增 `model-blocked` / `baseline-changed` / `baseline-missing` 暂停原因展示。
- **记录损坏或丢失时 fail-closed**：每条托管记录同时写入 `<record>.bak`，并在 `managed-goals.json` 维护 session→goalId 所有权索引（删除记录时一并清理）。主记录缺失或损坏（坏文件仍隔离为 `.corrupt-*`）时自动从 `.bak` 恢复并写回；两份都不可用时记录读取返回空但保留所有权索引：闸门对 `update_goal(action="complete"|"blocked")` 返回 `ASTRA_RECORD_MISSING`、尽力暂停仍为 active+armed 的原生目标且绝不放行；插件卸载时遍历所有权索引，把记录已丢失的托管目标一并暂停并告警。原生目标没有匹配的所有权索引时保持原有行为。
- 回滚工作区时，若目标此前已被暂停（例如基线漂移暂停），回滚成功后把暂停原因更新为 `user`，避免面板继续展示已被回滚消除的漂移原因。
- **真实 DSH Web Host 自动化 E2E**：新增 `npm run e2e:host`（`e2e/run-e2e.mjs` + `e2e/harness.mjs`），在临时 `DSH_HOME` 中安装固定版本 `@deepseek-ai/dsh@0.3.0-rc.4`、打包安装当前插件、用脚本化 mock LLM 跑四个场景（验收失败重试、模型 blocked 转暂停、基线漂移后 UI 回滚、SIGKILL 重启后 host 暂停且不自动续跑）；`scripts/mock-llm.mjs` 支持 `ASTRA_MOCK_SCENARIO` 步骤脚本与 `$goal` 展开；CI 新增 `e2e-host` job。
- **外部任务基准**：新增 `npm run bench`（`bench/run-benchmark.mjs`、`bench/tasks.mjs` 20 个带隐藏验收的任务、`bench/evaluate.mjs`），对照原生 goal（native）与 astra 模式的隐藏测试通过率、假完成、人工介入、耗时与 token，输出 `bench/report.md`；`--model real` 需要 `DEEPSEEK_API_KEY`（缺失以 `BENCH_MISSING_CREDENTIAL` 退出码 2 拒绝回退 mock），`--gate` 检查覆盖率、假完成、成功率、耗时与人工介入门槛。
- 新增记录备份/坏记录 fail-closed/孤儿 marker 关闭暂停单元与集成测试、真实 Host E2E 与基准测试命令。

### 测试

- 新增模型 blocked → 人工确认暂停、自动暂停失败、基线漂移/缺失/恢复重冻结、命令配置冻结、插件关闭暂停、磁盘记录关闭暂停、崩溃后临时放行失效、空洞闸门异常拒绝等对抗性回归测试。
- 新增 git 工作区快照/回滚单元测试、非 git 目录拒绝回滚、继续时刷新快照、HTTP `/workspace` 与 `/rollback` 校验、面板改动摘要与二次确认回滚测试。
- 新增记录 `.bak` 恢复、双损坏 fail-closed、删除记录清理 marker 与 `.bak`、`dispose` 暂停孤儿 marker 目标、基线漂移回滚后暂停原因更新等回归测试。
- 真实 Host E2E（`npm run e2e:host`）四个场景通过（Windows 本机与 GitHub Actions `ubuntu-latest / e2e-host`），mock 基准冒烟（`npm run bench -- --model mock --mode both --tasks all --repeats 1 --gate`）通过。
- 基准新增 `--provider magpie`（Magpie 网关 `MAGPIE_GATEWAY_KEY`，默认模型 `opencode-go/deepseek-v4.1-flash`）、隐藏验收脚本篡改检测（哈希校验，被改则用原始脚本复验并判该 run 失败）、每 run 落盘与 `--resume` 断点续跑、超时诊断字段；`--model real` 在缺少凭据时仍以 `BENCH_MISSING_CREDENTIAL`（退出码 2）拒绝回退 mock。

### 真实模型基准（0.4.0 成熟门槛）

- 模型与宿主：`opencode-go/deepseek-v4.1-flash`（Magpie 网关 `http://127.0.0.1:3425/v1`）经 DSH `0.3.0-rc.4` Web Host，20 任务 × native/astra 两模式 × 2 repeats = 80 runs，0 超时/0 错误，隐藏验收与插件记录均独立采集。
- 结果（见 `bench/report.md`；报告由本提交前的同一代码以 0.3.0 版本号运行生成）：native 39/40（97.5%）、假完成 1（`url-query-merge`）；astra 40/40（100.0%）、假完成 0、40/40 由闸门验收通过（`complete-verified`）、0 人工介入；中位墙钟 native 29.15s vs astra 25.02s；中位 token 124,303 vs 119,831；总 token 5,529,405 vs 4,776,707。门禁六条全部 PASS（覆盖 20×2×2、假完成 0、成功率不低于 native 且 ≥75%、中位墙钟 ≤2×native、每任务人工介入 ≤ native+0.5）。
- 注意：样本为 20 个合成任务 × 2 次，单一模型与单一 DSH 版本；`bench/report.md` 已替换为真实模型报告。该结果支持把 0.4.0 作为“实验版/自用工具”发布，不等于成熟产品保证：尚无真实用户验证，也没有按项目验收命令、验收预检、费用上限或审计历史。

## 0.2.1 — 2026-12-21

### 修复

- 验收命令现在继承发起验收的会话沙箱策略，而不是回落到部署默认的只读策略。此前在“完全权限”会话里通过 `tools/pre-execute` 放行的验收命令仍可能以只读沙箱运行，任何需要写工作区的验收（例如更新计数文件、生成构建产物、缓存、测试临时文件）都会 `EPERM`；模型自己的编辑工具却能写文件，导致验收假失败并触发连续失败刹车。本版通过可选的 `sandboxPolicy` 服务取回当前会话策略并随 `shell.resolve()` 传入，与同一会话的工具权限一致；只读会话仍受只读限制。
- 解析会话沙箱策略抛错时，按验收失败处理并拒绝本次 `complete`，不静默放行，也不会误触发 shell；补充策略传递、策略解析异常两条回归测试。

### 真实桌面端复验（DSH 0.3.0-rc.4，真实模型）

- 0.2.0 现场复现：一键待命后普通消息自动创建 goal，模型修正 `.e2e-real/project/cube.cjs` 并两次请求完成；验收命令写工作区均 `EPERM`，连续 2 次失败按上限自动暂停（证明闸门与连续失败刹车真实工作，也暴露上面的权限 bug）。
- 0.2.1 修复后：人工点“继续”清零连续失败计数；第 2 次验收在会话权限下成功写入计数并按脚本返回退出码 1（临时验收服务失败），闸门拒绝完成并把输出交给模型；模型重试，第 3 次验收退出码 0、输出 `cube contract ok on attempt 3`、耗时 815 ms，原生 goal 完成并标记 `complete-verified`，面板显示“已验收完成”。累计验收失败 3 次（含修复前 2 次），`verifiedBy = gate`。
- 8 个测试文件、118 个用例通过；`npm run check` 通过。

## 0.2.0 — 2026-12-21

### 可靠性

- 新增**连续验收失败刹车**：同一目标连续 N 次验收未通过（退出码非 0、超时、取消、无法执行均计入）自动调用官方 `goals.pause`，暂停原因记录为 `verify-failures`；默认上限 3 次，可在设置页或每目标高级选项配置，0 关闭。一次验收通过会清零连续失败计数；用户点“继续”也会清零连续计数并保留历史累计失败次数。旧版本只靠“轮次无写工具进展”刹车，反复失败但每轮都调验收的模型可以绕过，本版堵上该缺口。
- 闸门以退出码 0 放行后，如果原生 `update_goal` 最终返回工具错误，会清除临时的“闸门已放行”标记，避免之后原生/人工完成被错误标成“已验收”；自动暂停自身失败时保持目标运行并记录告警，不会把失败伪装成暂停成功。
- 持久记录升级到 schema 2：旧版 schema 1 记录读取时原子迁移（沿用累计失败数，连续失败数从 0 起算，上限取当前配置），不丢失已有托管目标；坏文件仍隔离，不覆盖为看似正常的数据。
- 新增设置页字段“默认连续验收失败上限”，面板高级选项新增每目标覆盖，状态面板显示连续失败进度；验收自动暂停给出专门文案，提示用户继续后如何恢复。

### 验证

- 8 个测试文件、116 个用例通过；新增 schema 1→2 原子迁移、连续失败自动暂停、人类恢复清零、单次通过清零、0 关闭、原生完成失败撤销闸门标记等回归测试。
- 与 0.1.0 相同，支持 DSH 0.3.x Web/desktop，不新增运行时依赖。

## 0.1.0 — 2026-12-21

首个公开版本。

### 核心

- 复用 DSH 原生 `ctx.goals` 与 goal round driver，不另建循环；状态从 `ctx.goals.get(agent)` 与 goal 事件实时同步。
- 验收闸门：在 `tools/pre-execute` 拦截模型对 `update_goal(action="complete")` 的调用，在会话工作目录运行验收命令；退出码 0 才放行。失败时拒绝完成，并把退出码、耗时与输出尾部作为工具错误交还给模型继续修。
- 墙钟刹车与连续无进展轮次刹车：到点调用官方 `goals.pause`，只能由用户继续；继续后重新计时。成功或失败的验收都会结算一轮并重置停滞计数。
- 界面：∞ 胶囊、状态面板（创建、查看、暂停、继续、清除、二次确认强制完成）与设置页（默认刹车、验收超时、进展写工具名单、验收提示开关）。
- 中英文界面与提示；数据持久化在插件数据目录，配置与每会话记录分离。

### 一键待命与默认验收命令

- ∞ 主按钮改成真正的一键开关：会话空闲时点一下进入待命，直接在普通对话框发任务，无需先打开面板填表；下一条用户文本会自动成为原生 goal 的 objective，原文仍作为普通人类回合执行。
- 待命可再次点击取消；忙碌、已有未完成目标、空消息与附件消息、超长目标均有明确处理。待命只在进程内存，不跨重启。
- 设置页新增 `defaultVerifyCommand`（默认验收命令）；一键创建的目标自动携带该命令作为验收闸门，留空则不设闸门。
- 胶囊右侧保留「高级选项」入口：仍可一次性地填写目标、验收命令、墙钟、停滞轮数、最大轮数，并查看完整状态面板。检测到验收失败/冲突时在胶囊旁显示可读提示。
- 开关挂到输入区底部工具栏 `conversation.input.left`（与权限、`+`、模型控件同排），改为「∞ 主按钮 + ⌄ 高级选项」紧凑分段控件；状态面板与控件左边缘对齐，不盖住左侧导航栏。颜色改用 `light-dark()` 跟随宿主 `color-scheme`。
- HTTP 新增 `POST /api/plugins/astra-mode/pending`，状态快照新增 `pending` 与 `config.defaultVerifyCommand`。
- 验收通过后若模型再次调用 `update_goal(complete)`，闸门返回明确的“目标已完成、无需再次完成”而不是误导性的暂停提示。

### 验证与发布

- 8 个测试文件、107 个用例通过；集成测试使用真实 cordis / dsh-goal / dsh-tools / dsh-system-prompt，客户端用 happy-dom 与 Testing Library。
- 在 DSH 0.3.0-rc.4 隔离 web profile 验证插件进入组合配置、`/api/plugins/astra-mode` 返回预期状态、`client.js` 与 sourcemap 被服务；用 `scripts/mock-llm.mjs` 走通验收失败拒绝 → 连续 3 轮无进展自动暂停 → 人工恢复 → 验收通过的完整失败/刹车链路。
- 桌面 DSH 0.3.0-rc.4 上通过插件管理器安装并启用，用真实模型走通一键流程：点击 ∞ 只进入待命、不弹面板 → 普通对话框发送修 bug 任务 → 插件自动创建原生 goal → 模型修改文件并请求完成 → 验收命令退出码 0 → 显示“已验收完成”。
- 中英文 README 含真实界面截图（裁剪隐私侧栏），截图随 npm 包分发；修正桌面端安装说明（走应用内插件管理器，CLI 仅用于 Web/CLI profile）。
- 新增 GitHub Actions 在 Ubuntu 与 Windows 上测试 Node 20/24；`.gitignore` 排除本地 E2E 夹具与内部规划稿。
- `package.json` 补齐仓库元数据与 `prepare` 构建脚本（从 GitHub 直接安装时也会构建 `dist`）；`npm ci` 可重复安装并完成类型检查、测试与构建。

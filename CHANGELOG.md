# Changelog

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

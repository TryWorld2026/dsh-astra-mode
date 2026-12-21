# dsh-astra-mode 0.2.1 发布包

这个目录放的是发布素材和可直接粘贴的文案，不是插件运行时的一部分。插件本体的版本仍是 `0.2.1`，没有因为补物料而改代码或重新发版。

## 发布入口

| 入口 | 地址 | 状态 |
| --- | --- | --- |
| 在线落地页（含演示视频） | https://tryworld2026.github.io/dsh-astra-mode/ | 由本仓库 `docs/` 目录发布 |
| GitHub | https://github.com/tryworld2026/dsh-astra-mode | 公开仓库，MIT |
| npm | https://www.npmjs.com/package/dsh-astra-mode | `latest` = `0.2.1` |
| GitHub Release | https://github.com/tryworld2026/dsh-astra-mode/releases/tag/v0.2.1 | 附 `dsh-astra-mode-0.2.1.tgz`（270,484 字节） |

npm 上的 `0.2.1` tarball 是发布当时的构建与 README；之后补的演示、落地页与新版首屏图在 GitHub 和 Pages 上，不回写成已发布的 npm 版本。

## 30 秒演示

- 成片：`docs/assets/demo.mp4`，1280×720、30 fps、30.000 秒、H.264 High / yuv420p、787,761 字节、无音轨。SHA-256 `5169E4261C8A6F9172B02F4BD0A602019F12521DCC95A9CCC3F5A802AF212451`。
- 封面：`docs/assets/demo-poster.png`，1280×720。
- 分镜、每段素材来源和不能改错的事实：`launch/30s-demo-storyboard.md`。
- 它是用 0.2.1 真实运行截图加后期动效做的。12.6–18.0 秒的“拒绝完成”是画面标注清楚的机制示意，不是真实拒绝录屏；真实运行通过的 754 ms / 0 次失败出现在 18.0–23.4 秒。

## 更新后的首屏与商店图

| 文件 | 用途 |
| --- | --- |
| `docs/screenshots/verified-panel.png` | README 首屏、dsh-market 截图：0.2.1 真实完成，exit 0 / 754 ms / 0 次失败 |
| `docs/screenshots/one-click-pending.png` | 待命中状态，工具栏橙色 ∞ |
| `docs/assets/demo-poster.png` | 16:9 视频封面；也是根目录 `screenshots.json` 的第一张 |
| `docs/assets/demo-work.png` | 真实工作会话裁片 |
| `docs/assets/icon.png` | 512×512、39,495 字节的方图标，供 dsh-market 条目引用 |

两张 `docs/screenshots/` 图已去掉个人侧栏；原始整窗图只留在本地 `.e2e-real/`，不提交。

## 发布文案

| 文件 | 渠道 | 形态 |
| --- | --- | --- |
| `launch/01-v2ex-linuxdo.md` | V2EX / Linux.do | 技术长帖：动机、三项机制、一次真实运行、0.2.0 权限 bug、安装与边界 |
| `launch/02-xiaohongshu-jike.md` | 小红书 / 即刻 | 两个短帖版本：第一人称做插件的过程、真实运行、非通用外挂的边界 |
| `launch/03-bilibili.md` | B 站 | 主/备选标题、简介与分段时间、标签、置顶评论、动态短文案 |
| `launch/04-english-short.md` | X / Mastodon / LinkedIn / Reddit / Show HN | 英文短帖，技术事实与边界同上 |
| `launch/30s-demo-storyboard.md` | 内部制作 / 审稿 | 30 秒逐段分镜、字幕、素材出处、审稿事实表 |
| `launch/dsh-market/tryworld2026__dsh-astra-mode.yml` | dsh-market 投稿 | 可直接复制到 `data/plugins/` 的候选条目 |
| `launch/dsh-market/README.md` | dsh-market 投稿 | 年龄门槛、时间与提交流程 |

## 各渠道状态（如实）

- **GitHub / npm / Release**：0.2.1 已发布。本次补上落地页、演示和 README 首屏，不重新发版。
- **GitHub Pages**：从 `main` 的 `docs/` 目录发布，落地页与 MP4 都走同一个站。
- **dsh-market**：条目和流程已准备好，但目录 CI 要求仓库创建满 1 天。仓库创建于 `2026-12-21T08:58:52Z`，北京时间最早 **2026-12-22 16:58:52** 才能提交；没有绕过检查提前投。
- **V2EX / Linux.do / 小红书 / 即刻 / B 站 / 英文社区**：本机没有这些平台的登录态或可用发布 CLI，只有成稿。没有代发，也没有编造阅读、点赞或用户反馈。
- **npm 下载量 / GitHub stars**：发布时仍是 0。没有买量或刷数。

## 发布前核对

```bash
npm.cmd run check
git status --short
```

`npm.cmd run check` 会跑类型检查、8 个测试文件共 118 个用例，并重新构建 host/client。演示与页面是静态文件，不参与构建。

线上验收：

```bash
curl -I https://tryworld2026.github.io/dsh-astra-mode/
curl -I https://tryworld2026.github.io/dsh-astra-mode/assets/demo.mp4
curl -I https://tryworld2026.github.io/dsh-astra-mode/assets/demo-poster.png
curl -I https://raw.githubusercontent.com/tryworld2026/dsh-astra-mode/main/docs/assets/icon.png
```

落地页的交互已在本地验证：章节跳转与高亮、安装方式标签切换、键盘左右键、两个复制按钮、窄屏命令换行。真实模型运行证据在 `CHANGELOG.md` 与 `.e2e-real/` 的本地原始截图里；公开仓库只保留去侧栏的图。

# dsh-market 投稿

`tryworld2026__dsh-astra-mode.yml` 是给 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 的候选条目，目标路径是 `data/plugins/tryworld2026__dsh-astra-mode.yml`。

## 现在为什么还不能投

目录的 CI 要求仓库创建至少 1 天。本仓库创建于 `2026-12-21T08:58:52Z`（北京时间 16:58:52），最早可提交时间是 **2026-12-22 16:58:52（北京时间）**。提前提交会被年龄检查拦下。

## 时间到之后的提交流程

```bash
gh repo fork awesome-dsh-plugin/awesome-dsh-plugin --clone=false
git clone https://github.com/<your-gh-user>/awesome-dsh-plugin.git
cd awesome-dsh-plugin
git checkout -b add-dsh-astra-mode
mkdir -p data/plugins
cp <path-to-this-repo>/launch/dsh-market/tryworld2026__dsh-astra-mode.yml data/plugins/
git add data/plugins/tryworld2026__dsh-astra-mode.yml
git commit -m "Add dsh-astra-mode"
git push -u origin add-dsh-astra-mode
gh pr create --repo awesome-dsh-plugin/awesome-dsh-plugin --title "Add dsh-astra-mode" --body "Astra-style persistent mode for DSH: one-click infinity switch, exit-code acceptance gate, and automatic pause brakes. Repository: https://github.com/tryworld2026/dsh-astra-mode"
```

提交前确认：

- 线上图标地址能返回 PNG：`https://raw.githubusercontent.com/tryworld2026/dsh-astra-mode/main/docs/assets/icon.png`。
- 仓库根 `screenshots.json` 里的四张图都已推送到 `main`，其中三张能在 GitHub 上直接打开。
- 仓库的 `package.json`、`repository`、topic 和 README 都还指向当前仓库；npm latest 为 `0.2.1`。
- 条目只有 `url`、`name`、`category`、`description`、`icon`，没有注释；英文描述是一行、以句点结尾。条目省略了 `tarball`，因为从源码安装时 `prepare` 会构建 `dist/`；GitHub Release 仍附带 `dsh-astra-mode-0.2.1.tgz`。
- PR 正文说明这是第三方社区插件，真实运行环境、自动化测试和已知边界都在 README / CHANGELOG 里。

# B 站投稿包

## 视频文件与封面

- 视频：`docs/assets/demo.mp4`，H.264 High，1280×720，30 fps，yuv420p，30.000 秒，无音轨。
- 封面：`docs/assets/demo-poster.png`，1280×720。画面是“测试通过，才算完成。”与真实验收结果 `exit 0 · 754 ms · 0 failures`。
- 分区建议：科技 → 计算机技术 / 软件应用；若没有合适分区，选科技 → 野生技术协会。
- 类型：自制，转载声明不需要勾选。视频全程有画面字幕，无配音；投稿时可在简介开头注明“30 秒无声演示，字幕都在画面里”。

## 标题

主标题（23 字）：

模型说做完了，我让测试把它拦了回去

备选：

- 给 AI 的“完成了”加一道闸门：DSH 持久模式插件
- 让 AI 自己跑，但验收通过才算完成｜30 秒演示

## 简介

给 DeepSeek Harness（DSH）的 goal 模式写了个开源插件 dsh-astra-mode。

点一下输入框底部的 ∞，像平常一样发一句任务。模型自己改代码、自己往下跑；它申请完成的时候，闸门先在项目里真的跑一遍验收命令。退出码是 0 才放行，不是 0 就把报错尾部交还给它继续修。跑太久、原地打转、连续验收失败，还会自动暂停。

30 秒无声演示，字幕在画面里。

00:00 模型说做完了，测试说再改改
00:04 点一下 ∞，直接在对话框说任务
00:08 这句话自动成为原生 goal
00:13 验收闸门：非零退出码就拒绝（机制示意，画面有标注）
00:18 真实运行：DeepSeek V4.1 Flash 改完代码，exit 0 / 754 ms / 0 次失败
00:23 自动刹车：墙钟、无进展、连续验收失败
00:27 安装命令与开源地址

真实运行环境：DSH Desktop 0.3.0-rc.4 · Windows · DeepSeek V4.1 Flash · OpenCode Go。

开源 MIT，118 个自动化测试。支持 DSH 0.3.x 的 Web 与桌面 profile。

落地页（在线看演示、安装和边界）：
https://TryWorld2026.github.io/dsh-astra-mode/

GitHub：
https://github.com/TryWorld2026/dsh-astra-mode

npm：
https://www.npmjs.com/package/dsh-astra-mode

Web / CLI 安装：
dsh plugin --profile web add dsh-astra-mode@0.2.1

桌面版：插件 → 添加插件，填 dsh-astra-mode、Git 地址或本地路径，启用后重启。

说明：验收命令由你提供，会真实执行，并继承当前会话的沙箱权限。插件没有 token 或费用上限；一键待命只在内存里，重启后要重新点一下 ∞。模型不调用完成时，闸门不会把目标判成通过。

#DeepSeek #AI编程 #开源 #Agent #DSH #自动化测试 #独立开发

## 置顶评论

项目在 GitHub / npm：dsh-astra-mode，MIT 开源。视频里 00:13–00:18 的拒绝流程是机制示意；00:00–00:12、00:18–00:30 的待命、工作会话、最终验收结果和刹车参数来自真实运行与界面。真实运行那次 exit 0、754 ms、0 次失败。有问题欢迎在 GitHub 开 issue，带上 DSH 版本、系统和复现步骤。

## 动态 / 短转发

模型说“做完了”，测试说“再改改”。

给 DSH 的 goal 模式写了个开源插件：点一下 ∞ 直接发任务，模型申请完成时先跑验收命令，exit 0 才放行；跑太久、原地打转、连续验收失败会自动暂停。

30 秒演示（无声，有字幕）：https://TryWorld2026.github.io/dsh-astra-mode/

# 回答增强 · Answer Variants for DeepSeek Harness

[![npm next](https://img.shields.io/npm/v/@byebyec/dsh-answer-variants/next)](https://www.npmjs.com/package/@byebyec/dsh-answer-variants?activeTab=versions) [![npm downloads](https://img.shields.io/npm/dm/@byebyec/dsh-answer-variants)](https://www.npmjs.com/package/@byebyec/dsh-answer-variants) [![Check plugin](https://github.com/ByeByeC/dsh-answer-variants/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/ByeByeC/dsh-answer-variants/actions/workflows/checks.yml)

[English](README.md) · [下载公开测试版](https://github.com/ByeByeC/dsh-answer-variants/releases/tag/v0.1.0-rc.11) · [反馈问题](https://github.com/ByeByeC/dsh-answer-variants/issues)

给 DeepSeek Harness 用户的回答版本插件。想缩短一段话，点「修改回复」选个风格就会生成新版，原回答仍可切回。需要重新执行任务时，点「重新回答」并确认，工具可能再次运行。

**修改回复**只改文字。**回答版本**让你随时切换。**每版都能续聊**，切回去时，后面的对话也跟着回来。

<img src="assets/hero.png" width="880" alt="观星通知改写为简洁版，回答下方显示 2/2 和切换按钮">

## 安装

公开测试版 `0.1.0-rc.11`，适配 DSH `0.2.2-rc.5` 和 `0.2.1-rc.5`。已在 macOS Apple Silicon 的 Web 界面验证。其他系统和桌面原生窗口仍需更多反馈。

在 DSH 的「插件 → 添加插件」中输入下面的地址，核对来源后安装并重启。

```text
@byebyec/dsh-answer-variants@next
```

需要固定版本时，输入 `@byebyec/dsh-answer-variants@0.1.0-rc.11`。从 GitHub 安装可用 `github:ByeByeC/dsh-answer-variants#v0.1.0-rc.11`。

也可以下载 [Release 安装包](https://github.com/ByeByeC/dsh-answer-variants/releases/download/v0.1.0-rc.11/byebyec-dsh-answer-variants-0.1.0-rc.11.tgz)。请先打开一次桌面应用，完成初始化后完全退出，再在下载目录执行以下命令并重启应用。使用 Web 版时将 `desktop` 换成 `web`。

```sh
dsh plugin --profile desktop add ./byebyec-dsh-answer-variants-0.1.0-rc.11.tgz
```

已有本地开发版 `@local/answer-variants` 的用户，请先备份插件数据并停用旧版，避免两套插件同时写同一份记录。

## 同一份通知，两种写法

周六晚上七点，大家在湖边小屋集合看星星。<br>
第一稿写得很完整，适合发邮件。<br>
群里只要两句话，点「修改回复 → 简洁」。<br>
页面先切到新版，文字随后逐步出现。<br>
还想调整语气，可以输入「保留时间和地点，说得随意一点」后按回车。<br>
想找回邮件稿，点版本号，选「原始回答」。<br>
切回简洁版，再问「压缩成一条群公告」。<br>
两条对话会分别保留下来。

![从原始通知到简洁版本的流式改写](assets/rewrite.gif)

![在原版和简洁版之间切换，在简洁版续聊](assets/switch.gif)

演示在独立 DSH 环境录制，用虚构通知和本地模拟模型展示实际交互。

| 想做什么 | 操作 |
| --- | --- |
| 只换措辞 | 选择快捷风格立即改写，或输入要求。回车提交，Shift + 回车换行 |
| 保存习惯用语 | 在「风格设置」里管理自定义风格。选择只影响本次，点「设为默认」才跨会话复用 |
| 换一种解法 | 「重新回答」会从原问题开始，确认后可能再次执行工具 |
| 找回以前的结果 | 两个版本起显示翻页按钮。点版本号看要求摘要、时间和「有后续」标记 |
| 改写失败 | 回到原版后可重试或修改要求。中断连接后自动查询状态，不自动重发模型请求 |

<details>
<summary>浅色和深色界面</summary>

![快捷风格和修改要求](assets/quick.png)
![深色模式](assets/dark.png)
</details>

## 使用边界

- 只支持当前分支最后一轮、单次纯文本输入和已完成的文本回答。历史轮可以切换已有版本。切换页面会丢弃未发送附件，插件会先提醒。
- 修改回复会把原问题、当前答案和修改要求交给配置的模型，可能产生费用。请核对改写后的数字、事实和代码。切换版本不会撤销已经执行的文件修改或外部操作。
- 插件在本机保存版本、原问题快照和修改要求。旧宿主上「重新回答」的临时要求可能进入压缩摘要。请勿填写密钥等敏感信息。

详见[兼容性、存储和卸载](docs/compatibility.md)。MIT 开源，保留上游[许可](LICENSE)与[来源说明](NOTICE.md)。

## 本地开发

使用 Node.js 24。在仓库根目录运行以下命令。

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
npm run build
npm pack
```

修改宿主代码后请一并更新 `lib/`，保证 DSH 从 Git 安装时可直接加载。

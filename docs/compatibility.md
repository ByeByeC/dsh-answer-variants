# Compatibility and data

[简体中文](#兼容性和数据)

Tested with DSH 0.3.0-rc.2, 0.2.2-rc.5 and 0.2.1-rc.5 in isolated Web profiles on macOS 26.4 (Apple Silicon), using a mock model. The package declares support for these three DSH versions only.

- **Revise answer** sends a text-only request with no tools once the new page opens. The original stays available if the page fails to open within 15 seconds. Generation has a two-minute limit and accepts up to 120,000 characters across the question, answer and instructions.
- **Rerun turn** replays the question with the agent settings. Older hosts may include temporary instructions in a compacted summary. Keep secrets out of instructions.
- Each branch uses its own DSH session. Wait for generation to finish before switching. Interrupted drafts are discarded. Retry manually after a restart. Check facts, code and links before sharing. Version titles may include your instructions.

## Storage and upgrades

The plugin stores branch relationships, input snapshots, status and instructions under `~/.dsh/answer-variants/` or `ANSWER_VARIANTS_DATA_DIR`. Styles live in `settings/answer-styles.json`. DSH stores session history separately. Quit DSH and back up both locations before upgrading. Use one process per data directory.

Update or remove the plugin in the same profile and restart DSH. Removing the plugin preserves saved data. Disable the local development build before enabling this package.

## Reporting issues

Include the OS, DSH version, Web or desktop profile, steps, expected result and actual result. Use fictional prompts and redact tokens, private paths and conversation data.

# 兼容性和数据

## 测试范围

公开测试版只声明 DSH 0.3.0-rc.2、0.2.2-rc.5 和 0.2.1-rc.5。验证环境为 macOS 26.4 arm64，独立 Web profile，模拟模型。宿主服务、页面和版本文件使用真实实现。没有对 Windows、Linux 或真实供应商逐个验收。

- 修改回复使用独立的文本生成请求，工具列表为空。页面挂载后才发起生成。若 15 秒未确认页面打开，保留原回复。生成上限两分钟，问题、回答和要求合计最多 120000 字符。
- 重新回答会重放原问题并继承 Agent 设置。优先使用宿主的请求级指导接口，旧宿主回退到临时系统提示，压缩发生时可能保留指导。实验目录中的测试实现不替换用户的宿主。
- 生成中禁止换版本。切换通过真实 DSH 会话实现，工具记录和后续消息随所在分支保留。停止或失败会尝试返回原版，未完成的文本不会成为可选版本。应用在生成中重启后需要手动重试。
- 历史版本标题可以包含修改要求的摘要。分享截图前请核对内容。HTTP(S) 链接会做基本一致性检查，事实和代码需自行核对。

## 数据位置

插件默认在 `~/.dsh/answer-variants/` 保存每个逻辑对话的 JSON，包含分支关系、输入快照、运行状态与要求快照。可用 `ANSWER_VARIANTS_DATA_DIR` 指定其他目录。风格保存在该目录的 `settings/answer-styles.json`。快捷列表按当前窗口的最近使用情况排序，最近三条自定义要求只在本窗口对应会话里展示。

宿主会话历史由 DSH 单独保存。备份时退出宿主，同时保留宿主数据和插件目录。不要在多个进程中同时编辑同一数据目录。恢复备份后重启以重建会话索引。

## 升级和卸载

升级前先备份。通过同一 profile 的「插件」页面更新，或用新版 tgz 再次执行安装命令，然后完整重启。卸载时在同一页面移除插件并重启，插件不会主动删除历史数据。不要同时启用旧的本地开发包与本包。

## 反馈

请附上 DSH 版本、操作系统、Web 或桌面、可复现步骤、期望和实际结果。只使用虚构问答，移除页面 URL 中的令牌、真实会话内容、绝对路径和密钥。不要上传原始日志或个人会话目录。

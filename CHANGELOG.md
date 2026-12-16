# Answer Variants · 回答增强

## 0.1.0-rc.12 · Public preview · 公开测试版

Added DSH 0.3.0-rc.2 to the supported versions after verifying installation, revisions, reruns and follow-ups in DSH Web.

新增对 DSH 0.3.0-rc.2 的支持，已在 Web 版验证安装、改写、重新回答和续聊。

## 0.1.0-rc.11 · Public preview · 公开测试版

The English guide now opens by default, with English screenshots and demos. The full Chinese guide retains its original examples. Plugin behavior is identical to rc.10.

默认展示英文说明和英文演示，保留完整中文版及原有示例。插件功能与 rc.10 一致。

## 0.1.0-rc.10 · Public preview · 公开测试版

Added npm preview instructions, badges and automated publishing to the next channel.

- 新增 npm 测试版安装说明、版本和下载量徽章，保留 GitHub 和离线安装方式。
- 通过 GitHub Actions 校验版本、构建和测试，再向 npm 的 `next` 标签发布测试版。
- 插件运行代码与 rc.9 一致。

## 0.1.0-rc.9 · Public preview · 公开测试版

Enabled public distribution and indexing. Added desktop setup steps.

- 移除包的私有标记，支持 npm 公开分发和插件市场索引。
- 补充中英文安装说明、版本与下载量徽章，以及桌面端首次安装步骤。
- 插件运行代码与 rc.8 一致，保留已有的版本和续聊记录。

## 0.1.0-rc.8 · Public preview · 公开测试版

Introduced streaming revisions, version switching, separate follow-ups and saved styles.

- 从最后一条回答直接选择风格或输入修改要求，切换到新版后流式生成。改写不执行工具，重新回答需要确认。
- 只有一个版本时隐藏翻页。版本列表显示来源、要求摘要、时间和后续对话标记。修改失败可重新编辑要求。
- 增加附件确认、风格默认值设置和状态重连。优化加载与重启恢复，修复链接末尾标点、重复提问和连续停止后的状态问题。

适配范围与限制见[兼容性说明](docs/compatibility.md)。

# NOTICE — 来源与改造范围

本项目从 [linanbuan/dsh-session-retry](https://github.com/linanbuan/dsh-session-retry)
（MIT，提交 `d7f4c29fd781aba395db56b7754b029840eef05f`，2026-10-11）的**插件入口与操作栏集成思路**起步，
但上下文内核是重写的，不是它的 fork：

## 保留/沿用的部分

- DSH bundle 形态：`package.json` 的 `dsh.bundle.patch` + `dsh.client`，`cordis.patch.yml` 一行 insert；
- 浏览器侧注册 `conversation.chat.assistant-actions` 的方式（`window.__ModuleLoader__.load` + `slots.register`）；
- 宿主侧用 `ctx.connection.fetch.register` 在共享 `/api` 通道注册路由。

## 未沿用/重写的部分

- session-retry 的核心是"登记影藏计划 + 下一请求补写空 system 节点"；
  本项目改为"真实分支 + 活动分支选择 + CAS"，见 [architecture-decision](docs/compatibility.md)；
- 版本目录、运行记录、原子持久化、恢复状态、指导 section 生命周期均为新代码；
- 没有复制它的 `retryTargets` / `shadowPlan` 实现。

## 第三方许可

- DSH（DeepSeek Harness）为 MIT；本项目的图标与提示样式没有直接复制其源码，
  交互形态参考其原生动作条（MIT）。
- 仓库内的测试固定数据（`BASE_GO_71`、`ANSWER_A_17` 等）均为自造标记。

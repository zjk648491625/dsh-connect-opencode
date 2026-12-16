# @zjk01/dsh-connect-opencode

把本机已登录 **OpenCode CLI** 的模型作为常规模型接入 DeepSeek Harness（DSH）。

- OpenCode 负责推理，并在会话工作目录里运行它自己的工具（shell、读写文件等）；
- Harness 负责对话上下文、技能、调度与其余工具层；
- 模型来源由 OpenCode 侧鉴权决定：OpenCode Zen（`opencode/*`，含免费模型）、GitHub Copilot（`github-copilot/*`）等，凡是 `opencode models` 能列出的都会出现在 DSH 模型选择器里。

> 这不是“第二意见/独立代码审查”类插件，也不接管工具调用；插件只做模型接入。

## 前置条件

1. 已安装 OpenCode CLI，且 `opencode models` 能列出模型（即已完成登录）：

   ```powershell
   opencode --version
   opencode auth list
   opencode models
   ```

2. DSH 版本 `>=0.2.1-rc.2 <0.4.0-0`，Node `^24.22.3 || >=26.13.1`。

## 安装

```powershell
npx dsh plugin --profile desktop add @zjk01/dsh-connect-opencode
```

也可以在设置页的插件市场里安装。首次装载后，在 **设置 → OpenCode** 打开开关即可在模型选择器中使用。

## 推理强度

支持。OpenCode 用 `-m provider/model#variant` 选择推理档位，本插件把 DSH 的推理强度直接映射过去：

- 按模型名推断可用档位（`low` / `medium` / `high`，强推理模型另有 `xhigh` / `max`）；
- 非推理模型（embedding、老模型等）不显示档位，不会强行传参；
- DSH 发来的 `reasoning_effort` 会换算成该模型支持的档位——超出的会向下夹到最接近的一档，`off` 则不传后缀。

选好模型后，聊天框的模型选择器里就能选推理强度。

## 工作方式

- 插件在 `127.0.0.1` 上起一个仅本机可见的 OpenAI 兼容桥；
- DSH 每轮把完整对话扁平化为一条带角色标记的消息，通过 stdin 交给 `opencode run --format json`，因此不会触碰 Windows 命令行长度上限；
- OpenCode 的 JSON 事件流（文本增量、工具事件、用量）被翻译回 OpenAI 流式分块；
- 若模型直接给出可解析的 `{"name","arguments"}` 调用意图，也会转成标准 `tool_calls` 交回 Harness（best-effort）；
- 会话工作目录从 DSH 的 `working_directory` 系统上下文恢复，OpenCode 的工具就在这个目录里运行；也可以在插件设置里固定一个目录。

## 设置页

- **概览**：CLI 是否找到、版本与路径、模型数量、桥接状态、启用开关；
- **模型**：搜索、勾选隐藏模型、刷新目录；
- **设置**：智能体（`plan` 只读规划 / `build` 编辑）、固定工作目录、连通性测试与路由检查。

插件状态文件：`~/.dsh/state/dsh-connect-opencode/settings.json`。

## 常见问题

- **模型列表为空**：先确认 `opencode models` 在本机可用；若 Zen API key 过期，按 OpenCode 提示在 <https://opencode.ai/console> 更新 key 后重新登录。
- **对话报鉴权错误**：用 `opencode auth list` 检查登录；GitHub Copilot 的 OAuth 由 OpenCode 自动刷新。
- **没有工具能力**：OpenCode 的工具在其自己的 agent 循环里执行，Harness 侧不会重复执行；请确认智能体为 `build`（或 `plan` 允许的只读操作）。
- **改完插件代码没生效**：`file:` 依赖会被复制进 `node_modules`，需同步并重载插件（或重启 DSH）。

## 许可

MIT

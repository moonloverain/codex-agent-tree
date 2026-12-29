# Codex Agent Tree · 代理任务树

在 **Codex 桌面端的右侧栏**里看每个代理正在做什么。点任意节点就能派发子任务，双击「打开对话」查看它的输出。主聊天继续工作，任务树不会把进度刷进正文。

[安装](#安装) · [使用说明](docs/使用说明.md) · [可选的 Windows 图标](windows/README.md) · [下载发行包](https://github.com/moonloverain/codex-agent-tree/releases/latest) · [English](#english)

| 追踪三层任务 | 直接派发子任务 | 只引用选中的回答 |
| :---: | :---: | :---: |
| ![主代理、计算复核、数据核查三层节点和实时状态](docs/tree-example.png) | ![创建独立子任务，选择是否跟进](docs/assign-example.png) | ![选取上级回答中与任务有关的一句话](docs/selection-example.png) |

*截图使用虚构的课程报告，界面语言为简体中文。本项目由社区维护，与 OpenAI 无隶属关系。*

## 能做什么

- **浏览大任务树**　滚轮以鼠标位置为中心缩放（30% 至 200%），拖动空白处平移，点百分比回中。支持搜索、按状态筛选和折叠分支。
- **查看协作记录**　在「沟通」页核对委派、汇报和纠偏，点完成卡片查看结果摘要。近期多个代理改动同一文件时，点击提示可定位相关代理。
- **看进度**　切换树图和列表，查看代理关系、任务目标、运行状态和最近操作。工具有用途说明时优先显示目的。侧栏可见时通常每 1.5 秒刷新，隐藏后暂停。
- **分头做事**　从一个节点直接创建独立子任务，继续原任务或追加新要求。创建独立任务不会往上级聊天队列塞入一条派单消息。
- **控制上下文**　发送前选择要带入的背景，引用整段、只摘一句，或关闭自动背景。独立任务有自己的对话记录。
- **让上级跟进**　可选的两个 Hook 会向直属上级提供摘要。上级可以核对进度、在运行中纠偏。也可选择「向上汇报」发送一份明确的报告。

## 安装

面向 **Windows 本地 Codex 桌面端**。需要可运行 `codex plugin` 的 Codex CLI、Git、能通过 `python` 命令启动的 Python 3.11+。插件只用 Python 标准库。读取部分旧版压缩记录还需 Python 3.14+ 或本机 `zstd`。安装前请确认 CLI 和桌面端使用相同的 `CODEX_HOME`。

在 PowerShell 中执行以下两条命令。

```powershell
codex plugin marketplace add moonloverain/codex-agent-tree
codex plugin add agent-tree@codex-agent-tree
```

打开新的本地聊天，在右侧栏点 **新标签页 → 更多工具 → 代理任务树**。不同客户端版本的菜单位置可能不同。已有对话仍在使用旧版服务时，等当前工作完成后再完全退出并重开客户端。

**第一次试用**　打开一个有项目目录的聊天，点主代理卡片的「＋ 子代理」，输入「只读检查 README 中的安装步骤，列出缺少的前置条件」。检查带入的背景，再点「直接启动」。派单会使用当前账号的模型额度，子任务与上级共享工作目录。请避免让两者同时修改同一个文件。

**需要自动跟进时**　请在 Codex 设置的 Hooks 页面自行审核本插件的 `PostToolUse` 和 `UserPromptSubmit`。不信任这两项也能查看任务树和独立派单。上级通常在下一次受支持的工具返回或你提交新消息时收到摘要，空闲时不会被强制唤醒。

### 从 ZIP 安装

从 [Releases](https://github.com/moonloverain/codex-agent-tree/releases) 下载并解压到固定目录，进入含有 `.agents` 和 `plugins` 的仓库根目录，执行以下命令。使用这种方式请保留解压目录。

```powershell
codex plugin marketplace add .
codex plugin add agent-tree@codex-agent-tree
```

### 右上角小图标

普通安装用 Codex 原生侧栏入口。想在窗口右上角保留单独的图标，可以阅读 [Windows 启动器说明](windows/README.md)。该选项需要额外下载仓库、安装 Node.js，并在启动时开启本机调试端口。**只在可信的个人设备上使用。** 不使用此选项也能在侧栏完成全部任务操作。

## 数据和权限

- 本机 MCP 服务从 `CODEX_HOME` 和 `CODEX_SQLITE_HOME` 定位本地会话索引与记录，按当前任务关系读取公开对话、工具活动和状态。能看到的内容取决于客户端实际保存的数据。不会尝试解密隐藏内容。
- 插件使用本机 Codex 应用服务启动和继续任务，工作目录、权限和可用功能受客户端限制。独立子任务可能出现在聊天列表并修改工作区文件。遇到需要额外授权的操作，后台服务不会代替用户批准。
- 模型服务会按当前 Codex 配置处理派单内容、所选片段和进度摘要。请在提交前检查选段。过滤规则无法识别所有机密内容。请勿将密码、令牌或私有项目内容粘贴到公开 Issue。
- 跟进功能会在 Codex 主目录维护 `agent-tree-supervision-codex.sqlite`。其中含任务关系、时间、回执和待投递的意见。不同账号复用同一主目录时，本地记录可能共用。需要隔离时请使用各自的主目录。
- 独立派单依赖可识别的 Windows Codex 运行时，本地索引和侧栏接口可能随版本变化。仅测试了 Windows 环境。远程、云端或没有本机记录的会话可能无法显示。

## 排查、更新和卸载

```powershell
# 查看安装状态，应当能找到 agent-tree 并显示已启用
codex plugin list --marketplace codex-agent-tree --json

# 从 GitHub 更新市场，再安装当前版本
codex plugin marketplace upgrade codex-agent-tree
codex plugin add agent-tree@codex-agent-tree
```

更新后可在 Hooks 页面复核是否有变化。若另一个来源已提供同名 `agent_tree` 服务，请只启用一份。更多使用细节见[使用说明](docs/使用说明.md)。

卸载前请先等独立任务结束。以下命令移除本仓库的插件与市场。插件不主动删除你的聊天、项目文件和独立跟进数据库。

```powershell
codex plugin remove agent-tree@codex-agent-tree
codex plugin marketplace remove codex-agent-tree
```

## English

**Codex Agent Tree** is a community sidebar plugin for local Codex on Windows. It shows a live task hierarchy and tool activity. You can launch independent child threads, review selected context, steer ongoing work and send a report to the immediate parent. The UI is in Simplified Chinese.

Install Git, Python 3.11+ on PATH as `python`, and a Codex CLI with plugin support. Run the two commands under [安装](#安装) and open **More tools → 代理任务树** in a local desktop chat. Review the optional `PostToolUse` and `UserPromptSubmit` hooks yourself if you want parent feedback. Tasks use your configured model provider, may incur charges and share the working directory. The [optional Windows launcher](windows/README.md) enables a loopback debugging endpoint. Skip it on shared or untrusted machines.

[Plugin packaging reference](https://developers.openai.com/plugins/build/plugins) · [Contributing and tests](CONTRIBUTING.md) · [MIT © 2026 moonloverain](LICENSE)

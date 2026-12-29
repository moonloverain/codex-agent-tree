# 可选的右上角图标

这个启动器只做一件事，在 Codex 桌面端的工具栏挂一枚任务树图标。**先安装[主插件](../README.md#安装)。** 如果你已经习惯「更多工具」入口，可以完全跳过本目录。

## 使用前请读

启动器通过 Windows 商店注册的应用入口启动 Codex，打开随机的 **127.0.0.1 本机调试端口**，再用 Node.js 在应用窗口内放置按钮。这是实验性的桌面集成，依赖界面结构，后续版本可能不兼容。

本机调试接口有读取和控制窗口的能力。即使只监听回环地址，同一台机器的其他程序也可能访问它。仅限可信的个人电脑使用。请勿转发端口，不建议在共享电脑或有不可信本地进程的环境使用。退出助手进程不会关闭调试端口，**完全退出 Codex 才会关闭端口**。

## 状态点

当前本地聊天可识别时，图标利用 Node.js 内置 SQLite 接口只读检查子任务关系和状态。橙色表示待处理，红色表示失败，青色表示运行中，蓝色表示最近两分钟有任务完成。状态点不读取聊天正文。无法使用 SQLite 或识别索引时，图标仍可打开侧栏。推荐 Node.js 24。

## 启动

需要 Microsoft Store 版 Codex、Windows PowerShell 5.1 和 Node.js 22.4+，建议使用 Node.js 24。下载并解压完整的[发行包](https://github.com/moonloverain/codex-agent-tree/releases/latest)或克隆仓库。在仓库根目录执行以下命令。

```powershell
# 只读检查，不会重开客户端
powershell.exe -NoProfile -File .\windows\Start-AgentTree.ps1 -Check

# 可选，在桌面创建一个独立快捷方式
powershell.exe -NoProfile -File .\windows\Start-AgentTree.ps1 -CreateShortcut
```

等工作结束，完全退出 Codex（包括托盘），双击 **Codex - Agent Tree** 快捷方式，或执行以下命令。若系统阻止脚本，请遵守本机安全策略并使用主插件原生入口。

```powershell
powershell.exe -NoProfile -File .\windows\Start-AgentTree.ps1
```

- 图标只在工作界面挂载，点击后才打开侧栏。可再执行 `-Check`，`attached` 表示助手报告有图标，`waiting for toolbar` 表示界面未就绪，`inactive` 表示这份启动器没有可确认的运行实例。
- 助手会跟踪该次启动的窗口，处理工具栏重建、账号页面切换和休眠重连。它在本目录写入状态文件 `window-status.json`，只保存诊断数量、进程和连接状态，不写聊天正文。
- 公开版不会关闭已有窗口、安装登录监听器、更改正文宽度或修改官方包。电脑重启或商店更新重开客户端后，可以继续用快捷方式启动。若 Codex 已经打开，可先从「更多工具」使用任务树。
- 移除时完全退出 Codex，删除自己创建的快捷方式，之后用原有图标打开即可。若主插件使用本地目录安装，请保留作为市场来源的目录，或先按主文档卸载。

**English** — This experimental, opt-in helper adds a toolbar icon using a local debugging connection. Other local processes may be able to read or control the window. Use only on trusted personal machines. Fully quit Codex to close that endpoint. The core plugin works without this helper.

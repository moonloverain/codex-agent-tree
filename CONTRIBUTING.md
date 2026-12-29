# 开发和测试

仓库的 `.agents/plugins/marketplace.json` 指向 `plugins/agent-tree`。只有这个插件目录随市场安装。入口由 `.mcp.json` 指定，`cwd` 必须为 `.`，否则某些客户端会在项目目录寻找脚本。

在仓库根目录运行基础测试。使用 Python 3.11+，无第三方 Python 依赖。

```powershell
python -I -B -X utf8 -m unittest discover -s tests
node windows/tests/window-recovery.mjs
node windows/tests/tree-signal.mjs
```

安装了 Chrome 和 Playwright 的开发者还可以运行离线界面测试。请让 Node 能通过本地依赖或 `NODE_PATH` 找到 `playwright`。

```powershell
node tests/sidebar_navigation.cjs
node tests/sidebar_controls.cjs
node windows/tests/window-updates.mjs
```

完整传输测试只支持 Windows，需要可识别的官方 Codex 桌面运行时。它们在临时目录创建隔离的配置和虚构会话，模拟模型服务仅监听本机回环地址。`supervision_transport.py` 中的信任配置仅用于临时合成市场，切勿将它复制到实际的 Codex 主目录。

```powershell
python -I -B -X utf8 tests/queue_transport.py
python -I -B -X utf8 tests/direct_transport.py
python -I -B -X utf8 tests/supervision_transport.py
```

提交前请排除真实会话、令牌、运行日志、本机绝对路径及个人配置。报告问题时请提供 Windows、Codex 和 Python 版本、触发步骤及脱敏后的错误信息。不要上传整个会话目录、身份文件或 SQLite 文件。

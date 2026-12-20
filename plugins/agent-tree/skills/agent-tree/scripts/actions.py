"""Describe recorded operations using public tool metadata, never command output or patch bodies."""
import ast
import json
import re


def norm(value):
    return re.sub("[^a-z]", "", str(value or "").lower())


def leaf(value):
    if not isinstance(value, str) or any(c in value for c in "$@?#=\r\n") or "://" in value:
        return ""
    name = re.split(r"[/\\]", value.rstrip("/\\"))[-1]
    if name in (".", "..") or not re.fullmatch(r"[\w.\- ()\u3400-\u9fff]{1,72}", name):
        return ""
    if re.search(r"(?i)(?:sk-|ghp_|github_pat_|eyJ)[\w.-]{8,}|[A-Za-z0-9]{32,}", name):
        return ""
    return name


def target(verb, path, fallback):
    name = leaf(path)
    return verb + " " + name if name else fallback


def joined(labels):
    distinct = list(dict.fromkeys(label for label in labels if label))
    return "、".join(distinct[:2]) + ("等操作" if len(distinct) > 2 else "")


def search_label(path, query):
    name=leaf(path)
    simple=isinstance(query,str) and re.fullmatch(r"[A-Za-z_\u3400-\u9fff][\w.-]{0,31}",query)
    if simple and leaf(query) and not re.search(r"(?i)passw|secret|token|cookie|bearer|key|密[钥码]",query):
        return (f"在 {name} 中" if name else "") + f"查找「{query}」"
    return f"在 {name} 中搜索文本" if name else "搜索项目文本"


WORDS = re.compile(r"""'((?:[^']|'')*)'|"((?:\\["]|[^"])*)"|([^\s'"|;&]+)|(&&|\|\||[|;&\n])""")
PS_FILES = {
    "get-content": ("读取", "读取文件"), "cat": ("读取", "读取文件"),
    "get-childitem": ("列出目录", "列出目录内容"), "ls": ("列出目录", "列出目录内容"),
    "get-item": ("查看", "查看文件信息"), "test-path": ("检查是否存在", "检查路径是否存在"),
    "get-filehash": ("计算文件哈希", "计算文件哈希"), "remove-item": ("删除", "删除文件或目录"),
    "copy-item": ("复制", "复制文件或目录"), "move-item": ("移动", "移动文件或目录"),
    "mkdir": ("创建目录", "创建目录"), "set-content": ("写入", "写入文件"),
    "add-content": ("追加写入", "追加文件内容"),
}
GIT = {"status":"查看 Git 工作区状态", "diff":"比较 Git 改动", "log":"查看 Git 提交记录",
       "show":"查看 Git 对象", "branch":"查看或操作 Git 分支", "fetch":"获取 Git 远程更新",
       "add":"暂存 Git 改动", "commit":"创建 Git 提交", "rev-parse":"查询 Git 版本或仓库信息",
       "ls-files":"列出 Git 跟踪的文件"}
SHELL = re.compile(r"""^(?:"[^"]*?[\\/](?:pwsh|powershell|cmd|bash|sh|zsh)(?:\.exe)?"|'[^']*?[\\/](?:pwsh|powershell|cmd|bash|sh|zsh)(?:\.exe)?'|(?:[^\s"']*[\\/])?(?:pwsh|powershell|cmd|bash|sh|zsh)(?:\.exe)?)\s+(?:-(?:NoProfile|NoLogo|NonInteractive)\s+)*(?:-command|-[lc]*c|/c)\s+""", re.I)


def python_purpose(source):
    if len(source)>32768: return ""
    try: tree=ast.parse(source)
    except (ValueError,SyntaxError,RecursionError): return ""
    steps, files = [], []
    stack=[tree]
    while stack:
        node=stack.pop()
        if isinstance(node,(ast.FunctionDef,ast.AsyncFunctionDef,ast.ClassDef,ast.Lambda)): continue
        stack.extend(reversed(list(ast.iter_child_nodes(node))))
        if isinstance(node,ast.Assert): steps.append("运行 Python 断言检查")
        if not isinstance(node,ast.Call): continue
        receiver=node.func.value if isinstance(node.func,ast.Attribute) else None
        method=getattr(node.func,"attr",getattr(node.func,"id",""))
        first=node.args[0].value if node.args and isinstance(node.args[0],ast.Constant) else None
        if method in ("memory_info","memory_full_info"): steps.append("查询进程内存")
        elif method=="parse" and isinstance(receiver,ast.Name) and receiver.id=="ast": steps.append("检查 Python 语法")
        elif method=="execute" and isinstance(first,str) and re.match(r"\s*select\b",first,re.I):
            chats=re.search(r"\bfrom\s+(?:threads|thread_(?:items|turns|spawn_edges))\b",first,re.I)
            steps.append("查询本地聊天记录" if chats else "查询数据库")
        elif method in ("read_text","read_bytes","write_text","write_bytes") and isinstance(receiver,ast.Call):
            if getattr(receiver.func,"id",getattr(receiver.func,"attr",""))=="Path" and receiver.args and isinstance(receiver.args[0],ast.Constant):
                path=receiver.args[0].value
                if leaf(path): files.append(target("读取" if method.startswith("read") else "写入",path,""))
    return joined(steps+files)


def inline_script(exe,source):
    if exe in ("python","python3","py"):
        return python_purpose(source) or "运行 Python 脚本"
    syntax=re.sub(r"""//[^\n]*|/\*.*?\*/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60(?:\\.|[^\x60\\])*\x60"""," ",source[:32768],flags=re.S)
    if re.search(r"\b(?:chromium|firefox|webkit)\.launch\s*\(",syntax) and re.search(r"\.(?:locator|frameLocator|goto)\s*\(",syntax):
        return "用浏览器验证页面"
    if re.search(r"\bprocess\.memoryUsage\s*\(",syntax): return "测量 Node.js 内存占用"
    return "运行 Node.js 脚本"


def positional(args, takes_value=(), *, case_sensitive=False):
    values, skip = [], False
    for word in args:
        if skip:
            skip = False
        elif (word if case_sensitive else word.lower()) in takes_value:
            skip = True
        elif not word.startswith("-"):
            values.append(word)
    return values


def command_parts(words):
    if not words:
        return "运行终端命令"
    exe = re.split(r"[\\/]", words[0])[-1].lower().removesuffix(".exe")
    args = words[1:]
    lower = [a.lower() for a in args]
    if exe in PS_FILES:
        verb, fallback = PS_FILES[exe]
        for flag in ("-literalpath", "-path"):
            if flag in lower:
                i = lower.index(flag) + 1
                return target(verb, args[i] if i < len(args) else "", fallback)
        values = positional(args, ("-encoding","-filter","-include","-exclude","-totalcount","-erroraction","-value","-algorithm"))
        return target(verb, values[0] if values else "", fallback)
    if exe in ("rg","grep","ripgrep","select-string"):
        values = positional(args, ("-g","--glob","-t","--type","-e","--regexp","-f","--file","-A","-B","-C",
                                  "--after-context","--before-context","--context","-m","--max-count","--encoding"), case_sensitive=True)
        if "--files" in lower:
            return target("列出文件", values[0] if values else "", "列出项目文件")
        if exe == "select-string":
            i = next((i+1 for i,v in enumerate(lower) if v in ("-path","-literalpath")), len(args))
            scope = args[i] if i < len(args) else ""
            q=lower.index("-pattern")+1 if "-pattern" in lower else len(args)
            query=args[q] if q<len(args) else ""
        else:
            pos = 0 if any(a in ("-e","--regexp","-f","--file") or a.startswith(("--regexp=","--file=")) for a in args) else 1
            scope = values[pos] if pos < len(values) else ""
            q=next((i+1 for i,v in enumerate(args) if v in ("-e","--regexp")),len(args))
            query=args[q] if q<len(args) else values[0] if pos and values else ""
        return search_label(scope,query)
    if exe == "git":
        values = positional(args, ("-c","--git-dir","--work-tree"))
        return GIT.get(values[0] if values else "", "运行 Git 命令")
    if exe in ("python","python3","py","node","pytest"):
        runtime = "Node.js" if exe == "node" else "Python"
        if exe == "pytest" or ("-m" in args and args[args.index("-m")+1:][:1] in (["pytest"],["unittest"])):
            return "运行 Python 测试"
        if "--check" in args:
            index = args.index("--check") + 1
            return target("检查语法", args[index] if index < len(args) else "", "检查 JavaScript 语法")
        if "-m" in args:
            index = args.index("-m") + 1
            module = args[index] if index < len(args) else ""
            if re.fullmatch(r"[a-zA-Z_][\w.]{0,36}", module) and leaf(module):
                return "运行 Python 模块 " + module
        for flag in ("-c",) if runtime=="Python" else ("-e","--eval","--print","-p"):
            if flag in args and args.index(flag)+1<len(args):
                return inline_script(exe,args[args.index(flag)+1])
        if not any(v in args for v in ("-c","-e","--eval","--print","-p")):
            script = next((a for a in positional(args, ("-x","-w","--require")) if a.lower().endswith((".py",".js",".cjs",".mjs"))), "")
            if leaf(script):
                return target("运行", script, "")
        return "运行 " + runtime + " 脚本"
    if exe in ("npm","pnpm","yarn"):
        task = args[1] if len(args)>1 and args[0]=="run" else (args[0] if args else "")
        return {"test":"运行项目测试", "build":"构建项目", "lint":"检查代码规范",
                "install":"安装项目依赖", "ci":"安装锁定的项目依赖"}.get(task,"运行 "+exe)
    if exe in ("codex","$env:codex_app_runtime_cli_path"):
        if args[:1] == ["plugin"]:
            return {"list":"查询 Codex 已安装插件","add":"安装 Codex 插件","remove":"移除 Codex 插件"}.get(args[1] if len(args)>1 else "", "管理 Codex 插件")
        return "运行 Codex 命令"
    if exe in ("get-process","get-ciminstance","get-wmiobject","tasklist"):
        if exe in ("get-process","tasklist") or any("process" in a for a in lower):
            return "查询 Windows 进程"
        return "查询 Windows 系统信息"
    if exe in ("foreach","for","if","while","try","const","return","write-output","echo"):
        return "运行脚本"
    if exe == "get-command":
        return target("检查命令是否可用", args[0] if args else "", "检查可用命令")
    if exe in ("curl","wget","invoke-webrequest","invoke-restmethod"):
        return "发送网络请求（" + exe + "）"
    if leaf(exe) and re.fullmatch(r"[a-z][a-z0-9_.-]{0,35}",exe):
        return "运行 " + exe
    return "运行终端命令"


def shell_body(command):
    """Return one shell program or an already separated executable and argument vector."""
    if isinstance(command,list):
        if not all(isinstance(x,str) for x in command): return []
        shell = leaf(command[0]).lower().removesuffix(".exe") if command else ""
        if shell not in ("powershell","pwsh","bash","sh","zsh","cmd"): return command
        flag = next((i for i,x in enumerate(command[:-1]) if x.lower() in ("-command","-c","-lc","-ic","/c")),None)
        return command if flag is None else command[flag+1].strip()
    if not isinstance(command,str): return []
    script=command.strip()
    match=SHELL.match(script)
    if match:
        script=script[match.end():].strip()
        if len(script)>1 and script[0] in "\"'" and script[-1]==script[0]: script=script[1:-1]
    return script


_HEADER_LINE = re.compile(r"[ \t]*(?:#|//|(?i:rem)\s+)[ \t]*(.*)")
_MARKER = re.compile(r"(?:目的|purpose)\s*[:：]\s*(.+)",re.I)


def source_header(source):
    """Read only leading comments explicitly addressed to the activity viewer."""
    if not isinstance(source,str): return "",source
    purpose=""
    index=0
    for line in source[:2048].splitlines(keepends=True)[:12]:
        stripped=line.rstrip("\r\n")
        if stripped.strip():
            comment=_HEADER_LINE.fullmatch(stripped)
            if not comment: break
            marker=_MARKER.fullmatch(comment[1])
            if marker and not purpose: purpose=marker[1]
        index+=len(line)
    return purpose,source[index:]


def command_purpose(command):
    body=shell_body(command)
    if isinstance(body,str):
        return source_header(body)[0]
    if body and leaf(body[0]).lower().removesuffix(".exe") in ("python","python3","py","node"):
        index=next((i+1 for i,arg in enumerate(body[:-1]) if arg in ("-c","-e","--eval")),-1)
        if index>=0: return source_header(body[index])[0]
    return ""


def tool_purpose(name,data):
    args=arguments(data)
    name=short_tool(name)
    if name in ("exec_command","shell_command","shell"):
        return command_purpose(args.get("cmd") or args.get("command")) or args.get("justification","")
    if name in ("js","browser","computer","imagegen"):
        return args.get("title") or source_header(args.get("code"))[0]
    return ""


def item_purpose(item):
    if norm(item.get("type"))=="commandexecution":
        return command_purpose(item.get("command"))
    return tool_purpose(item.get("tool") or item.get("name"),item.get("arguments"))


def progress_goal(data):
    labels=arguments(data).get("labels")
    if not isinstance(labels,list) or not 1<=len(labels)<=3 or not all(isinstance(s,str) and 0<len(s)<=100 for s in labels):
        return ""
    if len(labels)==3:
        verb=labels[0].removeprefix("正在")
        if labels[1] in ("已"+verb,"已经"+verb) or (labels[0].endswith("ing") and labels[1].endswith("ed")):
            return (verb+("" if labels[0].startswith("正在") else " ")+labels[2]).strip()
        return "、".join(labels)
    if len(labels)==2 and not (labels[1].startswith(("已","完成")) or labels[1].lower().endswith("ed")):
        return "、".join(labels)
    return labels[0].removeprefix("正在")


def command_summary(command, parsed=()):
    native = []
    for a in parsed if isinstance(parsed,list) else ():
        if not isinstance(a,dict): continue
        k = norm(a.get("type"))
        path = a.get("path") or a.get("name")
        if k == "read": native.append(target("读取",path,"读取文件"))
        elif k == "listfiles": native.append(target("列出文件",path,"列出项目文件"))
        elif k == "search": native.append(search_label(path,a.get("query")))
        else: break
    else:
        if native: return joined(native)
    script=shell_body(command)
    if isinstance(script,list): return command_parts(script)
    _,script=source_header(script)
    script=script.lstrip()
    if script.startswith(("@'","@\"")):
        pipe = re.search(r"""(?m)^['"]@\s*\|\s*(python3?|py|node)\b""",script)
        return inline_script(pipe[1],script[2:pipe.start()].strip("\r\n")) if pipe else "运行 PowerShell 脚本"
    script = re.sub(r"^\s*\$[\w:]+\s*=\s*[@(]*\s*", "", script.lstrip("& \t"), count=1)
    labels, words = [], []
    in_pipeline=False
    for match in WORDS.finditer(script[:8192]+"\n"):
        separator=match[4]
        if not separator:
            if not in_pipeline: words.append(next(v for v in match.groups()[:3] if v is not None))
            continue
        if words:
            labels.append(command_parts(words))
            words=[]
        in_pipeline=separator=="|"
        if len(labels)>=3: break
    concrete=[label for label in labels if label not in ("运行脚本","运行终端命令")]
    return joined(concrete or labels) or "运行终端命令"


TOOL_LABELS = {
    "prepare_agent_tree_command":"核对代理和上级关系","queue_agent_tree_command":"将已确认的指令或汇报加入队列",
    "run_agent_tree_task":"直接启动或继续独立子任务",
    "read_agent_tree_excerpts":"查找可引用的公开回答","agent_tree_progress_hook":"同步直属子任务的进展",
    "review_agent_tree_children":"复核直属子任务进度","guide_agent_tree_child":"给正在工作的直属子代理纠偏",
    "show_agent_tree":"读取当前聊天的代理任务树", "update_running_summary":"更新聊天进度标题",
    "list_mcp_resources":"列出插件资源", "read_mcp_resource":"读取插件资源",
    "list_mcp_resource_templates":"查询插件资源模板", "list_agents":"查看子代理状态",
    "spawn_agent":"分派子任务", "followup_task":"继续子代理任务", "send_message":"向子代理发送消息",
    "wait_agent":"等待子代理完成", "wait_threads":"等待聊天任务更新", "list_threads":"列出聊天",
    "read_thread":"读取聊天记录", "interrupt_agent":"中断子代理任务", "request_user_input":"等待你的输入",
    "request_user_input_async":"等待你的输入", "request_permissions":"请求操作权限",
    "view_image":"查看图像", "imagegen":"生成或编辑图像", "web_search":"搜索网页",
    "update_plan":"更新任务计划", "curr_time":"查询当前时间", "sleep":"等待指定时长",
}


def arguments(data):
    if isinstance(data,str) and len(data)<=65536:
        try: data=json.loads(data)
        except (ValueError,RecursionError): return {}
    return data if isinstance(data,dict) else {}


def short_tool(name):
    return re.split(r"__|\.", str(name or ""))[-1]


def tool_summary(name,args=None):
    name=short_tool(name)
    args=arguments(args)
    if name in ("exec_command","shell_command","shell"):
        return command_summary(args.get("cmd") or args.get("command"))
    if name=="view_image": return target("查看图像",args.get("path"),"查看图像")
    if name in ("spawn_agent","followup_task","send_message","interrupt_agent"):
        agent=args.get("task_name") if name=="spawn_agent" else args.get("target")
        if leaf(agent): return TOOL_LABELS[name] + "（" + leaf(agent) + "）"
    if name=="read_mcp_resource":
        uri=args.get("uri")
        if isinstance(uri,str) and uri.startswith("ui://") and not re.search(r"[?#]",uri):
            return target("读取插件界面",uri.rsplit("/",1)[-1],TOOL_LABELS[name])
    if name in ("js","browser","computer"):
        title=args.get("title")
        if isinstance(title,str) and re.fullmatch(r"[\w .，、（）()·\-]{2,60}",title) and leaf(title) and not re.search(r"(?i)token|password|cookie|secret|bearer|api.?key|密[钥码]",title):
            return title
        return "执行 " + ("JavaScript" if name=="js" else name) + " 操作"
    if name=="apply_patch": return "修改文件"
    if name in TOOL_LABELS: return TOOL_LABELS[name]
    return "调用 " + name if re.fullmatch(r"[a-zA-Z][\w-]{0,64}",name) and leaf(name) else "调用未命名工具"


def files_summary(changes):
    if isinstance(changes,dict):
        entries = ((path,c.get("type"),c.get("move_path")) for path,c in changes.items() if isinstance(c,dict))
    elif isinstance(changes,list):
        entries = ((c.get("path"),c.get("kind",c.get("type")),c.get("movePath")) for c in changes if isinstance(c,dict))
    else: entries = ()
    labels=[]
    for path,kind,move in entries:
        if isinstance(kind,dict): move,kind=kind.get("move_path") or kind.get("movePath") or move,kind.get("type")
        if move:
            source,destination=leaf(path),leaf(move)
            labels.append(f"将 {source} 移至 {destination}" if source and destination else "移动文件")
            continue
        verb={"add":"新建","create":"新建","delete":"删除"}.get(norm(kind),"修改")
        labels.append(target(verb,path,verb+"文件"))
    return joined(labels) or "修改文件"


def patch_summary(patch):
    if not isinstance(patch,str): return "修改文件"
    return files_summary([{"path":m[2],"kind":m[1],"movePath":m[3]} for m in re.finditer(
        r"(?m)^\*\*\* (Add|Update|Delete) File: ([^\r\n]+)(?:\r?\n\*\*\* Move to: ([^\r\n]+))?",patch)])


def item_summary(item):
    kind=norm(item.get("type"))
    if kind=="commandexecution":
        return command_summary(item.get("command"),item.get("parsed_cmd") or item.get("commandActions"))
    if kind=="filechange": return files_summary(item.get("changes"))
    if kind in ("mcptoolcall","dynamictoolcall","collabagenttoolcall"):
        return tool_summary(item.get("tool") or item.get("name"),item.get("arguments"))
    if kind=="imageview": return target("查看图像",item.get("path"),"查看图像")
    return {"websearch":"搜索网页","imagegeneration":"生成图像","plan":"更新任务计划"}.get(kind,"")


def outcome(item, completed=True):
    status=norm(item.get("status"))
    code=item.get("exit_code",item.get("exitCode"))
    if type(code) is int and code:
        if code==1 and norm(item.get("type"))=="commandexecution":
            cmd=shell_body(item.get("command"))
            if isinstance(cmd,list):
                is_search=bool(cmd and leaf(cmd[0]).lower().removesuffix(".exe") in ("rg","grep") and "--files" not in cmd)
            else:
                _,cmd=source_header(cmd)
                is_search=bool(re.match(r"^\s*(?:rg|grep)(?:\.exe)?\s",cmd,re.I) and not re.search(r"[|;&\n><$]|--files\b",cmd))
            if is_search: return "未找到匹配"
        return f"退出码 {code}"
    result=item.get("result")
    if item.get("error") or item.get("isError") or (isinstance(result,dict) and result.get("isError")) or status in ("failed","error","errored"): return "失败"
    if status in ("declined","denied","rejected"): return "已拒绝"
    if status in ("interrupted","aborted","cancelled","canceled"): return "已中断"
    if not completed or status in ("started","inprogress","running"): return "进行中"
    if type(code) is int or status in ("success","succeeded"): return "成功"
    if status=="completed": return "已完成"
    return "已返回"


# Recognize literal tool invocations in a code-mode envelope. Quoted examples,
# comments and template bodies are data. Nothing from the envelope is evaluated.
JS_TOKEN = re.compile(r"""//[^\n]*|/\*.*?\*/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60(?:\\.|[^\x60\\])*\x60|\btools\.([A-Za-z_]\w*)\s*\(|\b(ALL_TOOLS)\b""",re.S)
JS_STRING = r""""(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60(?:\\.|[^\x60\\])*\x60"""
ARG_FIELD = re.compile(
    r"""\s*(?:["']([a-zA-Z_]\w*)["']|([a-zA-Z_]\w*))\s*:\s*("""
    + JS_STRING + r"""|[a-zA-Z_$][\w$]*|-?[\d.]+)\s*([,}])""", re.S)
OPEN_OBJECT = re.compile(r"\s*\{")


def literal_arguments(source, start):
    """Read public fields from a plain JS object. Never run code or expand templates."""
    opening = OPEN_OBJECT.match(source, start)
    if not opening:
        return {}
    fields = {}
    position = opening.end()
    for _ in range(16):
        field = ARG_FIELD.match(source, position)
        if not field:
            break
        key, value = field[1] or field[2], field[3]
        if key in ("cmd", "command", "title", "code", "justification", "path") and value[0] in ("'", '"', chr(96)):
            if value[0] == '"' and "\\" in value:
                try:
                    fields[key] = json.loads(value)
                except ValueError:
                    pass
            elif value[0] != chr(96) or "${" not in value:
                escapes = {"n": "\n", "r": "\r", "t": "\t"}
                fields[key] = re.sub(r"""\\([\\'"\x60nrt])""", lambda m: escapes.get(m[1], m[1]), value[1:-1])
        if field[4] == "}":
            break
        position = field.end()
    return fields


def wrapper_summary(source, announced=None):
    if not isinstance(source,str): return "运行 JavaScript 脚本", set()
    source=source[:65536]
    labels, expected = [], set()
    polled = False
    for token in JS_TOKEN.finditer(source):
        if token[2]:
            labels.append("查找可用工具")
            continue
        if not token[1]: continue
        name=short_tool(token[1])
        if name in ("write_stdin","wait"):
            polled=True
            continue
        args=literal_arguments(source,token.end())
        label=tool_summary(name,args)
        channel={"exec_command":"commandexecution","apply_patch":"filechange","view_image":"imageview"}.get(name,name)
        purpose=tool_purpose(name,args)
        if purpose and announced is not None and len(announced)<12:
            announced.append((channel,label,purpose))
        labels.append(label)
        expected.add(channel)
    return joined(labels) or ("" if polled else "运行 JavaScript 脚本"), expected


def raw_outcome(value):
    if isinstance(value,list): value=next((b for b in value if isinstance(b,dict) and "text" in b),{})
    if isinstance(value,str) and len(value)<=65536 and value.lstrip().startswith("{"):
        obj=arguments(value)
        if "exit_code" in obj or "session_id" in obj or "isError" in obj: value=obj
    if isinstance(value,dict):
        if value.get("isError") or type(value.get("exit_code")) is int: return outcome(value), None
        if type(value.get("session_id")) is int: return "进行中", ("session",str(value["session_id"]))
        value=value.get("text","")
    if not isinstance(value,str): return "已返回", None
    header=re.split(r"(?im)^(?:Final output|Output):",value[:512],maxsplit=1)[0]
    background=re.search(r"(?im)^(?:Script running with cell ID|Process running with session ID)\s+(\d+)\b",header)
    if background:
        return "进行中", ("cell" if "cell" in background[0].lower() else "session",background[1])
    code=re.search(r"(?im)^(?:Process exited with code|Exit code:)\s*(-?\d+)\s*$",header)
    if code: return outcome({"exit_code":int(code[1])}), None
    if re.match(r"(?i)^(?:exec_command failed:|apply_patch verification failed:|script failed\b|error calling tool\b)",header):
        return "失败", None
    return "已返回", None

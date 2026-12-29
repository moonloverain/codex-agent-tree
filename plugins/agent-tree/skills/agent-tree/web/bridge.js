"use strict";

// A Codex thread entrypoint presents its right-hand tab in fullscreen mode.
// An inline transcript frame may handshake, but never mounts or reads the tree.
window.agentTreeHost = (() => {
  const pending = new Map();
  let sequence = 0;
  let hostOrigin = "*";
  let mode = null;
  let initialized = false;
  let pendingMode = null;
  let canCall = false;
  let canMessage = false;
  let mounted = false;
  let intersecting = false;
  let closed = false;
  let updated = 0;
  let observer;

  function send(message) {
    window.parent.postMessage({jsonrpc: "2.0", ...message}, hostOrigin);
  }
  function call(method, params, timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(Object.assign(new Error("侧栏宿主未响应"),{uncertain:true}));
      }, timeoutMs);
      pending.set(id, {resolve, reject, timeout});
      send({id, method, params});
    });
  }
  function active() {
    return !closed && mode === "fullscreen" && canCall && intersecting && !document.hidden;
  }
  function notifyView() {
    window.dispatchEvent(new Event("agent-tree-viewchange"));
  }
  function display(next) {
    if (closed || next === mode) return;
    mode = next;
    const panel = mode === "fullscreen";
    document.body.hidden = !panel;
    if (panel && !mounted) {
      const template = document.getElementById("panel-template");
      template.replaceWith(template.content);
      mounted = true;
      startAgentTreePanel();
      observer = new IntersectionObserver(([entry]) => {
        const visible = entry.isIntersecting && entry.intersectionRect.width > 0 && entry.intersectionRect.height > 0;
        if (intersecting !== visible) {
          intersecting = visible;
          notifyView();
        }
      });
      if (!canCall) document.getElementById("connection").textContent = "侧栏连接不可用";
    }
    if (!panel) {
      intersecting = false;
      send({method: "ui/notifications/size-changed", params: {height: 0}});
    } else if (mounted && observer) {
      // Resample when the host reuses a frame after an inline/fullscreen switch.
      observer.unobserve(document.documentElement);
      observer.observe(document.documentElement);
    }
    notifyView();
  }
  function teardown() {
    closed = true;
    observer?.disconnect();
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timeout);
      waiter.reject(new Error("侧栏已关闭"));
    }
    pending.clear();
    document.body.hidden = true;
    notifyView();
  }
  window.addEventListener("message", event => {
    if (event.source !== window.parent || (hostOrigin !== "*" && event.origin !== hostOrigin)) return;
    const message = event.data;
    if (message?.jsonrpc !== "2.0") return;
    const waiter = pending.get(message.id);
    if (waiter && ("result" in message || "error" in message)) {
      clearTimeout(waiter.timeout);
      pending.delete(message.id);
      if (hostOrigin === "*" && /^https?:\/\//.test(event.origin)) hostOrigin = event.origin;
      if (message.error) waiter.reject(Object.assign(new Error("客户端未接受请求"),{
        code:message.error.code,
        unloaded:/\bthread not found\b/i.test(message.error.message || "")
      }));
      else waiter.resolve(message.result);
    } else if (message.method === "ui/notifications/host-context-changed" && message.params?.displayMode) {
      if (initialized) display(message.params.displayMode);
      else pendingMode = message.params.displayMode;
    } else if (message.method === "ui/resource-teardown") {
      teardown();
      if (message.id != null) send({id: message.id, result: {}});
    }
  });
  window.addEventListener("pagehide", event => { if (!event.persisted) teardown(); });
  call("ui/initialize", {
    protocolVersion: "2026-01-26",
    appInfo: {name: "agent-tree", version: document.body.dataset.appVersion},
    appCapabilities: {availableDisplayModes: ["fullscreen"]}
  }).then(host => {
    if (closed) return;
    initialized = true;
    canCall = Boolean(host.hostCapabilities?.serverTools);
    canMessage = Boolean(host.hostCapabilities?.message && host.hostCapabilities.message.text!==false);
    send({method: "ui/notifications/initialized", params: {}});
    display(pendingMode || host.hostContext?.displayMode || "inline");
  }).catch(() => { /* Without a sidebar host the document stays dormant. */ });

  return {
    get active() { return active(); },
    get canPoll() { return canCall && !closed; },
    get live() { return updated > 0; },
    get updated() { return updated; },
    get delivery() { return canMessage ? "message" : typeof window.openai?.sendFollowUpMessage==="function" ? "followup" : null; },
    async excerpts(focus,agent_id,automatic=false) {
      if (!active()) throw Error("侧栏已关闭。");
      const args={focus,agent_id};
      if (automatic) args.include_background=true;
      const r=await call("tools/call",{name:"read_agent_tree_excerpts",arguments:args},8000);
      const data=r?._meta?.agentExcerpts;
      if (!active() || r?.isError || data?.focus!==focus || data?.agentId!==agent_id || !Array.isArray(data.items))
        throw Error("暂时没有读到公开回答。");
      const items=data.items.filter(it=>it && [focus,agent_id].includes(it.sourceId) && /^[0-9a-f]{32}$/.test(it.key) &&
          typeof it.text==="string" && it.text.length>0 && it.text.length<=32768);
      if (!automatic) return {items};
      const background=data.background;
      if (!background || !/^[0-9a-f]{32}$/.test(background.snapshot) ||
          !Array.isArray(background.parts) || background.parts.length>32 ||
          new Set(background.parts.map(p=>p?.key)).size!==background.parts.length ||
          !background.parts.every(p=>p && [focus,agent_id].includes(p.sourceId) &&
            ["user","answer","progress"].includes(p.role) && /^[0-9a-f]{32}$/.test(p.key) &&
            typeof p.group==="string" && p.group.length<=64 && typeof p.text==="string" && p.text.trim() &&
            Array.from(p.text).length<=480 && Number.isSafeInteger(p.when)))
        throw Error("无法确认背景来源，请刷新。");
      return {items,background};
    },
    async prepare(args) {
      if (!active()) throw Error("请先打开当前侧栏。");
      const r=await call("tools/call",{name:"prepare_agent_tree_command",arguments:args});
      if (r?.isError) throw Error(r.content?.[0]?.text || "代理关系已变化。");
      const p=r?._meta?.agentCommand;
      if (!active() || !p || p.focus!==args.focus || p.agentId!==args.agent_id ||
          p.requestId!==args.request_id || p.operation!==args.operation || !p.ticket || !p.prompt) {
        throw Error("无法确认目标，请重新选择代理。");
      }
      return p;
    },
    async run(plan,args,selected=[]) {
      if (!active() || window.top===window || !navigator.userActivation?.isActive)
        throw Error("请在任务树中重新点击启动。");
      const proof=plan.background;
      if (args.background || proof || selected.length) {
        const byKey=new Map((proof?.parts || []).map(item=>[item?.key,item]));
        if (!(args.operation==="spawn" || (args.operation==="direct" && args.initial_request)) ||
            !args.background || !proof || proof.snapshot!==args.background.snapshot ||
            !Array.isArray(proof.parts) || !selected.length || selected.length>6 ||
            selected.length!==args.background.keys.length ||
            selected.some((item,i)=>item.key!==args.background.keys[i] ||
              ["key","sourceId","role","text","when","group"].some(k=>byKey.get(item.key)?.[k]!==item[k])))
          throw Error("背景与预览不一致，请刷新后再试。");
      }
      if (plan.delivery!=="independent" || plan.agentId!==args.agent_id || plan.requestId!==args.request_id ||
          plan.focus!==args.focus || plan.operation!==args.operation || plan.prompt!==args.message ||
          Boolean(args.initial_request)!==Boolean(plan.initial) ||
          (args.initial_request && (plan.startRequest!==args.initial_request || args.operation!=="direct")) ||
          Boolean(plan.supervise)!==Boolean(args.supervise) || plan.reference?.key!==args.reference?.key ||
          plan.reference?.sourceId!==args.reference?.sourceId || plan.reference?.text!==args.reference?.text ||
          !(args.operation==="spawn" || (args.operation==="direct" && plan.independent)))
        throw Error("独立任务校验失败。没有向上级发消息。");
      const result=await call("tools/call",{name:"run_agent_tree_task",arguments:{...args,ticket:plan.ticket}},60000);
      if (result?.isError) throw Error(result.content?.[0]?.text || "未能直接启动。没有向上级发消息。");
      const r=result?._meta?.agentCommand;
      if (r?.requestId!==args.request_id || !/^[0-9a-f-]{36}$/.test(r?.threadId || "") ||
          !["started","steered","notStarted"].includes(r.status) || (args.operation==="spawn"
            ? (r.threadId===args.agent_id || r.threadId===args.focus || r.status==="steered")
            : (r.threadId!==args.agent_id || r.status==="notStarted"))) return {status:"unknown"};
      return r;
    },
    async dispatch(plan, args, via) {
      if (!active() || window.top===window || !navigator.userActivation?.isActive)
        throw Error("请在可见的任务树中点一次发送。");
      if (args.operation==="spawn" || plan.delivery==="independent" ||
          ((plan.independent || plan.delivery==="parentQueue") && (via!=="queue" || args.operation!=="report")))
        throw Error("不能把独立任务转交给当前聊天。");
      if (via==="queue") {
        const r=await call("tools/call",{name:"queue_agent_tree_command",arguments:{...args,ticket:plan.ticket}},25000);
        if (r?.isError) throw Error(r.content?.[0]?.text || "队列没有接受指令。");
        const reply=r?._meta?.agentCommand;
        return reply?.requestId===plan.requestId && reply.status==="queued" ? "queued" : "unknown";
      }
      if (via==="message" && canMessage) {
        const result=await call("ui/message",{role:"user",content:[{type:"text",text:plan.prompt}]},60000);
        if (result?.isError) throw Error("客户端未发送指令，可核对后选择队列。");
        return result ? "submitted" : "unknown";
      }
      if (via==="followup" && typeof window.openai?.sendFollowUpMessage==="function") {
        await window.openai.sendFollowUpMessage({prompt:plan.prompt,title:"将任务交给当前聊天"});
        return "confirmation";
      }
      throw Error("当前客户端未提供直接发送。");
    },
    async readChat(args, expectedFocus) {
      if (!active()) throw new Error("侧栏未显示");
      const result = await call("tools/call", {name:"read_agent_tree_chat", arguments:args});
      const focus = result?._meta?.agentTreeFocus;
      if ((focus && expectedFocus && focus !== expectedFocus) ||
          (result?.isError && result.content?.[0]?.text === "该代理不属于当前聊天的任务树。")) {
        throw Object.assign(new Error("已切换聊天"), {changed:true});
      }
      const page = result?._meta?.agentChat;
      if (result?.isError || !page || page.id !== args.agent_id) throw new Error("读不到所选对话");
      updated = Date.now();
      return page;
    },
    async read(eventAgentId = null) {
      if (!active()) throw new Error("侧栏未显示");
      const args = eventAgentId ? {event_agent_id: eventAgentId} : {};
      const result = await call("tools/call", {name: "read_agent_tree_activity", arguments: args});
      const data = result?._meta?.agentTree;
      if (result?.isError || !data?.nodes?.some(node => node.id === data.root)) {
        throw new Error("读不到当前聊天的代理状态");
      }
      updated = Date.now();
      return data;
    }
  };
})();

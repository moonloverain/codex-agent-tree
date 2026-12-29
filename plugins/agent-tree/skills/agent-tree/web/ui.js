"use strict";
const $ = id => document.getElementById(id);
const stateWords = {waiting:"等待输入",pending:"待启动",error:"失败",running:"运行中",quiet:"等待新活动",stopped:"已中断",done:"已完成",unknown:"暂无状态"};
const roleName = n => n.independent ? "独立子代理" : n.parent ? "子代理" : "主代理";
const awaitingTask = n => n.independent && n.state==="unknown" && !n.task && !n.updated;
const stateOf = n => awaitingTask(n) ? "pending" : n.state in stateWords ? n.state : "unknown";
const stateText = n => stateWords[stateOf(n)];
const needsHelp = n => ["waiting","pending","error"].includes(stateOf(n)) ||
  ["unknown","stale","closed","declined","expired"].includes(n.review?.outcome) ||
  (n.review?.access==="review" && !n.review.offered);
const folded = new Set();
let statusFilter="", hideDone=false, visibleNodes=[], branchSize=new Map(), riskIndex=0;
const isFiltering=()=>!!(statusFilter || $("find-task").value.trim());
function elapsed(ms) {
  const seconds=Math.max(0,Math.floor(ms/1000)),minutes=Math.floor(seconds/60);
  return minutes>=60 ? Math.floor(minutes/60)+" 小时 "+minutes%60+" 分" :
    minutes ? minutes+" 分 "+seconds%60+" 秒" : seconds+" 秒";
}
function timing(n) {
  const finished=["done","error","stopped"].includes(n.state);
  const duration=n.started && n.updated>=n.started ?
    (finished?"耗时 ":"已过 ")+elapsed((finished?n.updated:Date.now())-n.started) : "";
  const last=n.updated ? (finished ? localTime(n.updated) : Date.now()-n.updated<5000 ?
    "刚刚活动" : elapsed(Date.now()-n.updated)+"前活动") : "";
  return [duration,last].filter(Boolean).join(" · ");
}
const directLabel = n => n.independent ? (awaitingTask(n) ? "启动任务" : "直接发送") : n.parent ? "主聊转交" : "发给主聊";
function purposeLabel(source) {
  return source === "objective" ? "当前目标" : source === "batch" ? "本组目的" : "目的";
}
function readableTask(n) {
  const value = (n.task || "").trim();
  if (/^<(?:send_user_message_question_reply|turn_aborted|environment_context|app-context|permissions instructions|subagent_notification)\b|^\[\{"questionItemId"/i.test(value)) {
    return n.purpose || n.label || "当前任务";
  }
  return value || n.label;
}
let graph, byId = new Map(), selected = null, eventAgentId = null;
let scale = 1, mode = "tree", manualMode = null, layoutKey = "", naturalWidth = 0;
let timer, requestNumber = 0, inFlight = 0, positioned = false;
let topologyKey = "", eventKey = "", paused = false, selecting = false;
const cards = new Map();
let conversation = null;
const viewport = $("viewport"), stage = $("stage"), nodes = $("nodes"), edges = $("edges");
const eventList = $("events");
const ns = "http://www.w3.org/2000/svg";
function el(tag, className, value) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (value) n.textContent = value;
  return n;
}
function localTime(ts, date=false) {
  return ts ? new Date(ts).toLocaleString("zh-CN", date ? {month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false} : {hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false}) : "尚未记录";
}
function firstSyncTime(r) {
  if (!r?.created || !r.firstOffered || r.firstOffered<r.created) return "";
  const ms=r.firstOffered-r.created;
  if (ms<1000) return ms ? ms+" 毫秒" : "不足 1 毫秒";
  if (ms<60000) return (ms/1000).toFixed(1)+" 秒";
  const minutes=Math.floor(ms/60000);
  return minutes<60 ? minutes+" 分 "+Math.floor(ms/1000%60)+" 秒" : Math.floor(minutes/60)+" 小时 "+minutes%60+" 分";
}
function progressLabel(n) {
  const r=n.review;
  if (!r) return "";
  if (r.outcome==="pending" || r.outcome==="sending") return "上级正在发送纠偏意见";
  if (r.outcome==="unknown") return "纠偏回执待确认";
  if (["stale","closed","expired","declined"].includes(r.outcome)) return "上次纠偏未送达";
  if (r.guided) return "已收到上级纠偏 · "+localTime(r.guided);
  if (r.starting && r.offered) return "已向上级报到 · "+(firstSyncTime(r)||localTime(r.offered));
  if (r.offered) return "已向上级提供进度 · "+localTime(r.offered);
  if (r.access==="review") return "待审核 · 设置 › Hooks › 代理任务树";
  if (r.access==="disabled") return "自动同步已关闭 · 设置 › Hooks";
  if (r.access==="partial") return "仅部分同步已启用 · 设置 › Hooks";
  if (r.access==="checking") return "正在检查上级跟进状态";
  if (r.access!=="ready") return "未确认同步服务 · 查看详情";
  return r.ended ? "等上级下次工作时同步结果" : "已开工 · 等上级工具返回或新输入";
}
function updateDetails() {
  const n = byId.get(selected);
  if (!n) return;
  const key = JSON.stringify([n.id,n.parent,n.label,n.task,n.state,n.purpose,n.purposeSource,n.activity,n.note,n.updated,n.review,n.result,n.files,n.reportedAt,n.started,n.route]);
  if ($("fields").renderKey === key) return;
  $("fields").renderKey = key;
  $("detailrole").textContent = roleName(n);
  $("detailname").textContent = n.label;
  const rows = [["直属上级",byId.get(n.parent)?.label],["代理路径",n.route],["任务",readableTask(n)],[purposeLabel(n.purposeSource),n.purpose === readableTask(n) ? "" : n.purpose],["状态",stateText(n)],["公开答复",n.result],["文件变更",n.files?.join("、")],["最近活动",n.activity],["最近进度",n.note],["本轮开始",n.started && localTime(n.started,true)],["上次活动",localTime(n.updated,true)],["上级收件",n.reportedAt && localTime(n.reportedAt,true)+" · 不代表已读"]];
  $("continue-task").hidden=!window.agentTreeHost || !n.route || n.state!=="done";
  $("continue-task").textContent=n.independent ? "继续任务" : n.parent ? "主聊转交" : "发给主聊";
  if (n.review) {
    rows.push(["上级跟进",progressLabel(n)]);
    const delay=firstSyncTime(n.review);
    if (delay) rows.push(["首次同步",localTime(n.review.firstOffered,true)+" · 开工后 "+delay]);
    if (n.review.offered && !n.review.starting) rows.push(["提供进度",localTime(n.review.offered,true)]);
    if (n.review.guided) rows.push(["接收纠偏",localTime(n.review.guided,true)]);
    rows.push(["同步说明",n.review.offered ?
      (n.review.starting ? "等公开进度同步后才可纠偏。" : "纠偏是否落实，请看后续输出。")+
      "耗时计至递交摘要，无法确认上级何时读到。" :
      n.review.access==="ready" ? "上级执行完支持的工具或收到你的下一条输入时同步。长工具运行期间会等待，不会唤醒空闲上级。" :
      "上级工具返回或收到新输入时同步。请在 Codex 设置 › Hooks 核对代理任务树的 PostToolUse 和 UserPromptSubmit。"]);
  }
  const fields = document.createDocumentFragment();
  for (const [label, value] of rows) {
    if (value) fields.append(el("dt","",label),el("dd","",value));
  }
  $("fields").replaceChildren(fields);
}
function makeCard(id) {
  const card = el("div","node");
  card.dataset.id = id;
  const detail = el("button","node-detail");
  detail.type = "button";
  detail.setAttribute("aria-haspopup","dialog");
  const body = el("span","cardbody"), meta = el("span","meta");
  meta.append(el("span","kind"), el("span","alias"), el("span","state"));
  body.append(meta,el("span","task"),el("span","card-purpose"),el("span","card-result"),
    el("span","card-files"),el("span","card-receipt"),el("span","card-time"));
  const bar = el("span","bar");
  bar.append(el("i"),el("span","activity"));
  detail.append(body,bar);
  detail.onclick=()=>{ selected=id; updateDetails(); $("details").showModal(); };
  const follow = el("button","node-follow");
  follow.type = "button";
  follow.onclick=()=>chooseAgent(eventAgentId === id ? null : id);
  const open = el("button", "node-chat", "打开对话");
  open.type = "button";
  open.title = "双击打开对话";
  open.ondblclick = () => openConversation(id);
  open.onclick = event => {
    if (event.detail === 0 || event.pointerType === "touch" || event.pointerType === "pen") openConversation(id);
  };
  const actions=el("div","node-actions");
  const create=el("button","node-child","＋ 子代理");
  const direct=el("button","node-direct","发指令");
  for(const [btn,op] of [[create,"spawn"],[direct,"direct"]]) {
    btn.type="button";
    btn.setAttribute("aria-haspopup","dialog");
    btn.onclick=()=>openAssignment(id,op);
  }
  actions.append(create,direct,follow,open);
  const fold=el("button","node-fold");
  fold.type="button";
  fold.onclick=()=>{
    if (folded.has(id)) folded.delete(id); else folded.add(id);
    paintTree();
    fold.focus({preventScroll:true});
  };
  card.append(detail,fold,actions);
  return card;
}
function updateCard(card, n) {
  const role = roleName(n);
  const task = readableTask(n);
  let status = n.activity || stateWords[n.state];
  if (n.state === "quiet" || n.state === "done") status = stateWords[n.state];
  if (n.purpose && status.startsWith(n.purpose)) status = status.slice(n.purpose.length).replace(/^\s*·\s*/, "");
  const alias = n.role || (n.task ? n.label : "");
  const following = eventAgentId === n.id;
  const clock=card.querySelector(".card-time"), text=timing(n);
  if (clock.textContent!==text) clock.textContent=text;
  clock.hidden=!text;
  const size=branchSize.get(n.id)||0;
  const key = JSON.stringify([role, n.label, task, alias, stateOf(n), status, following, n.purpose, n.purposeSource,n.route,n.parent,graph.controls?.version,n.reportedAt,n.review,n.result,n.files,size,folded.has(n.id),isFiltering()]);
  if (card.renderKey === key) return false;
  card.renderKey = key;
  card.dataset.root = String(!n.parent);
  card.dataset.independent = String(!!n.independent);
  card.dataset.followed = String(following);
  card.dataset.state = stateOf(n);
  card.querySelector(".state").textContent = stateText(n);
  const fold=card.querySelector(".node-fold");
  fold.hidden=!size || isFiltering();
  fold.textContent=(folded.has(n.id) ? "▸ " : "▾ ")+size;
  fold.setAttribute("aria-expanded",String(!folded.has(n.id)));
  fold.title=(folded.has(n.id) ? "展开" : "折叠")+"「"+n.label+"」的 "+size+" 个下级";
  fold.setAttribute("aria-label",fold.title);
  const detail = card.querySelector(".node-detail"), follow = card.querySelector(".node-follow");
  detail.title = task;
  detail.setAttribute("aria-label",[role,n.label,stateText(n),"查看详情"].join("，"));
  card.querySelector(".node-chat").setAttribute("aria-label", "打开对话 · " + role + " · " + n.label);
  card.querySelector(".node-direct").textContent=directLabel(n);
  for (const [cls,label] of [[".node-child","添加子代理"],[".node-direct",directLabel(n)]]) {
    const btn=card.querySelector(cls);
    btn.hidden=!window.agentTreeHost;
    btn.disabled=Boolean(graph.controls && !n.route);
    btn.title=btn.disabled ? "这个代理已关闭、已归档或不在当前分支" : label+" · "+n.label;
    btn.setAttribute("aria-label",label+" · "+n.label);
  }
  card.querySelector(".kind").textContent = role;
  card.querySelector(".alias").textContent = alias === task ? "" : alias;
  card.querySelector(".task").textContent = task;
  const purpose = card.querySelector(".card-purpose");
  const progress=n.purpose || (n.state==="running" ? n.note : "");
  purpose.hidden = !progress || progress === task || n.state === "done";
  purpose.textContent = progress || "";
  purpose.title = progress || "";
  const result=card.querySelector(".card-result");
  result.hidden=!n.result;
  result.textContent=n.result ? "结果 · "+n.result : "";
  const files=card.querySelector(".card-files");
  files.hidden=!n.files?.length;
  files.textContent=n.files?.length ? "变更 · "+n.files.join("、") : "";
  const delivery=card.querySelector(".card-receipt");
  delivery.hidden=!n.reportedAt && !n.review;
  delivery.textContent=n.review ? progressLabel(n) : n.reportedAt ? "↗ 上级已收到消息 · "+localTime(n.reportedAt,true) : "";
  delivery.dataset.warning=String(!!n.review && ((!n.review.offered && !["ready","checking"].includes(n.review.access)) ||
      ["stale","closed","expired","declined","unknown"].includes(n.review.outcome)));
  card.querySelector(".bar").dataset.state = n.state;
  card.querySelector(".activity").textContent = status === stateWords[n.state] || status === n.purpose ? "" : status;
  follow.textContent = following ? "跟踪中" : "只看它";
  follow.title = following ? "返回全部代理动态" : "只看「" + n.label + "」的动态";
  follow.setAttribute("aria-label", follow.title);
  follow.setAttribute("aria-pressed", String(following));
  return true;
}
function filterTree(status=statusFilter) {
  if (!graph) return;
  statusFilter=status;
  riskIndex=0;
  paintTree();
  layout(true);
}
function renderFilters() {
  const stats=new Map();
  for(const n of graph.nodes) stats.set(stateOf(n),(stats.get(stateOf(n))||0)+1);
  const counts=$("counts"), key=JSON.stringify([[...stats],statusFilter,graph.nodes.length]);
  if(counts.renderKey!==key){
    counts.renderKey=key;
    const make=(k,text)=>{
      const button=el("button","state",text);
      button.type="button";
      button.dataset.state=k;
      button.setAttribute("aria-pressed",String(k===statusFilter));
      button.onclick=()=>filterTree(k===statusFilter?"":k);
      return button;
    };
    const all=make("","主 1 · 子 "+(graph.nodes.length-1));
    all.title="全部 "+graph.nodes.length+" 个代理";
    all.setAttribute("aria-label",all.title+"，主代理 1 个，子代理 "+(graph.nodes.length-1)+" 个");
    counts.replaceChildren(all);
    for(const k of Object.keys(stateWords)) if(stats.has(k) || statusFilter===k)
      counts.append(make(k,(stats.get(k)||0)+" "+stateWords[k]));
    counts.querySelector('[aria-pressed="true"]')?.scrollIntoView({block:"nearest",inline:"nearest"});
  }
  const help=graph.nodes.filter(needsHelp).length;
  $("filters").hidden=graph.nodes.length<2 && !help && !isFiltering();
  $("attention").hidden=!help && statusFilter!=="attention";
  $("attention").textContent="待处理 "+help;
  $("attention").setAttribute("aria-pressed",String(statusFilter==="attention"));
  $("fold-done").setAttribute("aria-pressed",String(hideDone));
  $("fold-done").textContent=hideDone?"显示完成":"收起完成";
  $("fold-done").hidden=(!stats.has("done") && !hideDone) || isFiltering();
  $("unfold").hidden=!folded.size || isFiltering();
  $("matches").hidden=!isFiltering();
  $("matches").firstElementChild.textContent=visibleNodes.length ? "显示 "+visibleNodes.length+" / "+graph.nodes.length+" 个代理" : "没有符合条件的代理";
  const alerts=graph.overlaps||[];
  $("overlap").hidden=!alerts.length;
  $("overlap").textContent=alerts.length ? "近期改动同一文件 · "+alerts[0].file+(alerts.length>1?" 等 "+alerts.length+" 项":"")+"  ›" : "";
  $("overlap").title=alerts.map(o=>o.file+" · "+o.agents.map(id=>byId.get(id)?.label).join("、")).join("\n");
}
$("find-task").oninput=()=>filterTree();
$("attention").onclick=()=>{ $("find-task").value=""; filterTree(statusFilter==="attention"?"":"attention"); };
$("clear-filters").onclick=()=>{ $("find-task").value=""; filterTree(""); };
$("fold-done").onclick=()=>{ hideDone=!hideDone; filterTree(); };
$("unfold").onclick=()=>{ folded.clear(); hideDone=false; filterTree(); };
$("overlap").onclick=()=>{
  if(!graph?.overlaps?.length)return;
  const ids=[...new Set(graph.overlaps.flatMap(o=>o.agents))];
  const id=ids[riskIndex++%ids.length];
  $("find-task").value=""; statusFilter=""; hideDone=false;
  for(let n=byId.get(id); n; n=byId.get(n.parent)) folded.delete(n.id);
  paintTree();
  const target=cards.get(id);
  target?.scrollIntoView({block:"center",inline:"center"});
  target?.querySelector(".node-detail").focus({preventScroll:true});
};
function paintTree() {
  const query=$("find-task").value.trim().toLowerCase();
  const filtering=isFiltering(), children=new Map();
  for(const id of folded) if(!byId.has(id)) folded.delete(id);
  branchSize.clear();
  const completed=new Set();
  // The service returns parents before children. Only hide a completed branch
  // when none of its descendants still needs attention or is active.
  const retained=new Set();
  for(const n of [...graph.nodes].reverse()){
    if(n.parent) {
      branchSize.set(n.parent,(branchSize.get(n.parent)||0)+1+(branchSize.get(n.id)||0));
      if(n.state==="done" && !needsHelp(n) && !retained.has(n.id)) completed.add(n.id);
      else retained.add(n.parent);
    }
  }
  visibleNodes=[];
  const included=new Set();
  for(const n of graph.nodes){
    if(filtering){
      if(statusFilter && !(statusFilter==="attention" ? needsHelp(n) : stateOf(n)===statusFilter))continue;
      if(query && ![n.label,n.role,n.task,n.purpose,n.route].some(x=>x?.toLowerCase().includes(query)))continue;
    }else if(n.parent && (!included.has(n.parent) || folded.has(n.parent) || (hideDone && completed.has(n.id))))continue;
    included.add(n.id);
    visibleNodes.push(n);
    if(!children.has(n.parent))children.set(n.parent,[]);
    children.get(n.parent).push(n);
  }
  renderFilters();
  const topology = JSON.stringify(visibleNodes.map(n => [n.id, n.parent]));
  let changed = false;
  for (const n of visibleNodes) {
    if (!cards.has(n.id)) cards.set(n.id, makeCard(n.id));
    if (updateCard(cards.get(n.id), n)) changed = true;
  }
  for (const id of cards.keys()) if (!byId.has(id)) cards.delete(id);
  if (topology === topologyKey) {
    if (changed) layout();
    return;
  }
  topologyKey = topology;
  naturalWidth = 0;
  const active = document.activeElement;
  function branch(n) {
    const box=el("div","branch");
    box.append(cards.get(n.id));
    if (children.has(n.id)) {
      const group=el("div","children");
      for (const child of children.get(n.id)) group.append(branch(child));
      box.append(group);
    }
    return box;
  }
  const roots=visibleNodes.filter(n=>!included.has(n.parent));
  nodes.replaceChildren(...roots.map(branch));
  if(!roots.length) {
    edges.replaceChildren();
    for(const name of ["width","height"]) $("bounds").style[name]="";
  }
  if (nodes.contains(active)) active.focus({preventScroll:true});
  layout(!positioned);
}
function restoreMode(focus) {
  const key = "agent-tree-layout/" + focus;
  if (key === layoutKey) return;
  layoutKey = key;
  manualMode = null;
  try {
    const saved = sessionStorage.getItem(key);
    if (saved === "tree" || saved === "list") manualMode = saved;
  } catch { /* Some embedded views only allow in-memory preferences. */ }
}
function rememberMode(next) {
  manualMode = next;
  try { sessionStorage.setItem(layoutKey, next); } catch { /* Retain it in this panel. */ }
}
function pickMode(next) {
  if (!graph) return;
  rememberMode(next);
  layout(true);
}
const minZoom=.3, maxZoom=2, bounds=$("bounds");
let margins=null, wheelFrame=0, wheelTarget=null, pan=null;
function zoomControls() {
  $("reset").textContent=Math.round(scale*100)+"%";
  $("smaller").disabled=scale<=minZoom;
  $("larger").disabled=scale>=maxZoom;
}
// Include just enough space around the scaled content for the point under
// the cursor to stay in place, even when the tree is smaller than its frame.
function frameStage(w,h,anchor=null) {
  const list=mode==="list", z=list ? 1 : scale;
  const vw=viewport.clientWidth, vh=viewport.clientHeight;
  const width=w*z, height=h*z;
  if(anchor){
    const keepX=Math.min(64,width/2,vw/2), keepY=Math.min(40,height/2,vh/2);
    anchor.x=Math.max(keepX-width,Math.min(vw-keepX,anchor.x));
    anchor.y=Math.max(keepY-height,Math.min(vh-keepY,anchor.y));
    margins={
      left:Math.max(24,anchor.x), top:Math.max(12,anchor.y),
      right:Math.max(24,vw-width-anchor.x), bottom:Math.max(24,vh-height-anchor.y)
    };
  }
  const inset=margins || {left:list?16:Math.max(24,(vw-width)/2),
    top:list?16:Math.max(12,Math.min(100,(vh-height)/2)),right:list?16:24,bottom:list?16:24};
  stage.style.transform="scale("+z+")";
  stage.style.left=inset.left+"px";
  stage.style.top=inset.top+"px";
  bounds.style.width=Math.ceil(Math.max(vw,inset.left+width+inset.right))+"px";
  bounds.style.height=Math.ceil(Math.max(vh,inset.top+height+inset.bottom))+"px";
  if(anchor)viewport.scrollTo(inset.left-anchor.x,inset.top-anchor.y);
  zoomControls();
}
function cancelWheel(){
  if(wheelFrame)cancelAnimationFrame(wheelFrame);
  wheelFrame=0;wheelTarget=null;
}
function zoomAt(next,clientX,clientY) {
  if(mode!=="tree" || !graph || !nodes.firstElementChild || !viewport.clientWidth)return;
  next=Math.max(minZoom,Math.min(maxZoom,Math.round(next*1000)/1000));
  if(next===scale)return;
  const frame=viewport.getBoundingClientRect(),before=stage.getBoundingClientRect();
  const px=clientX ?? frame.left+viewport.clientWidth/2;
  const py=clientY ?? frame.top+viewport.clientHeight/2;
  const ratio=next/scale;
  const x=before.left-frame.left+(1-ratio)*Math.max(0,Math.min(before.width,px-before.left));
  const y=before.top-frame.top+(1-ratio)*Math.max(0,Math.min(before.height,py-before.top));
  if(manualMode!=="tree")rememberMode("tree");
  scale=next;
  // SVG and cards share the same transform. No edge rebuild per wheel tick.
  frameStage(nodes.offsetWidth,nodes.offsetHeight,{x,y});
}
function layout(center=false) {
  if (!graph || !nodes.firstElementChild || !viewport.clientWidth) return;
  const previousMode = mode;
  const cardWidth = Math.max(244, Math.min(356, viewport.clientWidth - 56));
  if (stage.style.getPropertyValue("--card-width") !== cardWidth+"px") {
    stage.style.setProperty("--card-width", cardWidth+"px");
    naturalWidth = 0;
  }
  if (manualMode) {
    mode = manualMode;
  } else {
    if (!naturalWidth) {
      document.body.classList.remove("listmode");
      stage.style.width = "max-content";
      naturalWidth = nodes.offsetWidth;
    }
    const available = Math.max(0, viewport.clientWidth - 48);
    mode = naturalWidth * 0.8 <= available ? "tree" : "list";
    if (mode === "tree") scale = Math.min(1, Math.floor(available * 10 / naturalWidth) / 10);
  }
  const list=mode==="list";
  document.body.classList.toggle("listmode",list);
  $("tree").setAttribute("aria-pressed",String(!list)); $("list").setAttribute("aria-pressed",String(list));
  $("zoom").style.visibility=list ? "hidden" : "visible";
  const z=list ? 1 : scale;
  stage.style.width=list ? Math.max(0,viewport.clientWidth-32)+"px" : "max-content";
  const w=nodes.offsetWidth, h=nodes.offsetHeight;
  const recenter=center || !positioned || previousMode!==mode;
  if(recenter){cancelWheel();margins=null;}
  frameStage(w,h);
  edges.replaceChildren();
  if (!list) {
    const origin=stage.getBoundingClientRect(), cards=new Map();
    for (const c of nodes.querySelectorAll(".node")) cards.set(c.dataset.id,c.getBoundingClientRect());
    edges.setAttribute("viewBox","0 0 "+w+" "+h);
    for (const n of visibleNodes) {
      if (!n.parent || !cards.has(n.parent)) continue;
      const p=cards.get(n.parent),c=cards.get(n.id);
      const x1=(p.left+p.width/2-origin.left)/z, x2=(c.left+c.width/2-origin.left)/z;
      const y1=(p.bottom-origin.top)/z,y2=(c.top-origin.top)/z, mid=(y1+y2)/2;
      const line=document.createElementNS(ns,"path");
      line.setAttribute("d","M "+x1+" "+y1+" C "+x1+" "+mid+" "+x2+" "+mid+" "+x2+" "+y2);
      edges.append(line);
      for (const [cx,cy] of [[x1,y1],[x2,y2]]) {
        const port=document.createElementNS(ns,"circle");
        port.setAttribute("cx",cx); port.setAttribute("cy",cy); port.setAttribute("r","3.2");
        edges.append(port);
      }
    }
  }
  if(recenter) { viewport.scrollLeft=(viewport.scrollWidth-viewport.clientWidth)/2; viewport.scrollTop=0; }
  positioned=true;
}
function showNotice(s) { $("notice").textContent=s; $("notice").hidden=!s; }
function hasFeedSelection() {
  const selection = window.getSelection();
  return Boolean(selection?.rangeCount && !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(eventList));
}
function setPaused(value) {
  paused = value;
  $("tail").textContent = value ? "回到最新" : "暂停滚动";
  $("tail").dataset.paused = String(value);
}
function preserveReading() {
  if (!paused && (eventList.scrollTop > 1 || hasFeedSelection())) setPaused(true);
}
function releaseReading() {
  if (hasFeedSelection()) window.getSelection().removeAllRanges();
  selecting = false;
  eventList.scrollTop = 0;
  setPaused(false);
}
function showScope() {
  const agent = byId.get(eventAgentId);
  $("stream-agent").textContent = agent?.label || "";
  $("stream-agent").title = agent?.label || "";
  $("stream-agent").hidden = !agent;
  $("all-agents").hidden = !agent;
  eventList.setAttribute("aria-label", agent ? agent.label + "最近的公开输出和活动" : "各代理最近的公开输出和活动");
}
function openFeed(open) {
  $("feed").hidden = !open;
  $("stream-actions").hidden = !open;
  $("stream-toggle").setAttribute("aria-expanded", String(open));
}
function chooseAgent(id) {
  const previous = byId.get(eventAgentId);
  eventAgentId = id;
  for (const n of [previous, byId.get(id)]) if (n && cards.has(n.id)) updateCard(cards.get(n.id), n);
  openFeed(true);
  showScope();
  releaseReading();
  paintEvents();
  refresh(true);
}
function paintEvents() {
  if (!graph) return;
  preserveReading();
  if (paused || selecting) return;
  const source = graph.eventAgent ?? null;
  const items = (graph.events || []).filter(event => byId.has(event.agent) &&
    !/^::browser-complete\{/.test(event.text || "") &&
    (!source || source === eventAgentId) && (!eventAgentId || event.agent === eventAgentId));
  const waiting = source !== eventAgentId && (!window.agentTreeHost || window.agentTreeHost.canPoll);
  const missing = eventAgentId ? byId.get(eventAgentId)?.historyUnavailable :
    graph.nodes.every(n=>n.historyUnavailable);
  $("empty-events").textContent = waiting ? "正在读取所选动态…" :
    missing ? "本机暂时没有可读取的活动记录。" : "等待代理产生新活动…";
  $("empty-events").hidden = items.length > 0;
  const key = JSON.stringify(items.map(e => [e, byId.get(e.agent).label, byId.get(e.agent).parent]));
  if (key === eventKey) return;
  eventKey = key;
  const fragment = document.createDocumentFragment();
  for (const event of items) {
    const node = byId.get(event.agent);
    const row = el("li", "event");
    const time = el("time", "", localTime(event.when));
    time.dateTime = new Date(event.when).toISOString();
    const actor = node.parent ? "子代理 · " + node.label : "主代理";
    const body = el("span","event-body");
    if (event.kind === "activity" && event.purpose) {
      const purpose = el("span","event-purpose");
      purpose.textContent = event.purpose;
      body.append(purpose);
    }
    const label = event.text || "";
    const result = event.purpose && label.startsWith(event.purpose) ? label.slice(event.purpose.length).replace(/^\s*·\s*/, "") : label;
    if (result) body.append(el("span", "event-text", result));
    row.dataset.role = node.parent ? "child" : "main";
    row.append(time, el("span", "actor", actor), body);
    row.dataset.kind = event.kind;
    fragment.append(row);
  }
  eventList.replaceChildren(fragment);
}
async function readPanel(path, args = {}) {
  const url = new URL(path, window.location.href);
  for (const [key, value] of Object.entries(args)) url.searchParams.set(key, value);
  const response = await fetch(url, {
    cache: "no-store", headers: { "X-Agent-Tree": "1" }, signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw new Error("读取失败");
  return response.json();
}
function shouldPoll() {
  return !document.hidden && (!window.agentTreeHost || window.agentTreeHost.active);
}
const pollMs=1500;
let pollFailures=0;
function retryDelay() {
  pollFailures=Math.min(5,pollFailures+1);
  return pollMs * 2 ** (pollFailures-1);
}
// A host may reuse the same document after a thread or account switch. Clear
// paused events and hidden dialog contents as well as the visible node list.
function clearThread() {
  cancelWheel();
  margins=null;
  stopPan();
  closeAssignment();
  issued.clear();
  receipt=conversation=selected=eventAgentId=graph=null;
  byId.clear();
  cards.clear();
  folded.clear();
  visibleNodes=[]; branchSize.clear();
  statusFilter=""; hideDone=false; riskIndex=0;
  $("find-task").value="";
  $("filters").hidden=$("matches").hidden=$("overlap").hidden=true;
  $("overlap").textContent=$("overlap").title="";
  $("timeline").replaceChildren();
  topologyKey=layoutKey=eventKey="";
  positioned=false;
  naturalWidth=0;
  scale=1;
  if ($("details").open) $("details").close();
  $("conversation").hidden=$("task-receipt").hidden=true;
  $("tree-view").hidden=false;
  for(const id of ["messages","events","nodes","edges","fields","counts",
      "detailname","conversation-title","conversation-role","conversation-status",
      "receipt-title","receipt-info","route-start","route-end","route-detail"]) $(id).replaceChildren();
  $("fields").renderKey=$("counts").renderKey=null;
  $("chat").textContent="当前聊天";
  $("counts").textContent="正在读取代理状态…";
  $("time").textContent="等待首次同步";
  $("tail").disabled=true;
  $("empty-events").hidden=false;
  $("empty-events").textContent="等待代理产生新活动…";
  releaseReading();
  showScope();
  showNotice("");
}
async function refresh(force = false) {
  if (!shouldPoll() || (inFlight && !force)) return;
  if (conversation) return refreshConversation();
  clearTimeout(timer);
  const request = ++requestNumber;
  inFlight = request;
  let delay=pollMs;
  try {
    const host = window.agentTreeHost;
    const data = await (host ? host.read(eventAgentId) : readPanel("/api/tree", eventAgentId ? {event_agent_id:eventAgentId} : {}));
    if (inFlight !== request) return;
    if(!data.nodes?.some(n=>n.id===data.root)) throw Error("root");
    if (graph && focusOf(graph)!==focusOf(data)) clearThread();
    preserveReading();
    restoreMode(data.focus || data.root);
    reconcileAssignments(data);
    graph=data; byId=new Map(data.nodes.map(n=>[n.id,n]));
    if (eventAgentId && !byId.has(eventAgentId)) {
      eventAgentId = null;
      releaseReading();
    }
    if (selected && !byId.has(selected)) $("details").close();
    const root=byId.get(data.root);
    $("chat").textContent=root.label;
    paintTree();
    updateDetails();
    showScope();
    paintEvents();
    $("tail").disabled = false;
    $("time").textContent="最近同步 "+localTime(host ? host.updated : Date.now());
    const live = !host || host.live;
    $("connection").dataset.live=String(live);
    $("connection").textContent=live ? "实时同步" : host?.canPoll ? "正在接通" : "本次快照";
    showNotice(data.limitReached?"当前最多显示 256 个代理。":"");
    pollFailures=0;
  } catch (error) {
    if (inFlight !== request) return;
    if (error?.unloaded && graph) clearThread();
    delay=retryDelay();
    $("connection").dataset.live="false"; $("connection").textContent=graph ? "等待重连" : "等待读数";
    showNotice(error?.unloaded?"Codex 尚未加载这条聊天，正在自动重连。":
      graph?"暂时未能刷新，显示上次状态。":"正在等候当前聊天的活动记录。");
  } finally {
    if (inFlight === request) {
      inFlight = 0;
      if (shouldPoll()) timer=setTimeout(refresh,delay);
    }
  }
}
for (const next of ["tree","list"]) $(next).onclick=()=>pickMode(next);
function openConversation(id) {
  const node = byId.get(id);
  if (!node || conversation?.id === id) return;
  clearTimeout(timer);
  inFlight = 0;
  conversation = {id, epoch:null, start:0, end:0, sentCount:0, sentIndex:-1,
                  assistant:roleName(node),left:viewport.scrollLeft,top:viewport.scrollTop,
                  exchange:false,log:[],positions:[null,null],review:node.review};
  showExchanges(false);
  $("tree-view").hidden = true;
  $("conversation").hidden = false;
  $("conversation-title").textContent = node.label;
  $("chat-actions").hidden=!window.agentTreeHost || Boolean(graph.controls && !node.route);
  $("chat-report").hidden=!node.parent;
  $("chat-direct").textContent=directLabel(node);
  $("conversation-role").textContent = conversation.assistant + "对话 · 共 " + byId.size + " 个代理";
  $("show-sent").hidden = true;
  $("show-sent").disabled = false;
  $("messages").replaceChildren();
  $("earlier-messages").hidden = true;
  $("earlier-messages").disabled = false;
  $("conversation-status").textContent = "正在读取对话…";
  $("connection").textContent = "正在读取";
  $("connection").dataset.live = "false";
  $("back-to-tree").focus({preventScroll:true});
  refresh(true);
}

function returnToTree() {
  const id = conversation?.id;
  if (!id) return;
  const {left,top}=conversation;
  clearTimeout(timer);
  inFlight = 0;
  conversation = null;
  $("conversation").hidden = true;
  $("tree-view").hidden = false;
  $("messages").replaceChildren();
  $("timeline").replaceChildren();
  layout();
  viewport.scrollTo(left,top);
  cards.get(id)?.querySelector(".node-chat")?.focus({preventScroll:true});
  refresh(true);
}

function showExchanges(enabled) {
  const view=conversation, scroll=$("conversation-scroll");
  if(!view)return;
  if(view.epoch) view.positions[+view.exchange]=scroll.scrollTop;
  view.exchange=enabled;
  $("talk").setAttribute("aria-pressed",String(!enabled));
  $("exchange").setAttribute("aria-pressed",String(enabled));
  $("messages").hidden=enabled;
  $("timeline").hidden=$("delivery-info").hidden=!enabled;
  $("show-sent").hidden=enabled || !view.sentCount;
  if(view.epoch){
    updateConversationStatus(view);
    scroll.scrollTop=view.positions[+enabled] ?? scroll.scrollHeight;
  }
}
$("talk").onclick=()=>showExchanges(false);
$("exchange").onclick=()=>showExchanges(true);
function updateConversationStatus(view) {
  const n=byId.get(view.id);
  $("earlier-messages").textContent=view.exchange?"查找更早的沟通":"查看更早的消息";
  $("conversation-status").textContent=view.exchange ?
    ($("timeline").childElementCount ? "" : view.start ? "当前页没有沟通记录，可向前查找。" : "还没有可核实的公开沟通记录。") :
    view.end ? "" : n && awaitingTask(n) && n.route ?
    "尚无执行记录。点「启动任务」把指令发给这个子代理，主对话不会收到消息。" : "这条对话暂时还没有公开消息。";
}
function renderLog(view,page,earlier,replace) {
  const labels={parent:"直属上级 → 当前代理",child:"直属子代理 → 当前代理",upstream:"向上级汇报 · 发送记录",agent:"协作代理发来消息"};
  const actions={spawn_agent:"首次委派",followup_task:"追加任务",send_message:"上级发来消息"};
  const items=page.messages.filter(m=>Object.hasOwn(labels,m.role)).map(m=>({
    when:m.when,role:m.role,text:m.text,title:m.source==="guidance"?"上级纠偏 · 子代理已接收":
      m.source==="sender" ? (actions[m.action]||"上级委派")+" · 发送记录" : labels[m.role]
  }));
  if(replace)view.log=[];
  if(earlier)view.log.unshift(...items);else view.log.push(...items);
  if(Object.hasOwn(page,"review"))view.review=page.review;
  const r=view.review, received=byId.get(view.id)?.reportedAt;
  const key=JSON.stringify([view.log.length,r,received]);
  if(!replace && key===view.logKey)return;
  view.logKey=key;
  const rows=view.log.slice();
  const sent=(when,title)=>{ if(when)rows.push({when,title,role:"receipt"}); };
  if(r?.firstOffered && r.firstOffered!==r.offered)sent(r.firstOffered,"已首次向上级提供任务信息");
  if(r?.offered)sent(r.offered,r.starting?"已向上级报到":"最近一次向上级提供进度");
  if(r?.guided && !rows.some(m=>m.title==="上级纠偏 · 子代理已接收" && Math.abs(m.when-r.guided)<5000))
    sent(r.guided,"已接收上级纠偏");
  sent(received,"直属上级收到本轮消息");
  const entries=document.createDocumentFragment();
  for(const item of rows.sort((a,b)=>(a.when||0)-(b.when||0))){
    const li=el("li","chat-entry"), meta=el("div","chat-meta");
    li.dataset.role=item.role;
    meta.append(el("strong","",item.title));
    if(item.when)meta.append(el("time","",localTime(item.when,true)));
    li.append(meta);
    if(item.text)li.append(el("p","exchange-text",item.text));
    entries.append(li);
  }
  $("timeline").replaceChildren(entries);
}
function paintMessages(view, page, earlier) {
  const scroll = $("conversation-scroll");
  const list = $("messages");
  const previousHeight = scroll.scrollHeight;
  const wasAtBottom = previousHeight - scroll.clientHeight - scroll.scrollTop < 48;
  const replace = view.epoch !== page.epoch;
  if (replace) {
    list.replaceChildren();
    view.sentIndex = -1;
    view.positions=[null,null];
  }
  $("conversation-role").textContent = view.assistant + "对话 · 共 " + (page.agentCount || byId.size) + " 个代理";
  const fragment = document.createDocumentFragment();
  const names = {user:"你", parent:"直属上级", agent:"协作代理", assistant:view.assistant,
                 upstream:"向上级汇报 · 发送记录",child:"来自直属子代理"};
  for (const message of page.messages) {
    const row = el("li", "chat-entry");
    row.dataset.role = message.role;
    const meta = el("div", "chat-meta");
    const sent = message.source === "sender" && message.role === "parent";
    const captions = {spawn_agent:"首次委派", followup_task:"追加任务", send_message:"发来消息"};
    const author = message.source==="guidance" && message.role==="parent" ? "直属上级 · 纠偏" : names[message.role] || "代理";
    meta.append(el("strong", "", sent ? author + " · " + (captions[message.action] || "委派") : author));
    if (sent) {
      row.dataset.sent = "true";
      row.tabIndex = -1;
      meta.append(el("span","sent-origin","来自发送记录"));
    }
    if (message.when) {
      const time = el("time", "", localTime(message.when, true));
      time.dateTime = new Date(message.when).toISOString();
      meta.append(time);
    }
    row.append(meta, el("p", "chat-text", message.text));
    fragment.append(row);
  }
  if (earlier && !replace) list.prepend(fragment);
  else list.append(fragment);
  const jump = $("show-sent");
  const count = page.sentCount || 0;
  jump.hidden = view.exchange || !count;
  if (replace || view.sentCount !== count) {
    view.sentCount = count;
    view.sentIndex = -1;
    jump.textContent = "查看委派 " + count;
    jump.title = "按时间顺序查看主代理发出的任务";
  }
  view.start = replace || earlier ? page.start : view.start;
  view.end = replace || !earlier ? page.end : view.end;
  view.epoch = page.epoch;
  $("earlier-messages").hidden = view.start === 0;
  const child=byId.get(view.id);
  if(child?.independent && view.end) $("chat-direct").textContent="直接发送";
  renderLog(view,page,earlier,replace);
  updateConversationStatus(view);
  if (replace) scroll.scrollTop = scroll.scrollHeight;
  else if (earlier) scroll.scrollTop += scroll.scrollHeight - previousHeight;
  else if (page.messages.length && wasAtBottom) scroll.scrollTop = scroll.scrollHeight;
}

async function refreshConversation(earlier = false) {
  const view = conversation;
  if (!view || !shouldPoll()) return;
  clearTimeout(timer);
  const request = ++requestNumber;
  inFlight = request;
  const args = {agent_id:view.id};
  if (view.epoch) {
    args.epoch = view.epoch;
    if (earlier) args.before = view.start;
    else args.after = view.end;
  }
  $("earlier-messages").disabled = earlier;
  let delay = pollMs;
  try {
    const host = window.agentTreeHost;
    const page = await (host ? host.readChat(args,focusOf(graph)) : readPanel("/api/conversation", args));
    if (request !== inFlight || conversation !== view) return;
    if (page.id !== view.id || !Array.isArray(page.messages) || typeof page.epoch !== "string") throw Error("page");
    if (earlier && page.epoch === view.epoch &&
        (page.end !== view.start || page.start >= page.end || page.end - page.start !== page.messages.length)) {
      throw Error("history cursor");
    }
    paintMessages(view, page, earlier);
    $("connection").textContent = "实时同步";
    $("connection").dataset.live = "true";
    pollFailures=0;
    if (view.end < page.total) delay = 50;
    return true;
  } catch (error) {
    if (request !== inFlight || conversation !== view) return;
    if (error?.changed || error?.unloaded) {
      clearThread();
      $("connection").textContent = "正在重连";
      $("connection").dataset.live = "false";
      return refresh(true);
    }
    delay=retryDelay();
    $("connection").textContent = "等待重连";
    $("connection").dataset.live = "false";
    $("conversation-status").textContent = "这次没读到对话，正在重试。";
  } finally {
    if (request === inFlight && conversation === view) {
      inFlight = 0;
      $("earlier-messages").disabled = false;
      if (shouldPoll()) timer = setTimeout(refresh, delay);
    }
  }
}

$("back-to-tree").onclick = returnToTree;
$("show-sent").onclick = async () => {
  const view = conversation;
  if (!view?.sentCount || !shouldPoll() || $("earlier-messages").disabled) return;
  const button = $("show-sent");
  button.disabled = true;
  try {
    let sent = $("messages").querySelectorAll('[data-sent="true"]');
    // The newest page may already contain a follow-up but omit the first task.
    // Fetch only on demand. Limit each click so very long threads stay responsive.
    const deadline = performance.now() + 3500;
    for (let pages = 0; sent.length < view.sentCount && view.start > 0; pages++) {
      if (pages >= 6 || performance.now() >= deadline) {
        button.textContent = "继续查找委派";
        button.title = "已找到 " + sent.length + "/" + view.sentCount + " 条，点击继续向前查找";
        return;
      }
      button.textContent = "正在查找…";
      const start = view.start, epoch = view.epoch;
      const ok = await refreshConversation(true);
      if (conversation !== view || epoch !== view.epoch) return;
      if (!ok || view.start >= start || !shouldPoll()) {
        button.textContent = "重试查找";
        button.title = "点击重新读取更早的委派";
        return;
      }
      sent = $("messages").querySelectorAll('[data-sent="true"]');
    }
    if (!sent.length || sent.length !== view.sentCount) {
      button.textContent = "重试查找";
      button.title = "委派记录尚未同步完整，请稍后重试";
      return;
    }
    view.sentIndex = (view.sentIndex + 1) % sent.length;
    const target = sent[view.sentIndex];
    target.scrollIntoView({block:"start", behavior:"instant"});
    target.focus({preventScroll:true});
    button.textContent = "委派 " + (view.sentIndex + 1) + "/" + sent.length;
    button.title = sent.length > 1 ? "跳转到下一条委派" : "定位委派原文";
  } finally {
    if (conversation === view) button.disabled = false;
  }
};
$("earlier-messages").onclick = () => refreshConversation(true);
document.addEventListener("keydown", event => {
  if ($("assignment").open) return;
  if (conversation && event.key === "Escape") {
    event.preventDefault();
    returnToTree();
  }
});
$("smaller").onclick=()=>zoomAt(scale-.1);
$("larger").onclick=()=>zoomAt(scale+.1);
$("reset").onclick=()=>{scale=1;pickMode("tree");};
viewport.addEventListener("wheel",event=>{
  if(mode!=="tree" || !nodes.firstElementChild || pan || event.defaultPrevented ||
     event.shiftKey || event.altKey || event.metaKey || event.ctrlKey ||
     !event.deltaY || Math.abs(event.deltaX)>Math.abs(event.deltaY))return;
  event.preventDefault();
  event.stopPropagation();
  const unit=event.deltaMode===1 ? 20 : event.deltaMode===2 ? viewport.clientHeight : 1;
  const delta=Math.min(1,Math.abs(event.deltaY)*unit/60)*Math.sign(event.deltaY);
  wheelTarget={scale:Math.max(minZoom,Math.min(maxZoom,(wheelTarget?.scale ?? scale)-delta*.1)),
    x:event.clientX,y:event.clientY};
  if(!wheelFrame)wheelFrame=requestAnimationFrame(()=>{
    const t=wheelTarget;
    wheelTarget=null; wheelFrame=0;
    if(t)zoomAt(t.scale,t.x,t.y);
  });
},{passive:false});
function stopPan(event) {
  if(!pan || (event?.pointerId!=null && event.pointerId!==pan.id))return;
  const {id}=pan;
  pan=null;
  viewport.classList.remove("panning");
  if(viewport.hasPointerCapture(id))viewport.releasePointerCapture(id);
}
viewport.addEventListener("pointerdown",event=>{
  if(mode!=="tree" || event.pointerType!=="mouse" || !event.isPrimary || event.button!==0 ||
     event.target.closest(".node") || !nodes.firstElementChild)return;
  const box=viewport.getBoundingClientRect();
  if(event.clientX-box.left>=viewport.clientWidth || event.clientY-box.top>=viewport.clientHeight)return;
  event.preventDefault();
  cancelWheel();
  const treeBox=stage.getBoundingClientRect();
  pan={id:event.pointerId,x:event.clientX,y:event.clientY,left:treeBox.left-box.left,top:treeBox.top-box.top};
  viewport.setPointerCapture(event.pointerId);
  viewport.classList.add("panning");
});
viewport.addEventListener("pointermove",event=>{
  if(pan?.id!==event.pointerId || mode!=="tree")return;
  if(manualMode!=="tree")rememberMode("tree");
  frameStage(nodes.offsetWidth,nodes.offsetHeight,{
    x:pan.left+event.clientX-pan.x,y:pan.top+event.clientY-pan.y
  });
});
for(const type of ["pointerup","pointercancel","lostpointercapture"])viewport.addEventListener(type,stopPan);
window.addEventListener("blur",stopPan);
$("stream-toggle").onclick = () => openFeed($("feed").hidden);
$("all-agents").onclick = () => { chooseAgent(null); $("stream-toggle").focus({preventScroll:true}); };
$("tail").onclick = () => {
  if (paused) { releaseReading(); paintEvents(); }
  else setPaused(true);
};
eventList.addEventListener("scroll", preserveReading, {passive:true});
document.addEventListener("selectionchange", preserveReading);
eventList.addEventListener("pointerdown", e => { if (e.button === 0) selecting = true; });
function endSelection() {
  if (!selecting) return;
  selecting = false;
  paintEvents();
}
window.addEventListener("pointerup", endSelection);
window.addEventListener("pointercancel", endSelection);
window.addEventListener("blur", endSelection);
$("close").onclick=()=>$("details").close();
$("view-answer").onclick=()=>{ const id=selected; $("details").close(); openConversation(id); };
$("continue-task").onclick=()=>{ const id=selected; $("details").close(); openAssignment(id,"direct"); };
$("details").addEventListener("close",()=>{selected=null;});
$("details").addEventListener("click",e=>{
  if(e.target===e.currentTarget){const rect=e.target.getBoundingClientRect(); if(e.clientX<rect.left || e.clientX>rect.right || e.clientY<rect.top || e.clientY>rect.bottom) e.target.close();}});
const treeResize = new ResizeObserver(()=>layout());
treeResize.observe(viewport);
treeResize.observe(nodes);
// Control stays inside the fullscreen MCP widget. The real graph remains authoritative.
let assignment=null,receipt=null;
const issued=new Map();
const assignDialog=$("assignment");
const operations={
  spawn:["添加子代理","让它做什么","例如：检查报告第二节的单位，把有问题的行列出来。","不继承聊天记录，使用当前账号额度。"],
  direct:["发指令","补充要求","例如：先核对第二部分，暂时不要改文件。","沿用原来的代理和上下文。"],
  report:["向上级汇报","请它向上级说什么","例如：汇报目前的进度，并请上级确认下一步。","由这个代理联系自己的直属上级。"]
};
const focusOf=g=>g?.focus || g?.root;
function setReceipt(title,info="",id=null) {
  receipt={title,info,id};
  $("receipt-title").textContent=title;
  $("receipt-info").textContent=info;
  $("receipt-link").hidden=!id;
  $("task-receipt").hidden=false;
}
$("receipt-close").onclick=()=>{$("task-receipt").hidden=true;receipt=null;};
$("receipt-link").onclick=()=>{if (receipt?.id) openConversation(receipt.id);};
function reconcileAssignments(data) {
  if (graph && focusOf(graph)!==focusOf(data)) {
    // A fresh read while previewing from a child conversation can be the
    // first response from the new thread. Drop its predecessor immediately.
    clearThread();
    refresh(true);
    return;
  }
  if (assignment && !assignment.dispatching) {
    const current=data.nodes.find(n=>n.id===assignment.target.id);
    if (!current || current.parent!==assignment.target.parent || current.route!==assignment.target.route ||
        assignment.focus!==focusOf(data)) {
      closeAssignment();
      setReceipt("目标代理已变化","请重新选择，刚才的草稿没有发送。");
    }
  }
  for (const [key,r] of issued) {
    if (Date.now()-r.created>30*60*1000) {issued.delete(key);continue;}
    const match=data.nodes.find(n=>n.independent && n.parent===r.parent && n.startRequest===key &&
      n.route===r.path && (!r.id || r.id===n.id));
    if (!match) continue;
    issued.delete(key);
    if (receipt?.request===key) {
      const label=match.state==="error" ? "子任务遇到错误" : match.state==="done" ? "子任务已完成" :
        match.state==="running" || r.ack ? "独立子代理已启动" : "已找到子任务，请核对状态";
      setReceipt(label,r.missingReview ? "子任务已开工，跟进未启用。请查看任务详情。" : match.label,match.id);
    }
  }
}
const independentAction = session => session.op==="spawn" || (session.op==="direct" && session.target.independent);
const independentReady = () => graph?.controls?.version>=2 && graph.controls.independent===true;
const canSupervise = () => graph?.controls?.version>=3 && graph.controls.supervision===true;
const canBackground = () => graph?.controls?.version>=4 && graph.controls.background===true;
const oldServiceNote = "这个窗口尚未载入直启服务。请重开 Codex 后再试，任务不会转给主聊天。";
function commandError(message="") {
  $("assign-error").hidden=!message;
  $("assign-error").textContent=message;
}
function closeAssignment() {
  assignment=null;
  if (assignDialog.open) assignDialog.close();
  $("assign-form").reset();
  $("assign-text").value=$("assign-title").value=$("assign-prompt").value="";
  $("assign-summary").textContent="";
  $("source-list").replaceChildren();
  $("source-content").value=$("source-preview").textContent=$("source-help").textContent="";
  $("source-chooser").hidden=$("work-context").hidden=$("watch-choice").hidden=true;
  $("background-list").replaceChildren();
  $("background-count").textContent="";
  $("background-list").hidden=$("auto-choice").hidden=true;
  $("background-expand").setAttribute("aria-expanded","false");
  delete $("work-context").dataset.automatic;
  $("assign-review").querySelector("details").open=false;
  commandError();
}
const sourceText = () => $("source-content").value;
const sourceSelection = () => sourceText().slice($("source-content").selectionStart,$("source-content").selectionEnd).trim();
const shortExcerpt = s => Array.from(s).slice(0,2400).join("").trim();
const contextSource = session=>session.initial ? session.target.parent : session.target.id;
const isStart = session=>session.op==="spawn" || session.initial;
const sourceLabel = (session,item) => item.sourceId===contextSource(session) ? "上级回答" : "当前聊天";
// Rank a small, immutable set locally. Typing never sends a draft or runs a model.
function backgroundTerms(text) {
  const tokens=new Set();
  const normalized=text.normalize("NFKC").toLowerCase()
    .replace(/(?:请你|你帮我|麻烦|好好|帮忙|帮我|一下|看看|看一下|怎么|如何|相关|别人|这些|那些|这里|之前|刚才|现在|继续|一下子|上面|下面|这个|那个|这个任务|根据|当前|进行|需要|已经|确认|可以|内容|工作|结果|任务|直接|然后|的是|的话|我们|它的)/g," ");
  for (const word of normalized.match(/[a-z][a-z0-9_.+-]+|[\u3400-\u9fff]+|\d{2,}/g)||[]) {
    if (/^[\u3400-\u9fff]/.test(word)) {
      for (let i=1;i<word.length;i++) {
        const pair=word.slice(i-1,i+1);
        if (!/[我你它了的啊吧吗呢]/.test(pair)) tokens.add(pair);
      }
    } else if (!/^(the|and|an|for|but|to|by|or|this|it|with|from|on|of|is|as|me|you|please|that|can|check|look|at)$/.test(word)) {
      tokens.add(word.replace(/[.+-]+$/,""));
    }
  }
  return tokens;
}
function matchingBackground(session,task) {
  if (!task.trim() || !session.pool?.parts.length) return [];
  const ref=session.reference, original=session.options.find(o=>o.key===ref?.key);
  const terms=backgroundTerms(task);
  const quoted=backgroundTerms(ref?.text || "");
  const common=(a,b)=>{
    let n=0;
    for (const token of a) if (b.has(token)) n+=/^[a-z]/.test(token)?2:1;
    return n;
  };
  const seen=new Set();
  const parts=session.pool.parts.filter(part=>{
    if (ref && part.sourceId===ref.sourceId &&
        (original?.text.includes(part.text) || part.text.includes(ref.text) || ref.text.includes(part.text))) return false;
    const key=part.text.replace(/\s+/g,"").toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map((part,i)=>{
    const words=backgroundTerms(part.text);
    const hits=common(words,terms);
    const anchored=common(words,quoted);
    const near=part.sourceId===contextSource(session);
    const limit=part.role==="user" && /只|范围|保留|限制|不要|不能|别改|暂时|必须|禁止|不得|要求|请勿|仅|avoid|never|don't|without/i.test(part.text);
    const priority=(near?2:0)+(part.role==="user"?3:part.role==="answer"?2:0)+(limit?2:0);
    const score=5*Math.min(10,hits)+Math.min(10,anchored)*3+priority+5/(1+i/4);
    return {part,words,hits,anchored,near,limit,score,i};
  });
  const relevant=parts.filter(x=>x.hits>0 || x.anchored>0).sort((a,b)=>b.score-a.score);
  const follow=/这|那|刚才|接着|上面|前面|相关|之前|继续|补充|改一下|如上|照着|此处|基于|前文|上述|其余|same|previous|above|continue/i.test(task);
  const seed=relevant[0] || ((follow || !terms.size) && !ref && parts.find(x=>x.near));
  if (!seed && !ref) return [];
  const anchorTexts=[...quoted];
  if (seed) for (const word of seed.words) anchorTexts.push(word);
  const anchor=new Set(anchorTexts);
  const selected=[],counts=new Map();
  for (const x of parts) {
    const same=seed && x.part.group===seed.part.group;
    const overlap=common(x.words,anchor);
    const match=x.hits || x.anchored;
    const adjacent=seed && follow && x.near && Math.abs(x.i-seed.i)<4 &&
      Math.abs(x.part.when-seed.part.when)<15*60*1000 && x.limit;
    if (!(x===seed || match || same || overlap>=2 || adjacent)) continue;
    // Routine progress lines should not displace goals, constraints and findings.
    if (x.part.role==="progress" && x!==seed && !match && overlap<2) continue;
    x.weight=x.score+(same?4:0)+Math.min(6,overlap);
    selected.push(x);
  }
  const result=[];
  for (const x of selected.sort((a,b)=>b.weight-a.weight || a.i-b.i)) {
    const kind=x.part.role, k=x.part.group+"/"+kind;
    if ((counts.get(k)||0)>=(kind==="answer"?2:1) || (kind==="progress" && counts.has("progress"))) continue;
    if (result.some(p=>p.text.includes(x.part.text) || x.part.text.includes(p.text))) continue;
    counts.set(kind,true);
    counts.set(k,(counts.get(k)||0)+1);
    result.push(x.part);
    if (result.length>=6) break;
  }
  return result.sort((a,b)=>a.when-b.when);
}
const partIdentity = p=>p.sourceId+"|"+p.role+"|"+p.text;
const selectedParts = session=>session.automatic && isStart(session) && $("auto-background").checked ?
  (session.matches || []).filter(p=>!session.excluded.has(partIdentity(p))).slice(0,6) : [];
function updateBackgroundCount(s) {
  const parts=selectedParts(s), on=$("auto-background").checked;
  const chars=parts.reduce((n,p)=>n+Array.from(p.text).length,0);
  $("background-count").textContent=s.loading ? "正在读取近期消息…" : !on ? "不自动附加聊天内容" :
    s.fetchFailed ? "未读到背景，请刷新或关闭" : !s.pool?.parts.length ? "暂无可用的公开消息" :
    !$("assign-text").value.trim() ? "填写任务后匹配近期要求和回答" :
    s.matches.length ? "已选 "+parts.length+" 段 · "+chars+" 字" : "未匹配到相关内容，可手选原文";
  const expanded=s.expanded && on && s.matches.length>0 && !s.loading;
  $("background-list").hidden=!expanded;
  $("background-expand").hidden=!on || !s.matches.length || s.loading;
  $("background-expand").textContent=expanded?"收起":"查看";
  $("background-expand").setAttribute("aria-expanded",String(!!expanded));
  $("background-refresh").hidden=s.loading;
}
function updateBackground(s) {
  if (!s?.automatic || !isStart(s) || assignment!==s) return;
  const task=$("assign-text").value.trim();
  s.matches=!s.loading && $("auto-background").checked && task ?
    matchingBackground(s,(s.initial ? "" : $("assign-title").value.trim()+" ")+task) : [];
  const list=$("background-list");
  const labels={user:"用户要求",answer:"回答",progress:"进度"};
  const rows=s.matches.map(p=>{
    const row=el("label","background-part");
    const box=el("input");
    box.type="checkbox";
    box.checked=!s.excluded.has(partIdentity(p));
    box.onchange=()=>{
      if (assignment!==s || s.busy) return;
      if (box.checked) s.excluded.delete(partIdentity(p));
      else s.excluded.add(partIdentity(p));
      updateBackgroundCount(s);
    };
    const detail=el("div");
    const origin=p.sourceId===contextSource(s)?"上级":"主聊天";
    detail.append(el("small","",origin+" · "+labels[p.role]+"   "+localTime(p.when,true)),el("p","",p.text));
    row.append(box,detail);
    return row;
  });
  list.replaceChildren(...rows);
  updateBackgroundCount(s);
}
$("auto-background").onchange=()=>{
  if (assignment && !assignment.busy) {updateBackground(assignment);setWorking(false);}
};
$("background-expand").onclick=()=>{
  if (!assignment || assignment.busy) return;
  assignment.expanded=!assignment.expanded;
  updateBackgroundCount(assignment);
};
$("background-refresh").onclick=()=>{
  if (!assignment || assignment.busy || assignment.loading) return;
  commandError();
  fetchSources(assignment);
};
function checkSelection() {
  const active=assignment && !assignment.busy && !$("source-chooser").hidden;
  const size=Array.from(sourceSelection()).length;
  $("source-part").disabled=!active || !size || size>2400;
  $("source-all").disabled=!active || !sourceText() || Array.from(sourceText()).length>2400;
  $("source-help").textContent=size ? (size>2400?"选区超过 2400 字，请缩短。":"已选 "+size+" 字，点击「只引用选中部分」确认。") :
    Array.from(sourceText()).length>2400 ? "长回答默认引用前 2400 字。可在原文里选取其他部分。" : "可拖选其中几句话，或引用整段。";
}
function loadChoice() {
  const option=assignment?.options?.[$("source-list").selectedIndex];
  $("source-content").value=option?.text || "";
  $("source-content").setSelectionRange(0,0);
  $("source-content").scrollTop=0;
  checkSelection();
}
function previewSource(session) {
  const ref=session.reference, count=session.options?.length || 0;
  $("source-title").textContent=ref ? "已引用"+sourceLabel(session,ref) : session.loading ? "正在读取公开回答…" : count ? "未引用回答" : "暂无可引用的回答";
  $("source-title").dataset.manual=String(!!ref);
  if (session.automatic && !ref && count) $("source-title").textContent="补充原文（选填）";
  if (ref && Array.from(ref.text).length===2400) $("source-title").textContent+=" · 2400 字";
  $("source-edit").hidden=session.loading || (session.automatic && !count);
  $("source-edit").textContent=!count ? "重新读取" : ref ? "换一段" : "选择引用";
  $("source-edit").setAttribute("aria-expanded","false");
  $("source-remove").hidden=!ref;
  $("source-preview").textContent=ref?.text || "";
  $("source-preview").hidden=!ref;
  $("source-chooser").hidden=true;
  updateBackground(session);
}
function applySource(text) {
  const session=assignment;
  if (!session || session.busy || !isStart(session)) return;
  const item=session.options[$("source-list").selectedIndex];
  if (!item || !text || Array.from(text).length>2400 || !item.text.includes(text)) return;
  session.reference={key:item.key,sourceId:item.sourceId,text};
  previewSource(session);
  setWorking(false);
}
async function fetchSources(session) {
  if (session.loading) return;
  const token=session.loadToken=Symbol();
  const previous=session.reference;
  session.fetchFailed=false;
  session.loading=true;
  previewSource(session);
  setWorking(false);
  try {
    const {items,background}=await window.agentTreeHost.excerpts(session.focus,contextSource(session),session.automatic);
    if (token!==session.loadToken || assignment!==session || session.focus!==focusOf(graph)) return;
    session.options=items;
    session.pool=background;
    $("source-list").replaceChildren(...items.map((it,i)=>{
      const option=el("option","",sourceLabel(session,it)+" · "+localTime(it.when)+" · "+it.text.slice(0,32));
      option.value=String(i);
      return option;
    }));
    const it=session.automatic ? previous && items.find(x=>x.sourceId===previous.sourceId && x.text.includes(previous.text)) : items[0];
    session.reference=it ? {key:it.key,sourceId:it.sourceId,text:session.automatic?previous.text:shortExcerpt(it.text)} : null;
    if (previous && session.automatic && !it) commandError("原选段已不在近期回答里，请重新选取。");
  } catch {
    if (assignment!==session) return;
    if(token!==session.loadToken)return;
    session.options=[];
    session.pool=null;
    $("source-list").replaceChildren();
    $("source-content").value="";
    session.reference=null;
    session.fetchFailed=true;
  } finally {
    if (assignment===session && token===session.loadToken) {
      session.loading=false;
      previewSource(session);
      if (session.fetchFailed && !session.options.length) $("source-title").textContent="未读取到回答，未引用";
      if (!session.busy) setWorking(false);
    }
  }
}
$("source-edit").onclick=()=>{
  const s=assignment;
  if (!s || s.busy || s.loading) return;
  if (!s.options.length) {s.fetchFailed=false;fetchSources(s);return;}
  if (!$("source-chooser").hidden) {previewSource(s);setWorking(false);return;}
  const pick=s.options.findIndex(x=>x.key===s.reference?.key);
  $("source-list").selectedIndex=Math.max(0,pick);
  $("source-chooser").hidden=false;
  $("source-title").textContent="选择回答";
  $("source-preview").hidden=true;
  $("source-edit").setAttribute("aria-expanded","true");
  $("source-edit").textContent="收起";
  loadChoice();
  setWorking(false);
};
$("source-remove").onclick=()=>{if (assignment && !assignment.busy) {assignment.reference=null;previewSource(assignment);setWorking(false);}};
$("source-list").onchange=loadChoice;
for (const evt of ["select","mouseup","keyup","touchend"]) $("source-content").addEventListener(evt,checkSelection);
$("source-part").onclick=()=>applySource(sourceSelection());
$("source-all").onclick=()=>applySource(sourceText().trim());
function watchInfo() {
  $("watch-info").textContent=$("watch-child").checked ?
    (graph?.controls?.fastNotice ? "开工就准备好摘要，上级工具返回或收到新输入时同步。" : "当前服务等进度写入后同步。") :
    "只独立执行。需要上级知道时，可手动汇报。";
}
$("watch-child").onchange=watchInfo;
function changeOperation(op) {
  const session=assignment;
  if (!session || session.busy || !Object.hasOwn(operations,op)) return;
  const n=session.target, parent=byId.get(n.parent);
  if (op==="report" && !parent) return;
  const initial=!!(op==="direct" && graph?.controls?.localTasks && awaitingTask(n) &&
    n.startRequest && parent?.route && n.id!==session.focus);
  if(initial!==!!session.initial) {
    session.loadToken=null;
    session.options=session.pool=session.reference=null;
    session.matches=[];session.excluded.clear();
    session.loading=session.fetchFailed=session.expanded=false;
    $("source-content").value="";
    $("source-list").replaceChildren();
  }
  session.initial=initial;
  session.op=op;
  session.plan=null;
  const [heading,label,placeholder,hint]=operations[op];
  const run=independentAction(session);
  const report=n.independent && op==="report";
  const options=isStart(session) && (canSupervise() || canBackground());
  $("work-context").hidden=!options;
  $("watch-choice").hidden=!canSupervise();
  $("auto-choice").hidden=!canBackground() || !session.automatic;
  $("work-context").dataset.automatic=String(!!session.automatic);
  $("assign-form").dataset.options=String(options);
  if (options) {
    watchInfo();
    if (!session.options && !session.loading) fetchSources(session);
    else previewSource(session);
  }
  $("assign-form").dataset.independent=String(!!run);
  $("run-note").hidden=!run;
  $("run-explanation").textContent=initial ? "在这张卡片上开工，不新建代理，不给主聊天发消息。" :
    options ? "独立开工，不占用上级的聊天队列。" : op==="spawn" ? "在同一目录独立开工，不给上级发消息。" :
    "指令只发给这个子代理，沿用它的对话。";
  $("assign-heading").textContent=op==="direct" ? directLabel(n) : heading;
  $("assign-title-line").hidden=op!=="spawn";
  $("assign-label").textContent=report ? "提交给直属上级的内容" : initial ? operations.spawn[1] : label;
  $("assign-text").placeholder=report ? "例如：表 2 已检查，第三行需要确认单位。" : initial ? operations.spawn[2] : placeholder;
  $("assign-hint").textContent=report ? "核对后加入直属上级队列，不打断正在进行的工作。" :
    op==="direct" && !n.parent && !n.independent ? "会在主对话新增一条消息。要单独开工，请选「加子代理」。" :
    op==="direct" && awaitingTask(n) ? "复用这张卡片，只发送本次填写的内容。" :
    op==="direct" && n.parent && !n.independent && n.id!==session.focus ? "这是原生代理，需要当前聊天转交，发送前会再次确认。" : hint;
  if (options) $("assign-hint").textContent=session.automatic?"只带入下方选中的背景。":"当前服务仅支持手选引用，重开 Codex 可载入自动背景。";
  else if (op==="spawn" && independentReady()) $("assign-hint").textContent="旧服务仅独立启动。引用和上级跟进需重开 Codex。";
  if(graph.controls?.version===4 && !graph.controls.localTasks &&
     (op==="spawn" || (op==="direct" && awaitingTask(n))))
    $("assign-hint").textContent="当前对话仍连着旧版服务。下次重开 Codex 后，旧卡片也可带背景并由上级跟进。";
  $("route-start").textContent=op==="direct" ? "你" : n.label;
  $("route-end").textContent=op==="report" ? parent.label : op==="direct" ? n.label : $("assign-title").value.trim() || "新子代理";
  $("route-detail").textContent=(op==="spawn"?"直属上级":op==="report"?"汇报人":"接收任务")+" · "+(n.route || n.label)+" · "+n.id.slice(-6);
  for (const btn of document.querySelectorAll("[data-op]")) {
    if(btn.dataset.op==="direct")btn.textContent=directLabel(n);
    btn.hidden=btn.dataset.op==="report" && !parent;
    btn.setAttribute("aria-pressed",String(btn.dataset.op===op));
  }
  $("assign-edit").hidden=false;
  $("assign-review").hidden=true;
  $("assign-submit").hidden=false;
  session.actionText=run ? (isStart(session) ? "直接启动" : "直接发送") :
    report ? "核对汇报" : op==="direct" && !n.parent ? "核对主聊消息" : "核对任务";
  $("assign-submit").textContent=session.actionText;
  $("assign-back").textContent="取消";
  $("assign-copy").hidden=$("assign-queue").hidden=true;
  commandError(run && !independentReady() ? oldServiceNote : "");
  setWorking(false);
}
function setWorking(busy) {
  if (!assignment) return;
  assignment.busy=busy;
  for(const btn of $("assign-form").querySelectorAll("button,input,textarea,select")) btn.disabled=busy;
  if (!$("source-chooser").hidden) checkSelection();
  $("assign-count").textContent=$("assign-text").value.length+" / 4000";
  const run=independentAction(assignment);
  $("assign-submit").disabled=busy || !$("assign-text").value.trim() || (run && !independentReady()) ||
    (isStart(assignment) && (assignment.notStarted || assignment.loading || !$("source-chooser").hidden ||
      (assignment.automatic && assignment.fetchFailed && $("auto-background").checked)));
  if (run) $("assign-submit").textContent=busy ? (isStart(assignment)?"正在启动…":"正在发送…") : assignment.actionText;
  $("assign-form").setAttribute("aria-busy",String(busy));
}
function openAssignment(id,op) {
  const target=byId.get(id);
  if (!target || !window.agentTreeHost?.active || assignment || (graph.controls && !target.route)) return;
  assignment={target,focus:focusOf(graph),op,plan:null,busy:false,dispatching:false,
    automatic:canBackground(),matches:[],excluded:new Set(),expanded:false};
  changeOperation(op);
  assignDialog.showModal();
  $("assign-text").focus({preventScroll:true});
}
for (const button of document.querySelectorAll("[data-op]")) button.onclick=()=>changeOperation(button.dataset.op);
$("assign-close").onclick=closeAssignment;
assignDialog.oncancel=event=>{event.preventDefault();if (!assignment?.busy) closeAssignment();};
$("assign-back").onclick=()=>{
  if (assignment?.plan) {changeOperation(assignment.op);$("assign-text").focus();}
  else closeAssignment();
};
$("assign-text").oninput=()=>{if (assignment && !assignment.busy) {updateBackground(assignment);setWorking(false);}};
$("assign-title").oninput=()=>{
  $("route-end").textContent=$("assign-title").value.trim() || "新子代理";
  if (assignment && !assignment.busy) updateBackground(assignment);
};
for (const [id,op] of [["chat-direct","direct"],["chat-child","spawn"],["chat-report","report"]]) {
  $(id).onclick=()=>{if (conversation) openAssignment(conversation.id,op);};
}
function randomRequest() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  const values=crypto.getRandomValues(new Uint8Array(16));
  values[6]=(values[6]&15)|64;values[8]=(values[8]&63)|128;
  const s=Array.from(values,b=>b.toString(16).padStart(2,"0")).join("");
  return [s.slice(0,8),s.slice(8,12),s.slice(12,16),s.slice(16,20),s.slice(20)].join("-");
}
async function compatPlan(session,args) {
  if (args.operation==="spawn" || session.target.independent) throw Error(oldServiceNote);
  // Old processes may still be serving this document after a plugin update.
  // Only use the thread-bound host route, without a captured ID as destination.
  const now=await window.agentTreeHost.read();
  const n=now.nodes.find(n=>n.id===args.agent_id);
  if (focusOf(now)!==args.focus || !n || n.parent!==session.target.parent ||
      !/^[0-9a-f-]{36}$/.test(n.id)) throw Error("目标已发生变化，请重新打开任务树。");
  const path=n.id===args.focus ? "当前代理" : "这棵树中线程标识为 "+n.id+" 的原代理";
  const prefix= n.id===args.focus ? "" : "请先核对原代理仍在线，并用 followup_task 转交给它本人。若无法定位，不要改派。";
  const verb=args.operation==="report" ? "用 send_message 向直属上级汇报或提问，请上级直接答复。" : "继续完成下述任务，不新建代理，结果向直属上级汇报。";
  return {focus:args.focus,agentId:n.id,requestId:args.request_id,prompt:"【代理任务树】"+prefix+"请由"+path+verb+"\n"+(args.title ? args.title+" · " : "")+args.message,
          childPath:null,queueAvailable:false};
}
async function startIndependent(session,plan,args) {
  if (!independentReady() || plan.delivery!=="independent" || plan.path!==session.target.route ||
      (plan.parentId || null)!==(session.target.parent || null)) throw Error(oldServiceNote);
  session.dispatching=true;
  let r;
  try {
    r=await window.agentTreeHost.run(plan,args,selectedParts(session));
  } catch(e) {
    if (!e.uncertain) { session.dispatching=false; throw e; }
    r={status:"unknown"};
  }
  if (assignment!==session || focusOf(graph)!==plan.focus || !shouldPoll()) return;
  if (r.status==="notStarted") {
    session.dispatching=false;
    session.notStarted=true;
    commandError("子线程已建立，但 Codex 没有开始执行。请保留任务内容，在这张卡片上点「启动任务」继续。");
    return;
  }
  const spawn=args.operation==="spawn", ack=r.status!=="unknown";
  const missingReview=!!(isStart(session) && args.supervise && ack && !r.supervised);
  if (spawn) issued.set(plan.requestId,{id:r.threadId,path:plan.childPath,parent:session.target.id,created:Date.now(),ack,missingReview});
  closeAssignment();
  if (conversation) returnToTree();
  if (!ack) setReceipt("暂未收到执行回执","先查看子任务记录，避免重复提交。没有转发到主聊天。",spawn?null:session.target.id);
  else if (spawn) setReceipt("独立子代理已启动",missingReview ? "跟进未启用，请查看子任务详情。" : "正在同步新卡片，上级聊天保持不变。");
  else setReceipt(r.status==="steered" ? "已追加到当前任务" : awaitingTask(session.target) ? "原卡片已启动" : "已继续原任务",
    missingReview ? session.target.label+" · 跟进未启用，请查看任务详情。" : session.target.label,session.target.id);
  receipt.request=plan.requestId;
  refresh(true);
}
async function previewAssignment(session) {
  if (session.busy || !shouldPoll() || (session.notStarted && isStart(session))) return;
  const args={request_id:randomRequest(),focus:session.focus,agent_id:session.target.id,
              operation:session.op,message:$("assign-text").value.trim()};
  if (session.op==="spawn") args.title=$("assign-title").value.trim();
  if (session.initial) args.initial_request=session.target.startRequest;
  if (isStart(session) && session.options) {
    if (session.loading || !$("source-chooser").hidden) return commandError("请先选好引用，或收起选段面板。");
    if (canSupervise()) args.supervise=$("watch-child").checked;
    if (session.reference) args.reference={...session.reference};
    if (session.automatic && canBackground()) {
      if (!canBackground()) return commandError("当前窗口的背景服务已变化，请重新打开任务树。");
      if ($("auto-background").checked && (session.fetchFailed || !session.pool))
        return commandError("请刷新背景或关闭自动带入后再启动。");
      const parts=selectedParts(session);
      if (parts.length) args.background={snapshot:session.pool.snapshot,keys:parts.map(p=>p.key)};
    }
  }
  if (!args.message) return commandError("先填写一条指令。");
  if (graph.limitReached && session.op==="spawn") return commandError("任务树已达到显示上限，请先在原代理上追加要求。");
  if (/(?:\b(?:password|token|secret|authorization|api[_ -]?key)|密钥|密码|验证码)\s*[:=：]|\b(?:bearer\s+\S+|sk-[\w-]{8,})/i.test(args.message+" "+(args.title||"")))
    return commandError("请先移除凭据或密钥。");
  commandError();
  setWorking(true);
  try {
    const host=window.agentTreeHost;
    if (independentAction(session) && !independentReady()) throw Error(oldServiceNote);
    if ((conversation || session.initial) && graph.controls?.version>=1) {
      const latest=await host.read();
      if (assignment!==session || !shouldPoll()) return;
      reconcileAssignments(latest);
      if (assignment!==session) return;
      if(session.initial && !latest.nodes.some(n=>n.id===args.agent_id && awaitingTask(n) &&
          n.startRequest===session.target.startRequest && n.parent===session.target.parent && n.route===session.target.route))
        throw Error("这张卡片的执行状态已变化。请先检查原子任务，未重复发送。");
    }
    const plan=graph.controls?.version>=1 ? await host.prepare(args) : await compatPlan(session,args);
    if (assignment!==session || !shouldPoll() || focusOf(graph)!==session.focus) return;
    if (independentAction(session)) return await startIndependent(session,plan,args);
    const parentQueue=plan.delivery==="parentQueue";
    if (session.target.independent && (!parentQueue || plan.parentId!==session.target.parent ||
        !plan.queueAvailable || args.operation!=="report")) throw Error("无法确认直属上级，汇报未提交。");
    session.plan=plan;
    session.args=args;
    session.via=parentQueue ? "queue" : host.delivery || (plan.queueAvailable?"queue":"copy");
    session.preparedAt=Date.now();
    $("assign-edit").hidden=true;
    $("assign-review").hidden=false;
    $("assign-summary").textContent=args.message;
    $("assign-prompt").value=plan.prompt;
    $("assign-review").querySelector("details").open=false;
    $("assign-back").textContent="修改";
    $("assign-copy").hidden=parentQueue || session.via==="copy";
    $("assign-queue").hidden=!plan.queueAvailable || session.via==="queue";
    $("assign-submit").textContent=parentQueue ? "提交给上级" : session.via==="queue" ? "加入队列" : session.via==="copy" ? "复制指令" :
      !session.target.parent ? "确认发给主聊" : "确认发送";
    $("delivery-note").textContent=parentQueue ? "仅把这份汇报加入直属上级的队列。上级空闲后可处理。" :
      session.via==="queue" ? "指令会加入当前聊天队列。待主代理处理后再核对执行结果。" :
      session.via==="copy" ? "此窗口暂不支持直发。复制后粘贴到当前聊天发送，别的聊天无法代办。" :
      "发送后会在当前聊天产生一条用户指令，由上级代理处理。";
    if (session.via==="copy") $("assign-review").querySelector("details").open=true;
  } catch (e) {
    if (assignment===session) commandError(e.message || "暂时无法核对这条指令。");
  } finally {
    if (assignment===session) setWorking(false);
  }
}
async function copyInstruction() {
  const session=assignment;
  if (!session?.plan || session.busy || !shouldPoll()) return;
  const text=session.plan.prompt;
  try {
    if (!navigator.clipboard?.writeText) throw Error();
    await navigator.clipboard.writeText(text);
    if (assignment===session) $("delivery-note").textContent="已复制，尚未发送。请在当前聊天粘贴并发送一次。";
  } catch {
    if (assignment!==session) return;
    $("assign-review").querySelector("details").open=true;
    $("assign-prompt").focus();$("assign-prompt").select();
    $("delivery-note").textContent="已选中完整指令。按 Ctrl+C 复制，再到当前聊天发送。";
  }
}
async function sendAssignment(session,via,event) {
  if (session.busy || !session.plan || !event?.isTrusted || !shouldPoll()) return;
  const {plan,args}=session;
  if (focusOf(graph)!==plan.focus || Date.now()-session.preparedAt>280000) {
    changeOperation(session.op);
    return commandError("请重新核对当前代理。");
  }
  if (via==="copy") return copyInstruction();
  session.dispatching=true;
  setWorking(true);
  commandError();
  let result;
  try {
    if (via!=="queue") {
      // ui/message follows the current host thread. Recheck that exact host
      // after the user has reviewed the text, before releasing any message.
      const fresh=await window.agentTreeHost.read();
      if (assignment!==session || !shouldPoll()) return;
      const current=fresh.nodes.find(n=>n.id===session.target.id);
      if (focusOf(fresh)!==session.focus || !current || current.parent!==session.target.parent ||
          current.route!==session.target.route || (plan.childPath && fresh.nodes.some(n=>n.route===plan.childPath))) {
        closeAssignment();
        if (conversation) returnToTree();
        setReceipt("目标已变更","指令未发送，请重新选择代理。");
        return;
      }
    }
    result=await window.agentTreeHost.dispatch(plan,args,via);
  } catch(e) {
    if (assignment!==session) return;
    if (e.uncertain) result="unknown";
    else {
      session.dispatching=false;
      setWorking(false);
      commandError(e.message || "没有发出，草稿已保留。");
      return;
    }
  }
  if (assignment!==session || focusOf(graph)!==session.focus) return;
  closeAssignment();
  if (conversation) returnToTree();
  if (plan.delivery==="parentQueue") {
    setReceipt(result==="queued"?"已加入直属上级队列":"汇报尚未确认","可在直属上级的队列查看，避免重复提交。",session.target.parent);
    if (shouldPoll()) refresh(true);
    return;
  }
  const state={queued:"已加入当前聊天队列",submitted:"已交给当前聊天",confirmation:"等待客户端确认",unknown:"暂未确认是否发出"};
  const detail=result==="unknown" ? "请先查看当前聊天或队列，避免重复发送。" :
    result==="queued" ? "等待主代理处理。若聊天空闲，请在队列中启动这条指令。" :
    session.op==="report" ? "可在代理对话里查看汇报和上级回复。" : "可在对话里查看代理收到的指令与回复。";
  setReceipt(state[result]||state.unknown,detail,session.target.id);
  if (shouldPoll()) refresh(true);
}
$("assign-copy").onclick=copyInstruction;
$("assign-queue").onclick=event=>{if (assignment) sendAssignment(assignment,"queue",event);};
$("assign-form").onsubmit=event=>{
  event.preventDefault();
  const session=assignment;
  if (!session || !event.isTrusted || session.busy) return;
  if (session.plan) sendAssignment(session,session.via,event);
  else previewAssignment(session);
};
function syncPolling() {
  clearTimeout(timer);
  if (shouldPoll()) { pollFailures=0; refresh(); }
  else {
    inFlight = 0;
    if (assignment) closeAssignment();
  }
}
document.addEventListener("visibilitychange",syncPolling);
window.addEventListener("agent-tree-viewchange",syncPolling);
refresh();

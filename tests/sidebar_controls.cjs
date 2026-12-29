// Offline MCP Apps fixture with synthetic thread IDs. Emits no real agent work.
"use strict";
const {chromium}=require("playwright");
const {execFileSync}=require("node:child_process");
const assert=require("node:assert/strict");
const path=require("node:path");
const scripts=path.resolve(__dirname,"../plugins/agent-tree/skills/agent-tree/scripts");
const html=execFileSync("python",["-B","-X","utf8","-c",`
import chat
entry=next(t for t in chat.dispatch('tools/list',{})['tools'] if t['name']=='open_agent_tree_panel')
uri=entry['_meta']['ui']['resourceUri']
print(chat.dispatch('resources/read',{'uri':uri})['contents'][0]['text'])
`],{cwd:scripts,encoding:"utf8"});
const root="60000000-0000-4777-8000-000000000001",a="60000000-0000-4777-8000-000000000002",b="60000000-0000-4777-8000-000000000003";
async function fixture(browser,width,via="message",mode="fullscreen"){
  const page=await browser.newPage({viewport:{width,height:800}});
  page.setDefaultTimeout(5700);
  const errors=[];
  page.on("pageerror",e=>errors.push(String(e)));
  await page.route("**/*",route=>route.abort());
  await page.setContent('<style>body{margin:0}iframe{width:100%;height:100vh;border:0;display:block}</style><iframe></iframe>');
  await page.evaluate(({root,a,b,html,via,mode})=>{
    const g=window.g={root,focus:root,controls:{version:via==="old"?1:via==="v19"?2:via==="v4"?4:3,background:via==="v4",supervision:via!=="old" && via!=="v19",fastNotice:via!=="old" && via!=="v19",queue:via!=="copy",independent:via!=="old"},nodes:[
      {id:root,parent:null,label:"课程报告复核",route:"/root",state:"running",task:"核对实验报告，汇总各部分的修改意见",activity:"读取报告"},
      {id:a,parent:root,label:"计算复核",route:"/root/alpha",state:"running",task:"核对第二部分的计算条件",activity:"读取实验数据"},
      {id:b,parent:a,label:"单位检查",route:"/root/alpha/beta",state:"done",task:"确认角度、长度单位一致",reportedAt:1797592890000}],
      events:[{agent:b,when:1797592890000,kind:"receipt",text:"直属上级已收到消息"}]};
    if(via==="legacy"){
      delete g.controls;
      for(const n of g.nodes){delete n.route;delete n.reportedAt;}
    }
    if(via==="v4" || via==="emptyCard")Object.assign(g.controls,{version:5,localTasks:true,background:true});
    window.sent=[];window.queue=[];window.plans=[];window.rpc=[];window.mockMode=via;window.runs=[];
    window.newChild="60000000-0000-4777-8000-000000000004";
    window.toolCalls=[];
    window.addEventListener("message",event=>{
      if(event.source!==document.querySelector("iframe").contentWindow)return;
      const m=event.data;if(!m?.id)return;
      window.rpc.push(m.method);
      const reply=result=>event.source.postMessage({jsonrpc:"2.0",id:m.id,result},"*");
      if(m.method==="ui/initialize")return reply({hostCapabilities:{serverTools:{},...((via==="message"||via==="reject")?{message:{text:{}}}:{})},hostContext:{displayMode:mode}});
      if(m.method==="ui/message"){
        window.sent.push(m.params);
        if (window.mockMode==="reject")return reply({isError:true});
        return reply({isError:false});
      }
      if(m.method!=="tools/call")return reply({isError:true});
      const {name,arguments:args}=m.params;
      window.toolCalls.push(name);
      if(window.unloaded)return event.source.postMessage({jsonrpc:"2.0",id:m.id,
        error:{code:-32603,message:"thread not found: synthetic"}},"*");
      if(name==="read_agent_tree_activity")return reply({_meta:{agentTree:g}});
      if(name==="read_agent_tree_excerpts"){
        window.lastSource=args.agent_id;
        const items=via==="empty"?[]:[
          {key:"a".repeat(32),sourceId:args.agent_id,when:1797592880000,text:"表 2 的角度统一按弧度处理。先复核原始读数，保留三位小数。"},
          {key:"b".repeat(32),sourceId:root,when:1797592860000,text:"第一部分已经完成。第二部分只核对角度单位。最后一部分暂时不用处理。"},
          {key:"c".repeat(32),sourceId:root,when:1797592850000,text:"长回答。".repeat(800)}];
        const background=g.controls.background?{snapshot:"c".repeat(32),parts:[
          {key:"d".repeat(32),sourceId:root,role:"user",group:"g",when:1797592880100,text:"表 2 只核对角度单位，保留原始读数。"},
          {key:"e".repeat(32),sourceId:root,role:"answer",group:"g",when:1797592880200,text:"论文中需要说明表 2 的单位和实验控制变量。"},
          {key:"f".repeat(32),sourceId:args.agent_id,role:"progress",group:"h",when:1797592880300,text:"已开始核对计算条件。"}]}:undefined;
        return reply({_meta:{agentExcerpts:{focus:args.focus,agentId:args.agent_id,items,...(background?{background}:{})}}});
      }
      if(name==="read_agent_tree_chat" && via==="legacy" && !g.nodes.some(n=>n.id===args.agent_id))
        return reply({isError:true,content:[{type:"text",text:"该代理不属于当前聊天的任务树。"}]});
      if(name==="read_agent_tree_chat" && via==="emptyCard")
        return reply({_meta:{agentTreeFocus:g.focus,agentChat:{id:args.agent_id,epoch:"empty",start:0,end:0,total:0,agentCount:g.nodes.length,messages:[]}}});
      if(name==="read_agent_tree_chat")return reply({_meta:{agentTreeFocus:via==="legacy"?undefined:g.focus,
        agentChat:{id:args.agent_id,epoch:"demo",start:0,end:3,total:3,agentCount:g.nodes.length,
        messages:[{role:"parent",text:"核对单位"},{role:"upstream",text:"已经核对完毕"},{role:"child",text:"下级回报"}]}}});
      if(name==="prepare_agent_tree_command"){
        const selected=g.nodes.find(n=>n.id===args.agent_id);
        const childPath=args.operation==="spawn"?selected.route+"/tree_"+args.request_id.replaceAll("-","").slice(0,12):null;
        const independent=args.operation==="spawn" || (selected.independent && args.operation==="direct");
        const prompt=independent ? args.message : "【代理任务树】"+selected.route+" · "+args.operation+"\n"+args.message;
        const plan={focus:g.focus,agentId:args.agent_id,requestId:args.request_id,operation:args.operation,childPath,
          reference:args.reference,supervise:args.supervise,initial:!!args.initial_request,startRequest:selected.startRequest,
          background:args.background?{snapshot:args.background.snapshot,parts:[
            {key:"d".repeat(32),sourceId:root,role:"user",group:"g",when:1797592880100,text:"表 2 只核对角度单位，保留原始读数。"},
            {key:"e".repeat(32),sourceId:root,role:"answer",group:"g",when:1797592880200,text:"论文中需要说明表 2 的单位和实验控制变量。"},
            {key:"f".repeat(32),sourceId:args.initial_request?selected.parent:args.agent_id,role:"progress",group:"h",when:1797592880300,text:"已开始核对计算条件。"}]}:undefined,
          delivery:independent?"independent":selected.independent?"parentQueue":"host",parentId:selected.parent,
          independent:!!selected.independent,path:selected.route,ticket:"0123456789abcdef0123456789abcdef",prompt,queueAvailable:!independent && g.controls.queue};
        window.plans.push({args,plan});return reply({_meta:{agentCommand:plan}});
      }
      if(name==="run_agent_tree_task"){
        window.runs.push(args);
        if(via==="reject")return reply({isError:true,content:[{type:"text",text:"启动被拒绝"}]});
        const spawn=args.operation==="spawn";
        const res={status:spawn||args.initial_request?"started":"steered",threadId:spawn?window.newChild:args.agent_id,requestId:args.request_id,supervised:!!args.supervise};
        if(via==="mismatch")res.threadId=root;
        return setTimeout(()=>reply({_meta:{agentCommand:res}}),100);
      }
      if(name==="queue_agent_tree_command"){
        window.queue.push(args);
        return reply({_meta:{agentCommand:{status:via==="unknown"?"unknown":"queued",requestId:args.request_id}}});
      }
      reply({isError:true});
    });
    document.querySelector("iframe").srcdoc=html;
  },{root,a,b,html,via,mode});
  const f=page.frameLocator("iframe");
  if(mode==="fullscreen")await f.locator(".node").first().waitFor();
  const card=id=>f.locator('.node[data-id="'+id+'"]');
  const preview=async text=>{
    await f.locator("#assign-text").fill(text);
    await f.locator("#assign-submit").click();
    await f.locator("#assign-review").waitFor();
  };
  const finish=async()=>{await page.close();assert.deepEqual(errors,[]);};
  return {page,f,card,preview,finish};
}
async function run(browser){
  {
    const {page,f,card,finish}=await fixture(browser,984);
    const vp=f.locator("#viewport"), stage=f.locator("#stage"), pct=f.locator("#reset");
    await page.evaluate(({root,a,b})=>{
      g.nodes[2].parent=root;
      g.nodes.push({id:newChild,parent:root,label:"第三支",state:"running",task:"模拟测试"});
      g.events=Array.from({length:15},(_,i)=>({kind:"activity",agent:b,text:"进度 "+i,when:Date.now()-i*1000}));
    },{root,a,b});
    await f.locator(".node").nth(3).waitFor();
    await f.locator("#tree").click();
    await pct.click();
    const expectScale=async value=>pct.filter({hasText:new RegExp("^"+value+"%$")}).waitFor();
    const canvas=await vp.boundingBox();
    const center={x:Math.round(canvas.x+canvas.width*.65),y:Math.round(canvas.y+canvas.height*.2)};
    const anchor=async point=>{
      const box=await stage.boundingBox();
      const ratio=parseInt(await pct.innerText())/100;
      return [(point.x-box.x)/ratio,(point.y-box.y)/ratio];
    };
    const matches=(l,r)=>assert.ok(l.every((x,i)=>Math.abs(x-r[i])<1.7),JSON.stringify([l,r]));
    await page.mouse.move(center.x,center.y);
    const before=await anchor(center);
    await page.mouse.wheel(0,-100);
    await expectScale(110);
    matches(before,await anchor(center));
    await page.mouse.wheel(0,100);
    await expectScale(100);
    matches(before,await anchor(center));
    const blank={x:Math.round(canvas.x+20),y:Math.round(canvas.y+25)};
    await page.mouse.move(blank.x,blank.y);
    await page.mouse.wheel(0,-120);
    await expectScale(110);
    const x=await vp.evaluate(el=>el.scrollLeft);
    await page.mouse.down();
    await page.mouse.move(blank.x+35,blank.y+5,{steps:4});
    await page.mouse.up();
    assert.ok((await vp.evaluate(el=>el.scrollLeft))<x-25);
    await page.mouse.move(center.x,center.y);
    const repeat=async dy=>vp.evaluate((el,dy)=>{
      const r=el.getBoundingClientRect();
      for(let i=0;i<28;i++)el.dispatchEvent(new WheelEvent("wheel",{deltaY:dy,deltaMode:1,clientX:r.left+r.width/2,clientY:r.top+40,bubbles:true,cancelable:true}));
    },dy);
    await repeat(-3);await expectScale(200);
    assert.ok(await f.locator("#larger").isDisabled());
    await repeat(3);await expectScale(30);
    assert.ok(await f.locator("#smaller").isDisabled());
    const edge=await stage.boundingBox();
    const tiny={x:Math.round(edge.x+edge.width*.4),y:Math.round(edge.y+20)};
    const atSmall=await anchor(tiny);
    await page.mouse.move(tiny.x,tiny.y);
    await page.mouse.wheel(0,-100);
    await expectScale(40);
    matches(atSmall,await anchor(tiny));
    await page.evaluate(()=>g.nodes[0].activity="第二次活动");
    await card(root).locator(".activity").filter({hasText:"第二次活动"}).waitFor();
    await expectScale(40);
    matches(atSmall,await anchor(tiny));
    const smallBox=await stage.boundingBox();
    await page.mouse.move(blank.x,blank.y);await page.mouse.down();
    await page.mouse.move(blank.x+56,blank.y+36,{steps:3});await page.mouse.up();
    const moved=await stage.boundingBox();
    matches([smallBox.x+56,smallBox.y+36],[moved.x,moved.y]);
    await pct.click();await expectScale(100);
    await f.locator("#smaller").click();await expectScale(90);
    await f.locator("#larger").click();await expectScale(100);
    const wheelPass=await vp.evaluate(el=>["altKey","ctrlKey","shiftKey","metaKey"].every(key=>
      el.dispatchEvent(new WheelEvent("wheel",{bubbles:true,cancelable:true,deltaY:-120,[key]:true}))));
    assert.ok(wheelPass);
    await f.locator("#events").hover();
    await page.mouse.wheel(0,160);
    await page.waitForFunction(()=>document.querySelector("iframe").contentDocument.getElementById("events").scrollTop>0);
    await expectScale(100);
    await f.locator("#list").click();
    await vp.hover();await page.mouse.wheel(0,120);
    await page.waitForFunction(()=>document.querySelector("iframe").contentDocument.getElementById("viewport").scrollTop>30);
    assert.equal(await stage.evaluate(el=>el.style.transform),"scale(1)");
    assert.deepEqual(await page.evaluate(()=>[sent.length,runs.length,queue.length]),[0,0,0]);
    await finish();
    console.log("PASS wheel zoom, pointer anchor, blank dragging, bounds, refresh, modifiers, feed and list");
  }
  if(process.env.ONLY_ZOOM_CHECK)return;
  for (const width of [302,420,1100]){
    const {page,f,card,finish}=await fixture(browser,width);
    await page.evaluate(({a,b})=>{
      g.nodes[1].started=Date.now()-25000;
      g.nodes[1].updated=Date.now()-1500;
      g.nodes[2].result="单位已统一为弧度，三处换算通过。";
      g.nodes[2].files=["report.tex"];
      g.nodes[2].review={offered:Date.now()-5000,guided:Date.now()-4000};
      g.nodes.push({id:newChild,parent:g.root,label:"补充验证",state:"unknown",independent:true,updated:0});
      g.overlaps=[{file:"report.tex",agents:[g.root,a]}];
    },{a,b});
    const empty=await page.evaluate(()=>newChild);
    await card(empty).waitFor();
    assert.equal(await card(empty).locator(".state").innerText(),"待启动");
    await f.locator('#counts [data-state=pending]').click();
    assert.equal(await f.locator('.node').count(),1);
    await card(empty).locator(".node-detail").click();
    assert.match(await f.locator("#fields").innerText(),/待启动/);
    await f.locator("#close").click();
    await f.locator("#clear-filters").click();
    await f.locator('#counts [data-state=running]').click();
    assert.equal(await f.locator('.node').count(),2);
    await f.locator("#clear-filters").click();
    await f.locator("#attention").click();
    assert.equal(await f.locator('.node').count(),1);
    await f.locator("#attention").click();
    await f.locator("#fold-done").click();
    assert.equal(await card(b).count(),0);
    await f.locator("#fold-done").click();
    await card(a).locator(".node-fold").click();
    assert.equal(await card(b).count(),0);
    await f.locator("#find-task").fill("长度");
    assert.equal(await f.locator('.node').count(),1);
    assert.match(await card(b).innerText(),/report.tex/);
    await f.locator("#clear-filters").click();
    assert.equal(await card(b).count(),0);
    await f.locator("#unfold").click();
    await f.locator("#overlap").click();
    await f.locator("#overlap").click();
    assert.equal(await card(a).locator(".node-detail:focus").count(),1);
    assert.match(await card(a).locator(".card-time").innerText(),/已过/);
    if(width===420 && process.env.TREE_SHOTS)await page.screenshot({path:path.join(process.env.TREE_SHOTS,"filters-codex.png")});
    await card(b).locator(".node-detail").click();
    assert.match(await f.locator("#fields").innerText(),/换算通过/);
    const scroll=await f.locator("#viewport").evaluate(x=>x.scrollTop);
    await f.locator("#view-answer").click();
    await f.locator("#exchange").click();
    await f.locator("#timeline .exchange-text").first().waitFor();
    assert.equal(await f.locator("#timeline .exchange-text").count(),3);
    assert.match(await f.locator("#timeline").innerText(),/向上级提供进度/);
    assert.equal(await f.locator("#messages").isHidden(),true);
    if(width===420 && process.env.TREE_SHOTS)await page.screenshot({path:path.join(process.env.TREE_SHOTS,"exchange-codex.png")});
    await f.locator("#back-to-tree").click();
    assert.ok(Math.abs((await f.locator("#viewport").evaluate(x=>x.scrollTop))-scroll)<2);
    assert.equal(await f.locator('body').evaluate(x=>x.scrollWidth<=x.clientWidth+1),true);
    assert.deepEqual(await page.evaluate(()=>[sent.length,runs.length,queue.length]),[0,0,0]);
    await finish();
    console.log("PASS filters, folds, attention, result, conflict, public exchange, scroll",width);
  }
  if(process.env.ONLY_TASK_CHECK)return;
  {
    const {page,f,card,finish}=await fixture(browser,315,"emptyCard");
    const id=await page.evaluate(()=>{
      g.nodes.push({id:newChild,parent:g.focus,independent:true,state:"unknown",task:"",updated:0,
        route:"/root/tree_123456789012",startRequest:"70000000-0000-4777-8000-000000000008",label:"待启动的子任务"});
      return newChild;
    });
    await card(id).locator(".node-chat").dblclick();
    await f.locator("#conversation-status").filter({hasText:"启动任务"}).waitFor();
    assert.equal(await f.locator("#chat-direct").innerText(),"启动任务");
    await f.locator("#chat-direct").click();
    assert.equal(await f.locator("#assign-submit").innerText(),"直接启动");
    await f.locator("#assign-text").fill("核对表 2 的角度单位");
    await f.locator("#assign-submit").click();
    await f.locator("#task-receipt").waitFor();
    assert.deepEqual(await page.evaluate(()=>[runs[0].operation,runs[0].agent_id,runs.length,sent.length,queue.length]),["direct",id,1,0,0]);
    assert.ok(await page.evaluate(()=>runs[0].initial_request===g.nodes.at(-1).startRequest && runs[0].supervise && runs[0].background && lastSource===g.focus));
    await finish();
    console.log("PASS double-click open empty child and send from inside the conversation with no main message");
  }
  for(const version of ["first","empty","running","changed","modes"]){
    const {page,f,card,finish}=await fixture(browser,350,"v4");
    const id=await page.evaluate(()=>{
      g.nodes.push({id:newChild,parent:g.nodes[1].id,route:"/root/alpha/tree_700000000000",independent:true,
        startRequest:"70000000-0000-4777-8000-000000000008",label:"未启动的卡片",state:"unknown",task:"",updated:0});
      return newChild;
    });
    assert.equal(await card(root).locator(".node-direct").innerText(),"发给主聊");
    assert.equal(await card(a).locator(".node-direct").innerText(),"主聊转交");
    if(version==="first")await card(root).locator(".node-child").click();
    else await card(id).locator(".node-direct").click();
    const draft="只检查表 2 的角度单位";
    await f.locator("#assign-text").fill(draft);
    if(version==="modes"){
      await f.locator('[data-op="spawn"]').click();
      await page.waitForFunction(()=>lastSource===newChild);
      await f.locator('[data-op="direct"]').click();
      await page.waitForFunction(()=>lastSource===g.nodes[1].id);
      await f.locator("#source-edit").click();
      await f.locator("#source-all").click();
    }
    if(version==="running")await page.evaluate(()=>g.nodes.at(-1).state="running");
    if(version==="changed")await page.evaluate(()=>g.nodes.at(-1).startRequest="70000000-0000-4777-8000-000000000009");
    assert.equal(await f.locator("#assign-submit").innerText(),"直接启动");
    await f.locator("#assign-submit").click();
    if(["running","changed"].includes(version)){
      await f.locator("#assign-error").waitFor();
      assert.equal(await page.evaluate(()=>runs.length),0);
    }else{
      await f.locator("#task-receipt").waitFor();
      const all=await page.evaluate(()=>runs);
      assert.equal(all.length,1);
      assert.ok(all[0].supervise && all[0].background);
      assert.equal(all[0].agent_id,version==="first"?root:id);
      assert.equal(all[0].operation,version==="first"?"spawn":"direct");
      assert.equal(all[0].message,draft);
      if(version==="modes")assert.equal(all[0].reference.sourceId,a);
    }
    assert.equal(await page.evaluate(()=>sent.length+queue.length),0);
    assert.doesNotMatch(html,/创建账号不同|仅发本次指令/);
    await finish();
    console.log("PASS single-step local child with verified source and no parent dispatch:",version);
  }
  const switchChat=page=>page.evaluate(()=>{
    const id="70000000-0000-4777-8000-000000000009";
    g.root=g.focus=id;
    g.nodes=[{id,parent:null,label:"新对话",route:"/root",state:"running",activity:"当前任务"}];
    g.events=[{agent:id,when:1797592990000,kind:"activity",text:"新聊天的公开活动"}];
  });
  for(const mode of ["message","legacy"]){
    const {page,f,card,finish}=await fixture(browser,385,mode);
    await card(b).locator(".node-chat").dblclick();
    await f.locator(".chat-text").first().waitFor();
    await f.locator("#chat-direct").click();
    await f.locator("#assign-text").fill("只能留在原来的对话");
    await switchChat(page);
    await f.locator("#chat").filter({hasText:"新对话"}).waitFor();
    assert.equal(await f.locator("#assign-text").inputValue(),"");
    assert.ok(await f.locator("#assignment").isHidden());
    assert.ok(await f.locator("#conversation").isHidden());
    assert.equal(await f.locator("#messages .chat-entry").count(),0);
    assert.equal(await f.locator(".node").count(),1);
    assert.equal(await page.evaluate(()=>sent.length+queue.length),0);
    await finish();
    console.log("PASS switching from a child conversation removes old messages and draft",mode);
  }
  {
    const {page,f,finish}=await fixture(browser,390);
    await f.locator("#tail").click();
    assert.equal(await f.locator("#tail").innerText(),"回到最新");
    await switchChat(page);
    await f.locator("#events").filter({hasText:"新聊天的公开活动"}).waitFor();
    assert.doesNotMatch(await f.locator("#events").innerText(),/直属上级已收到消息/);
    assert.equal(await f.locator("#tail").innerText(),"暂停滚动");
    await page.evaluate(()=>{g.nodes[0].historyUnavailable=true;g.events=[];});
    await f.locator("#empty-events").filter({hasText:"本机暂时没有可读取的活动记录"}).waitFor();
    assert.equal(await f.locator(".node").count(),1);
    await finish();
    console.log("PASS no stale paused feed, explicit no-history state with current node intact");
  }
  {
    const {page,f,finish}=await fixture(browser,380);
    await f.locator("body").evaluate(()=>{
      const realTimer=window.setTimeout.bind(window);
      window.retryTimes=[];
      window.setTimeout=(fn,ms,...args)=>{
        if(fn.name==="refresh"){
          window.retryTimes.push(ms);
          return realTimer(fn,60,...args);
        }
        return realTimer(fn,ms,...args);
      };
    });
    await page.evaluate(()=>window.unloaded=true);
    await f.locator("#notice").filter({hasText:"自动重连"}).waitFor();
    assert.equal(await f.locator(".node").count(),0);
    await page.waitForFunction(()=>document.querySelector("iframe").contentWindow.retryTimes.length>=6);
    const intervals=await f.locator("body").evaluate(()=>window.retryTimes.slice(0,6));
    assert.deepEqual(intervals,[1500,3000,6000,12000,24000,24000]);
    await page.evaluate(()=>window.unloaded=false);
    await f.locator("#connection[data-live=true]").waitFor();
    assert.equal(await f.locator("body").evaluate(()=>window.retryTimes.at(-1)),1500);
    assert.equal(await f.locator(".node").count(),3);
    await finish();
    console.log("PASS disconnected thread backs off, drops stale data and returns to live speed");
  }
  {
    const {page,f,card,preview,finish}=await fixture(browser,355,"legacy");
    assert.equal(await f.locator(".node").count(),3);
    await page.evaluate(()=>{g.nodes[1].activity="正在读新活动";});
    await card(a).locator(".activity").getByText("正在读新活动").waitFor();
    await card(a).locator(".node-child").click();
    await f.locator("#assign-text").fill("检查旧会话是否会回退到主聊天");
    assert.ok(await f.locator("#assign-submit").isDisabled());
    assert.match(await f.locator("#assign-error").innerText(),/直启服务/);
    assert.ok(await f.locator("#assign-queue").isHidden());
    assert.deepEqual(await page.evaluate(()=>[...new Set(toolCalls)]),["read_agent_tree_activity"]);
    assert.equal(await page.evaluate(()=>sent.length+queue.length),0);
    await finish();
    console.log("PASS 1.7 thread with updated HTML: live tree without parent fallback");
  }
  for(const width of [302,326,420,520]){
    const {page,f,card,preview,finish}=await fixture(browser,width);
    const buttons=await card(a).locator(".node-actions button").evaluateAll(xs=>xs.map(x=>{const r=x.getBoundingClientRect();return [r.left,r.top,r.right,r.bottom,x.clientWidth,x.scrollWidth];}));
    assert.equal(buttons.length,4);
    for(const [l,t,r,bot,w,sw] of buttons){assert.ok(sw<=w+1 && r>l && bot>t && l>=0 && r<=width+1,JSON.stringify(buttons));}
    for(const [i,b] of buttons.entries())for(const c of buttons.slice(i+1))assert.ok(b[2]<=c[0]||b[3]<=c[1]||c[2]<=b[0]||c[3]<=b[1]);
    if(width===420 && process.env.TREE_SHOTS) await page.screenshot({path:path.join(process.env.TREE_SHOTS,"tree-codex.png")});
    await card(a).locator(".node-child").click();
    assert.equal(await f.locator("#route-start").innerText(),"计算复核");
    await f.locator("#assign-title").fill("数据核查");
    assert.ok(await f.locator("#assign-submit").isDisabled());
    await f.locator("#assign-text").fill("只读检查表 2 的单位和数值，列出需要修正的三处。");
    assert.equal(await f.locator("#assign-submit").innerText(),"直接启动");
    assert.match(await f.locator("#run-note").innerText(),/不占用上级/);
    await f.locator("#source-preview").filter({hasText:"表 2"}).waitFor();
    assert.ok(await f.locator("#watch-child").isChecked());
    if(width===420 && process.env.TREE_SHOTS)await page.screenshot({path:path.join(process.env.TREE_SHOTS,"assign-codex.png")});
    if(width===302 && process.env.TREE_SHOTS)await page.screenshot({path:path.join(process.env.TREE_SHOTS,"narrow-codex.png")});
    assert.ok(await f.locator("#assignment").evaluate(x=>x.scrollWidth<=x.clientWidth+1));
    await f.locator("#assign-submit").click();
    await f.locator("#task-receipt").waitFor();
    assert.equal(await f.locator(".node").count(),3);
    const params=await page.evaluate(()=>[runs,plans,queue.length+sent.length]);
    assert.equal(params[0].length,1);assert.equal(params[2],0);assert.equal(params[1].length,1);
    assert.equal(params[0][0].operation,"spawn");
    assert.equal(params[0][0].reference.sourceId,a);
    assert.equal(params[0][0].supervise,true);
    assert.match(params[0][0].reference.text,/弧度/);
    assert.equal(params[0][0].message,params[1][0].plan.prompt);
    assert.equal(params[1][0].args.agent_id,a);
    await page.evaluate(({root,a})=>{
      g.nodes.push({id:"unexpected",parent:root,route:"/root/different",label:"数据核查",state:"running"});
    },{root,a});
    await card("unexpected").waitFor();
    assert.equal(await f.locator("#receipt-title").innerText(),"独立子代理已启动");
    assert.ok(await f.locator("#receipt-link").isHidden());
    await page.evaluate(a=>{
      g.nodes.push({id:newChild,parent:a,route:plans[0].plan.childPath,startRequest:plans[0].args.request_id,
        independent:true,label:"数据核查",task:"检查表 2 的单位",state:"running",
        review:{access:"ready",offered:1797592880000,guided:1797592890000,outcome:"accepted"}});
    },a);
    const matched=await page.evaluate(()=>newChild);
    await card(matched).waitFor();
    assert.equal(await card(matched).locator(".kind").innerText(),"独立子代理");
    assert.match(await card(matched).locator(".card-receipt").innerText(),/已收到上级纠偏/);
    assert.ok(await card(matched).locator(".meta").evaluate(e=>e.scrollWidth<=e.clientWidth+1));
    if(width===420 && process.env.TREE_SHOTS){
      await page.evaluate(()=>{g.nodes=g.nodes.filter(n=>n.id!=="unexpected"&&n.label!=="单位检查");});
      await card("unexpected").waitFor({state:"detached"});
      await f.locator("#stream-toggle").click();
      await card(matched).scrollIntoViewIfNeeded();
      await page.screenshot({path:path.join(process.env.TREE_SHOTS,"direct-tree-codex.png")});
    }
    await f.locator("#receipt-link").click();
    assert.equal(await f.locator("#conversation-title").innerText(),"数据核查");
    await f.locator("#chat-direct").click();
    await f.locator("#assign-text").fill("只核对，不改原文件。");
    assert.equal(await f.locator("#assign-submit").innerText(),"直接发送");
    await f.locator("#assign-submit").click();
    await f.locator("#receipt-title").filter({hasText:"已追加"}).waitFor();
    assert.equal(await page.evaluate(()=>plans.at(-1).args.agent_id),matched);
    assert.equal(await page.evaluate(()=>plans.at(-1).args.operation),"direct");
    assert.deepEqual(await page.evaluate(()=>[runs.length,sent.length,queue.length]),[2,0,0]);
    if(width===420){
      await card(matched).locator(".node-chat").dblclick();
      await f.locator("#chat-report").click();
      await preview("表格已核对");
      assert.equal(await f.locator("#route-end").innerText(),"计算复核");
      assert.equal(await f.locator("#assign-submit").innerText(),"提交给上级");
      assert.equal(await page.evaluate(()=>queue.length),0);
      await f.locator("#assign-submit").click();
      await f.locator("#receipt-title").filter({hasText:"直属上级队列"}).waitFor();
      assert.deepEqual(await page.evaluate(()=>[runs.length,sent.length,queue.length]),[2,0,1]);
    }
    await finish();
    console.log("PASS sidebar layout and verified child, no premature count, same-target follow-up",width);
  }
  for(const width of [302,420]){
    const {page,f,card,finish}=await fixture(browser,width);
    await card(a).locator(".node-child").click();
    await f.locator("#assign-text").fill("按选中的部分核对。");
    await f.locator("#source-edit").click();
    await f.locator("#source-list").selectOption("2");
    assert.ok(await f.locator("#source-all").isDisabled());
    assert.ok(await f.locator("#assign-submit").isDisabled());
    await f.locator("#source-list").selectOption("1");
    await f.locator("#source-content").evaluate(el=>{el.focus();el.setSelectionRange(el.value.indexOf("第二"),el.value.indexOf("最后"));el.dispatchEvent(new Event("select"));});
    if(width===420 && process.env.TREE_SHOTS) await page.screenshot({path:path.join(process.env.TREE_SHOTS,"selection-codex.png")});
    assert.ok(await f.locator("#assignment").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await f.locator("#source-part").click();
    assert.equal(await f.locator("#source-preview").innerText(),"第二部分只核对角度单位。");
    await f.locator("#watch-child").uncheck();
    await f.locator("#assign-submit").click();
    await f.locator("#task-receipt").waitFor();
    const args=await page.evaluate(()=>runs[0]);
    assert.equal(args.reference.text,"第二部分只核对角度单位。");
    assert.equal(args.reference.sourceId,root);
    assert.equal(args.supervise,false);
    assert.equal(await page.evaluate(()=>queue.length+sent.length),0);
    await card(a).locator(".node-child").click();
    await f.locator("#source-remove").click();
    assert.ok(await f.locator("#watch-child").isChecked());
    await f.locator("#assign-text").fill("本次不带引用。");
    await f.locator("#assign-submit").click();
    await page.waitForFunction(()=>runs.length===2);
    assert.ok(await page.evaluate(()=>!runs[1].reference && runs[1].supervise));
    await finish();
    console.log("PASS selected excerpt, different source, opt-out and clean reopen",width);
  }
  {
    const {page,f,card,finish}=await fixture(browser,420,"v4");
    await card(a).locator(".node-child").click();
    await f.locator("#assign-text").fill("核对表 2 的角度单位，保留原始读数。");
    await f.locator("#auto-choice").waitFor();
    assert.ok(await f.locator("#auto-background").isChecked());
    await f.locator("#background-expand").click();
    const count=await f.locator(".background-part").count();
    assert.ok(count>=1 && count<=3);
    const before=await f.locator("#background-count").innerText();
    await f.locator(".background-part input").first().uncheck();
    assert.notEqual(await f.locator("#background-count").innerText(),before);
    await f.locator("#assign-submit").click();
    await f.locator("#task-receipt").waitFor();
    const args=await page.evaluate(()=>runs[0]);
    assert.equal(args.background.snapshot,"c".repeat(32));
    assert.ok(args.background.keys.length>=1 && args.background.keys.length<3);
    assert.equal(await page.evaluate(()=>sent.length+queue.length),0);
    await finish();
    console.log("PASS automatic related background, review, opt-out and fixed snapshot");
  }
  for(const mode of ["v19","empty"]){
    const {page,f,card,finish}=await fixture(browser,350,mode);
    await card(a).locator(".node-child").click();
    await f.locator("#assign-text").fill("无引用独立启动");
    if (mode==="v19") {
      assert.ok(await f.locator("#watch-choice").isHidden());
      assert.match(await f.locator("#assign-hint").innerText(),/旧服务/);
    } else await f.locator("#source-title").filter({hasText:"暂无"}).waitFor();
    await f.locator("#assign-submit").click();
    await f.locator("#task-receipt").waitFor();
    assert.ok(await page.evaluate(()=>!runs[0].reference && sent.length+queue.length===0));
    await finish();
    console.log("PASS no stale excerpt or main dispatch on",mode);
  }
  {
    const {page,f,card,finish}=await fixture(browser,326);
    await page.evaluate(a=>{
      const child=g.nodes.find(n=>n.id===a);
      child.independent=true;
      child.review={access:"review",offered:0,guided:0};
    },a);
    await card(a).locator(".card-receipt").filter({hasText:"待审核"}).waitFor();
    await card(a).locator(".node-detail").click();
    assert.match(await f.locator("#fields").innerText(),/PostToolUse/);
    await f.locator("#close").click();
    await page.evaluate(a=>{g.nodes.find(n=>n.id===a).review={access:"ready",created:1797592889000,offered:0,guided:0};},a);
    const status=card(a).locator(".card-receipt");
    await status.filter({hasText:"等上级工具返回"}).waitFor();
    await page.evaluate(a=>Object.assign(g.nodes.find(n=>n.id===a).review,
      {starting:true,offered:1797592889062,firstOffered:1797592889062}),a);
    await status.filter({hasText:"已向上级报到 · 62 毫秒"}).waitFor();
    assert.ok(await status.evaluate(n=>n.scrollWidth<=n.clientWidth+1));
    if(process.env.TREE_SHOTS) await page.screenshot({path:path.join(process.env.TREE_SHOTS,"first-sync-codex.png")});
    await card(a).locator(".node-detail").click();
    assert.match(await f.locator("#fields").innerText(),/开工后 62 毫秒/);
    assert.match(await f.locator("#fields").innerText(),/等公开进度同步后才可纠偏/);
    if(process.env.TREE_SHOTS) await page.screenshot({path:path.join(process.env.TREE_SHOTS,"first-info-codex.png")});
    await f.locator("#close").click();
    await page.evaluate(a=>Object.assign(g.nodes.find(n=>n.id===a).review,{starting:false,offered:1797592890000}),a);
    await card(a).locator(".card-receipt").filter({hasText:"已向上级提供进度"}).waitFor();
    assert.doesNotMatch(await card(a).innerText(),/已收到上级纠偏/);
    await card(a).locator(".node-detail").click();
    assert.match(await f.locator("#fields").innerText(),/开工后 62 毫秒/);
    await f.locator("#close").click();
    await page.evaluate(a=>{g.nodes.find(n=>n.id===a).review={access:"ready",offered:1797592890000,guided:0};},a);
    await status.filter({hasText:"已向上级提供进度"}).waitFor();
    await finish();
    console.log("PASS review pending and progress available are distinct from a delivered correction");
  }
  for(const mode of ["queue","unknown"]){
    const {page,f,card,preview,finish}=await fixture(browser,362,mode);
    await card(b).locator(".node-chat").dblclick();
    await f.locator("#messages .chat-entry").first().waitFor();
    assert.match(await f.locator("#messages").innerText(),/直属上级.*[\s\S]*向上级汇报.*[\s\S]*来自直属子代理/);
    await f.locator("#chat-report").click();
    assert.equal(await f.locator("#route-end").innerText(),"计算复核");
    await preview("单位检查完毕，是否再核对原始表？");
    assert.equal(await f.locator("#assign-submit").innerText(),"加入队列");
    await f.locator("#assign-submit").click();
    await f.locator("#task-receipt").waitFor();
    assert.equal(await page.evaluate(()=>queue[0].agent_id),b);assert.equal(await page.evaluate(()=>queue[0].operation),"report");
    assert.equal(await page.evaluate(()=>sent.length),0);assert.equal(await page.evaluate(()=>queue.length),1);
    assert.match(await f.locator("#receipt-title").innerText(),mode==="queue"?/已加入/:/未确认/);
    await finish();
    console.log("PASS child reports to the actual parent, queue state",mode);
  }
  {
    const {page,f,card,preview,finish}=await fixture(browser,330,"reject");
    await card(root).locator(".node-child").click();
    assert.ok(await f.locator('[data-op="report"]').isHidden());
    await f.locator("#assign-text").fill("请只做只读核查。");
    await f.locator("#assign-submit").click();
    await f.locator("#assign-error").waitFor();
    assert.equal(await page.evaluate(()=>queue.length+sent.length),0);
    assert.equal(await f.locator("#assign-text").inputValue(),"请只做只读核查。");
    await f.locator("#assign-close").click();await finish();
    console.log("PASS rejection preserves draft without silently queueing");
  }
  {
    const {page,f,card,preview,finish}=await fixture(browser,410);
    await card(a).locator(".node-child").click();
    await f.locator("#assign-text").fill("password: FAKE_PLACEHOLDER");
    await f.locator("#assign-submit").click();
    await f.locator("#assign-error").waitFor();
    assert.equal(await page.evaluate(()=>plans.length),0);
    await f.locator("#assign-text").fill("草稿必须留在当前聊天");
    await page.evaluate(()=>g.focus="another");
    await f.locator("#assignment").waitFor({state:"hidden"});
    assert.equal(await page.evaluate(()=>sent.length+queue.length),0);
    assert.equal(await f.locator("#source-list option").count(),0);
    assert.equal(await f.locator("#source-content").inputValue(),"");
    assert.equal(await f.locator("#source-preview").innerText(),"");
    await finish();
    console.log("PASS sensitive drafts blocked, stale account preview discarded");
  }
  for (const mode of ["old","mismatch"]){
    const {page,f,card,finish}=await fixture(browser,390,mode);
    await card(a).locator(".node-child").click();
    await f.locator("#assign-text").fill("不得发给主代理");
    if(mode==="old")assert.ok(await f.locator("#assign-submit").isDisabled());
    else{
      await f.locator("#assign-submit").click();
      await f.locator("#receipt-title").filter({hasText:"暂未收到"}).waitFor();
      assert.ok(await f.locator("#receipt-link").isHidden());
    }
    assert.equal(await page.evaluate(()=>sent.length+queue.length),0);
    await finish();
    console.log("PASS no parent fallback for",mode);
  }
  {
    const {page,f,card,preview,finish}=await fixture(browser,410);
    await card(b).locator(".node-chat").dblclick();
    await f.locator("#chat-report").click();
    await preview("只向原来的上级汇报");
    await page.evaluate(()=>g.focus="changed-while-previewing");
    await f.locator("#assign-submit").click();
    await f.locator("#assignment").waitFor({state:"hidden"});
    assert.equal(await page.evaluate(()=>sent.length+queue.length),0);
    await finish();
    console.log("PASS no cross-chat dispatch when focus changes after preview in a conversation");
  }
  {
    const {page,f,card,preview,finish}=await fixture(browser,340,"copy");
    await card(a).locator(".node-direct").click();await preview("预览测试");
    assert.equal(await f.locator("#assign-submit").innerText(),"复制指令");
    assert.equal(await page.evaluate(()=>sent.length+queue.length),0);
    await finish();
    console.log("PASS no actions on hosts without sending or queue support");
  }
  {
    const {page,f,finish}=await fixture(browser,335,"message","inline");
    await page.waitForFunction(()=>rpc.includes("ui/initialize"));
    assert.equal(await f.locator(".node").count(),0);
    assert.equal(await page.evaluate(()=>rpc.includes("tools/call")),false);
    await finish();
    console.log("PASS no control, task, or polling in the main transcript");
  }
}
(async()=>{
 const browser=await chromium.launch({channel:"chrome",headless:true,args:["--disable-background-networking"]});
 try{await run(browser);}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});

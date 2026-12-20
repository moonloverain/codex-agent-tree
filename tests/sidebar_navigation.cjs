// Run with Node, Playwright and an installed Chrome. Uses only synthetic messages.
"use strict";
const assert = require("node:assert/strict");
const {chromium} = require("playwright");
const {execFileSync} = require("node:child_process");
const path = require("node:path");
const scripts = path.resolve(__dirname, "../plugins/agent-tree/skills/agent-tree/scripts");
const html = execFileSync("python", ["-B", "-X", "utf8", "-c", "import chat;print(chat.widget_html())"],
  {cwd:scripts, encoding:"utf8"});

async function fixture(browser, width, total, sent, fault) {
  const page = await browser.newPage({viewport:{width, height:720}});
  page.setDefaultTimeout(5000);
  await page.route("**/*", route => route.abort());
  await page.setContent('<style>body{margin:0}iframe{height:100vh;width:100%;border:none}</style><iframe></iframe>');
  await page.evaluate(({html, total, sent, fault}) => {
    const graph = {root:"p", nodes:[
      {id:"p",parent:null,label:"测试",state:"running"},
      {id:"a",parent:"p",label:"样例",state:"done"}],events:[]};
    const messages = Array.from({length:total}, (_,i) => sent.includes(i)
      ? {role:"parent",source:"sender",action:i ? "followup_task":"spawn_agent",text:"委派-" + i}
      : {role:"assistant",text:"消息-" + i});
    window.requests = [];
    window.addEventListener("message", e => {
      const m=e.data;
      if (!m?.id || e.source !== document.querySelector("iframe").contentWindow) return;
      const reply = result => e.source.postMessage({jsonrpc:"2.0",id:m.id,result}, "*");
      if (m.method==="ui/initialize") return reply({hostCapabilities:{serverTools:{}},hostContext:{displayMode:"fullscreen"}});
      if (m.params.name==="read_agent_tree_activity") return reply({_meta:{agentTree:graph}});
      const {agent_id:id,before,after} = m.params.arguments;
      let end=before ?? total, start=after ?? Math.max(0,end-24);
      const scenario = before != null ? fault : null;
      if (before != null) {
        window.requests.push(before);
        fault=null;
        if (scenario==="error") return reply({isError:true});
        if (scenario==="empty") start=end;
      }
      const result={_meta:{agentChat:{id,epoch:"one",start,end,total,sentCount:sent.length,
        agentCount:2,messages:messages.slice(start,end)}}};
      if (scenario==="hold") window.release = () => reply(result);
      else reply(result);
    });
    document.querySelector("iframe").srcdoc = html;
  }, {html,total,sent,fault});
  const f=page.frameLocator("iframe");
  const enter=async()=>{
    await f.getByRole("button",{name:"打开对话 · 子代理 · 样例"}).dblclick();
    await f.locator(".chat-text").first().waitFor();
  };
  await enter();
  return {page,f,enter,jump:f.locator("#show-sent"),requests:()=>page.evaluate(()=>window.requests)};
}

async function check(browser) {
  for (const width of [326,420,520]) {
    const {page,f,jump,requests}=await fixture(browser,width,73,[0,32,70]);
    assert.equal(await f.locator(".chat-text").count(),24);
    assert.deepEqual(await requests(),[]);
    for (const [n,index] of [[1,0],[2,32],[3,70],[1,0]]) {
      await jump.click();
      await f.getByRole("button",{name:"委派 "+n+"/3"}).waitFor();
      assert.equal(await f.locator("[data-sent]:focus .chat-text").innerText(),"委派-"+index);
    }
    assert.deepEqual(await requests(),[49,25,1]);
    assert.equal(await f.locator(".chat-text").count(),73);
    assert.ok(await f.locator("#conversation").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await page.close();
    console.log("PASS chronological jump, no unnecessary paging, width",width);
  }
  for (const fault of ["error","empty"]) {
    const {page,f,jump,requests}=await fixture(browser,420,60,[0,58],fault);
    await jump.click();
    await f.getByRole("button",{name:"重试查找"}).waitFor();
    assert.deepEqual(await requests(),[36]);
    await jump.click();
    await f.getByRole("button",{name:"委派 1/2"}).waitFor();
    assert.deepEqual(await requests(),[36,36,12]);
    assert.equal(await f.locator(".chat-text").count(),60);
    await page.close();
    console.log("PASS retry without duplicates",fault);
  }
  {
    const {page,f,jump,requests}=await fixture(browser,326,207,[0,206]);
    await jump.click();
    await f.getByRole("button",{name:"继续查找委派"}).waitFor();
    assert.equal((await requests()).length,6);
    await jump.click();
    await f.getByRole("button",{name:"委派 1/2"}).waitFor();
    assert.equal((await requests()).length,8);
    assert.equal(await f.locator("[data-sent]:focus .chat-text").innerText(),"委派-0");
    await page.close();
    console.log("PASS bounded search and resume");
  }
  {
    const {page,f,jump,enter,requests}=await fixture(browser,420,72,[0,69],"hold");
    await jump.click();
    await page.waitForFunction(()=>!!window.release);
    await f.locator("#back-to-tree").click();
    await enter();
    await page.evaluate(()=>window.release());
    await jump.click();
    await f.getByRole("button",{name:"委派 1/2"}).waitFor();
    assert.deepEqual(await requests(),[48,48,24]);
    assert.equal(await f.locator(".chat-text").count(),72);
    await page.close();
    console.log("PASS stale response ignored after returning and reopening");
  }
  {
    const {page,f,jump,requests}=await fixture(browser,326,64,[]);
    assert.ok(await jump.isHidden());
    await f.locator("#earlier-messages").click();
    await f.locator(".chat-text").nth(47).waitFor();
    assert.deepEqual(await requests(),[40]);
    assert.ok(await jump.isHidden());
    await page.close();
    console.log("PASS no match, manual reading preserved");
  }
}

(async()=>{
  const browser=await chromium.launch({channel:"chrome",headless:true,args:["--disable-background-networking"]});
  try {await check(browser);} finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});

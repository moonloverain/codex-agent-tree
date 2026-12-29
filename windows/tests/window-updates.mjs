// Offline Codex shell simulations. Do not access any real account or conversation.
import {strict as assert} from 'node:assert';
import {createRequire} from 'node:module';
import {setTimeout as pause} from 'node:timers/promises';
import {buildWindowExpression,waitForWindowShell} from '../window-ui.mjs';
const {chromium} = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking']});
const button = '#codex-local-tree-launcher';
const route = '<button data-app-shell-workspace-layout-toggle="main" aria-pressed="true" aria-label="Hide tabs">Tabs</button>';
const alternate = '<button data-thread-summary-panel-toggle aria-label="Summary">Summary</button>';
const toolbar = controls => '<div role="toolbar"><div data-app-shell-header-toolbar><div data-control-group>'+controls+'</div></div></div>';
const shell = controls => '<main data-app-shell-main-surface>'+toolbar(controls)+'<div class="thread-scroll-container"><div data-turn-key="mock"></div></div></main>';
const translate = text => text.replaceAll("location.protocol !== 'app:'", "location.protocol !== 'about:'");
const inject = (p,mode='TreeOnly',ensure=true)=> p.evaluate(translate(buildWindowExpression(mode,{ensure})));
const status = p=>inject(p,'Status');
const awaitPlacement = async (p,kind) => {
  await p.waitForFunction(expected=>{
    const buttons=[...document.querySelectorAll('#codex-local-tree-launcher')];
    return buttons.length===1 && buttons[0].getClientRects().length>0 && buttons[0].dataset.placement===expected;
  },kind);
  const check=await status(p);
  assert.equal(check.version,9);
  assert.equal(check.instances,1);
  assert.equal(check.treeButton,true);
  assert.ok(check.iconOnly && check.labelled && check.iconWidth===16);
  assert.ok(check.buttonWidth>=24 && check.buttonWidth<=32 && check.buttonWidth===check.buttonHeight);
};
const visibleTab='<button role="tab" aria-label="代理任务树" aria-selected="false">代理任务树</button>';
try {
  const p=await browser.newPage({viewport:{width:1050,height:740}});
  p.setDefaultTimeout(3800);
  await p.route('**/*',r=>r.abort());
  await p.setContent('<main>登录</main>');
  const empty=await inject(p);
  assert.equal(empty.waitingForShell,true);
  const awaiting=p.evaluate(translate(waitForWindowShell()));
  await p.evaluate(()=>document.querySelector('main').setAttribute('data-app-shell-main-surface',''));
  assert.equal(await awaiting,true);
  await inject(p);
  assert.equal(await p.locator(button).count(),0);
  await p.evaluate(s=>document.querySelector('main').innerHTML=s,toolbar(alternate));
  await awaitPlacement(p,'summary');
  console.log('PASS delayed same-document shell attributes and alternate toolbar');
  await p.evaluate(markup=>{
    document.querySelector('[data-control-group]').insertAdjacentHTML('beforeend',markup);
    document.querySelector('[data-thread-summary-panel-toggle]').onclick=()=>window.summaryClicked=true;
  },route);
  await awaitPlacement(p,'tabs');
  await p.evaluate(()=>{
    const el=document.querySelector('[aria-label="Hide tabs"]');
    el.removeAttribute('data-app-shell-workspace-layout-toggle');
    el.setAttribute('aria-label','Unrecognized new version');
  });
  await awaitPlacement(p,'summary');
  await p.evaluate(html=>document.body.insertAdjacentHTML('beforeend',html),visibleTab);
  await p.evaluate(()=>document.querySelector('[role=tab]').onclick=e=>e.target.setAttribute('aria-selected','true'));
  await p.locator(button).click();
  await p.locator('[role=tab][aria-selected=true]').waitFor();
  assert.equal(await p.evaluate(()=>Boolean(window.summaryClicked)),false);
  console.log('PASS renamed primary control, independent placement and safe tab activation');
  for (const width of [1320,760,390]) {
    await p.setViewportSize({width,height:740});
    const a=await p.locator(button).boundingBox();
    const b=await p.locator('[data-thread-summary-panel-toggle]').boundingBox();
    assert.ok(a.width>=24 && a.width<=32 && a.width===a.height && a.x>=0 && a.x+a.width<=width && (a.x+a.width<=b.x || a.y+a.height<=b.y));
  }
  console.log('PASS fallback button has a separate hit target at three window widths');
  await p.setViewportSize({width:1050,height:740});
  await p.evaluate(()=>document.body.innerHTML='<main>登录</main>');
  assert.equal(await p.locator(button).count(),0);
  for (let i=0;i<4;i++) {
    const toolbarHtml=shell(i%2 ? alternate : route);
    await p.evaluate(markup=>document.body.innerHTML=markup,toolbarHtml);
    await awaitPlacement(p,i%2?'summary':'tabs');
    await p.evaluate(()=>document.body.innerHTML='<main>登录</main>');
    assert.equal(await p.locator(button).count(),0);
  }
  console.log('PASS four in-place account changes with no controls on login screens');
  await p.evaluate(markup=>document.body.innerHTML=markup,shell('<button aria-label="Show tabs" style="display:none">Tabs</button>'));
  await pause(130);
  assert.equal(await p.locator(button).count(),0);
  await p.evaluate(()=>document.querySelector('[aria-label="Show tabs"]').style.display='');
  await awaitPlacement(p,'tabs');
  await p.evaluate(()=>{
    document.querySelector('[aria-label="Show tabs"]').style.display='none';
    document.querySelector('[data-turn-key]').innerHTML='<button aria-label="Show tabs">sample</button>';
  });
  await p.locator(button).waitFor({state:'detached'});
  assert.equal(await p.locator(button).count(),0);
  console.log('PASS initially hidden controls appear without focus changes, chat content excluded');
  await p.evaluate(markup=>document.body.innerHTML=markup,shell(route));
  await awaitPlacement(p,'tabs');
  const pinned = async () => p.waitForFunction(() => {
    const buttons=document.querySelectorAll('#codex-local-tree-launcher');
    const one=buttons[0];
    return buttons.length===1 && one.getClientRects().length>0 &&
      !one.hidden && getComputedStyle(one).visibility==='visible' &&
      !one.getAttribute('aria-hidden') && one.nextElementSibling?.matches('[data-app-shell-workspace-layout-toggle="main"]');
  });
  await p.locator(button).evaluate(el=>{el.hidden=true;el.style.display='none';el.setAttribute('aria-hidden','true')});
  await pinned();
  await p.locator(button).evaluate(el=>el.style.visibility='hidden');
  await pinned();
  await p.locator(button).evaluate(el=>el.parentElement.append(el));
  await pinned();
  await p.locator(button).evaluate(el=>el.after(el.cloneNode(true)));
  await pinned();
  await p.locator(button).evaluate(el=>el.closest('[role=toolbar]').append(el.cloneNode(true)));
  await pinned();
  await p.locator(button).evaluate(el=>{el.remove()});
  await pinned();
  await p.locator(button).evaluate(el=>el.append('任务树'));
  await p.waitForFunction(()=>document.querySelector('#codex-local-tree-launcher')?.textContent==='');
  await awaitPlacement(p,'tabs');
  assert.equal(await p.getByRole('button',{name:'打开代理任务树',exact:true}).count(),1);
  assert.equal(await p.locator(button).getAttribute('title'),'打开代理任务树');
  console.log('PASS single accessible icon and tooltip after restoration; stale label removed');
  await p.evaluate(()=>{
    window.layoutWrites=0;
    window.trackWrites=new MutationObserver(records=>{window.layoutWrites+=records.length});
    window.trackWrites.observe(document.querySelector('[data-app-shell-header-toolbar]'),{childList:true,attributes:true,subtree:true});
    const area=document.querySelector('[data-turn-key]');
    for (let i=0;i<1200;i++) area.append(document.createTextNode('x'));
  });
  await pause(180);
  assert.equal(await p.evaluate(()=>{window.trackWrites.disconnect();return window.layoutWrites}),0);
  await pinned();
  console.log('PASS streaming 1,200 chat fragments does not redraw the toolbar');
  console.log('PASS pinned entry self-repairs when hidden, moved, cloned or removed');
  await p.evaluate(markup=>document.body.innerHTML=markup,shell('<button data-unknown-neighbour>Other</button>')+
    '<button aria-label="新标签页"></button>');
  await awaitPlacement(p,'header');
  await p.evaluate(()=>{ document.querySelector('[data-unknown-neighbour]').onclick=()=>window.badFallback=true; });
  await p.evaluate(markup=>document.body.insertAdjacentHTML('beforeend',markup),visibleTab);
  await p.evaluate(()=>document.querySelector('[role=tab]').onclick=e=>e.target.setAttribute('aria-selected','true'));
  await p.locator(button).click();
  await p.locator('[role=tab][aria-selected=true]').waitFor();
  assert.equal(await p.evaluate(()=>!!window.badFallback),false);
  await p.evaluate(markup=>document.querySelector('[data-control-group]').insertAdjacentHTML('beforeend',markup),route);
  await awaitPlacement(p,'tabs');
  await pinned();
  await p.evaluate(()=>document.body.innerHTML='<main>登录</main><div data-app-shell-header-toolbar><button>登录</button></div>');
  await p.locator(button).waitFor({state:'detached'});
  console.log('PASS renamed toolbar controls retain a single shortcut by the real side panel, never on sign-in');
  const q=await browser.newPage({viewport:{width:820,height:480}});
  await q.route('**/*',r=>r.abort());
  await q.setContent('<style>body{margin:0;color:#e8eaed;background:#191a1d;font:13px "Microsoft YaHei UI",sans-serif}'+
      '[data-app-shell-header-toolbar]{height:46px;padding-inline:12px;display:flex;align-items:center;justify-content:flex-end;border-bottom:1px solid #303137}'+
      '[data-control-group]{display:flex;align-items:center;gap:5px}button{background:#292a2e;color:inherit;border:0;border-radius:7px;font:inherit;height:29px;cursor:pointer}'+
      '[role=tab]{display:none}</style>'+shell(route)+visibleTab);
  await q.evaluate(()=>{
    window.accidentalClicks=0;
    document.querySelector('[role=tab]').onclick=()=>window.accidentalClicks++;
    document.querySelector('[data-app-shell-workspace-layout-toggle]').onclick=()=>window.accidentalClicks++;
  });
  await inject(q,'False',false);
  await awaitPlacement(q,'tabs');
  await pause(2450);
  assert.equal(await q.evaluate(()=>window.accidentalClicks),0);
  for (const width of [1280,820,390]) {
    await q.setViewportSize({width,height:480});
    const a=await q.locator(button).boundingBox();
    const b=await q.locator('[data-app-shell-workspace-layout-toggle]').boundingBox();
    assert.ok(a.width===b.height && a.width===a.height && a.y===b.y && a.y<30 && a.x>width/2 && a.x+a.width<=b.x && b.x+b.width<=width);
    const icon=await q.locator(button+' > svg').boundingBox();
    assert.ok(icon.width===16 && icon.height===16 && Math.abs(icon.x+8-a.x-a.width/2)<1 && Math.abs(icon.y+8-a.y-a.height/2)<1);
    if (process.env.TREE_PIN_SHOTS && width===390)
      await q.screenshot({path:process.env.TREE_PIN_SHOTS+'/pinned-codex.png',clip:{x:0,y:0,width,height:66}});
  }
  await q.close();
  console.log('PASS ordinary launch keeps shortcut at top right, panel closed and chat untouched');
  await p.evaluate(markup=>document.body.innerHTML=markup,shell(route));
  await awaitPlacement(p,'tabs');
  await p.locator(button).click();
  await p.evaluate(markup=>{
    document.body.innerHTML=markup;
    document.querySelector('[role=tab]').onclick=()=>window.staleClick=true;
  },shell(route)+visibleTab);
  await awaitPlacement(p,'tabs');
  await pause(520);
  assert.equal(await p.evaluate(()=>Boolean(window.staleClick)),false);
  assert.equal(await p.locator(button).isEnabled(),true);
  console.log('PASS old account operation cancelled during the initial click delay');
  await p.evaluate(markup=>document.body.innerHTML=markup,shell(alternate)+'<div role="menuitem" aria-label="代理任务树"></div>');
  await p.evaluate(()=>{
    const item=document.querySelector('[role=menuitem]');
    item.textContent='代理任务树';
    item.onclick=()=>{
      item.outerHTML='<button role="tab" aria-label="代理任务树" aria-selected="true">代理任务树</button>';
    };
  });
  await awaitPlacement(p,'summary');
  await p.locator(button).click();
  await p.locator('[role=tab][aria-selected=true]').waitFor();
  assert.equal((await status(p)).selected,true);
  console.log('PASS updated role-based tool menu opens the original sidebar');
  await p.evaluate(markup=>{
    document.body.innerHTML=markup;
    const old=window['codex-local-tree-launcher'];
    old.version=7;
    document.querySelector('[role=tab]').onclick=()=>window.unwanted=true;
    const style=document.createElement('style');
    style.id='codex-local-transcript-width';
    style.textContent='.do-not-touch{color:red}';
    document.head.append(style);
  },shell(route)+visibleTab);
  await inject(p,'True');
  await awaitPlacement(p,'tabs');
  await pause(2480);
  assert.equal(await p.evaluate(()=>Boolean(window.unwanted)),false);
  assert.equal(await p.locator('#codex-local-transcript-width').textContent(),'.do-not-touch{color:red}');
  console.log('PASS live controller upgrade preserves closed sidebar and existing width');
  const selected='<button role="tab" aria-selected="true" aria-controls="tree-panel" aria-label="代理任务树">代理任务树</button>';
  const failure='<div><h2>未能显示 代理任务树</h2><div><button id="retry">重试</button></div></div>';
  const close='<button id="close-tree" aria-label="关闭代理任务树 · Codex标签页">×</button>';
  async function showTree(content,routeChange=false) {
    await p.evaluate(({markup,selected,routeChange})=>{
      document.body.innerHTML=markup;
      window.counts={closed:0,reopened:0,retried:0};
      const panel=document.querySelector('#tree-panel');
      const closer=document.querySelector('#close-tree');
      document.querySelector('#retry')?.addEventListener('click',()=>window.counts.retried++);
      closer.onclick=()=>{
        window.counts.closed++;
        document.querySelector('[role=tab]').remove();
        closer.remove();
        panel.replaceChildren();
        const item=document.createElement('button');
        item.setAttribute('role','menuitem');
        item.textContent='代理任务树';
        item.onclick=()=>{
          window.counts.reopened++;
          item.outerHTML=selected;
          panel.textContent='实时同步';
        };
        document.body.append(item);
        if(routeChange) location.hash='switch-to-another-thread';
      };
    },{markup:shell(route)+selected+close+'<section id="tree-panel" role="tabpanel">'+content+'</section>',selected,routeChange});
    await awaitPlacement(p,'tabs');
  }
  const pressTree=async()=>{
    await p.locator(button).click();
    await p.locator(button+':enabled').waitFor({timeout:5500});
    return p.evaluate(()=>window.counts);
  };
  await showTree(failure);
  assert.deepEqual(await pressTree(),{closed:1,reopened:1,retried:0});
  assert.equal(await p.locator('#tree-panel').innerText(),'实时同步');
  console.log('PASS trusted click replaces only the stale task-tree tab once');
  for (const content of ['实时同步','<div>未能显示 编辑器<button>重试</button></div>',
                         '<div hidden>'+failure+'</div>','<div data-turn-key="sample">'+failure+'</div>']) {
    await showTree(content);
    assert.deepEqual(await pressTree(),{closed:0,reopened:0,retried:0});
  }
  await showTree(failure);
  await p.locator(button).evaluate(el=>el.click());
  await p.locator(button+':enabled').waitFor();
  assert.deepEqual(await p.evaluate(()=>window.counts),{closed:0,reopened:0,retried:0});
  console.log('PASS no refresh for healthy views, other tools, hidden or quoted errors, automatic startup');
  await showTree(failure,true);
  assert.deepEqual(await pressTree(),{closed:1,reopened:0,retried:0});
  console.log('PASS thread navigation cancels an in-progress reopen');
  const first='60000000-0000-4777-8000-000000000001';
  const other='60000000-0000-4777-8000-000000000002';
  await p.evaluate(focus=>{
    document.body.insertAdjacentHTML('afterbegin','<div data-sidebar-archive-list><div data-app-action-sidebar-thread-row data-app-action-sidebar-thread-active="true" data-app-action-sidebar-thread-host-id="local" data-app-action-sidebar-thread-id="local:'+focus+'"></div></div>');
  },first);
  assert.equal(await p.evaluate(()=>window['codex-local-tree-launcher'].waitForFocus(null)),first);
  for(const tone of ['waiting','error','running','done']){
    await p.evaluate(({first,tone})=>window['codex-local-tree-launcher'].setSignal(first,tone,2),{first,tone});
    const report=await status(p);
    assert.equal(report.signal,tone);
    assert.ok(report.iconOnly && report.instances===1);
  }
  const changed=p.evaluate(first=>window['codex-local-tree-launcher'].waitForFocus(first),first);
  await p.locator('[data-app-action-sidebar-thread-row]').evaluate((el,id)=>el.dataset.appActionSidebarThreadId=id,other);
  assert.equal(await changed,other);
  await p.evaluate(first=>window['codex-local-tree-launcher'].setSignal(first,'error',1),first);
  assert.equal((await status(p)).signal,null);
  console.log('PASS signal stays inside the icon, stale result dropped on switch');
} finally {
  await browser.close();
}

// Window lifecycle for the local task-tree launcher. Only observe page lifecycle
// notifications for the explicitly verified Codex instance. The optional status dot reads local task metadata.
import {writeFileSync, renameSync, unlinkSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {buildWindowExpression, waitForWindowShell, waitForTreeButtonChange} from './window-ui.mjs';

import {watchTreeSignal} from './tree-signal.mjs';
const idPattern = /^[A-Za-z0-9._-]{1,200}$/;
const isShellPage = t => t?.type === 'page' && t.url?.startsWith('app://') &&
  typeof t.targetId === 'string' && idPattern.test(t.targetId);
const isSidebarPage = t => isShellPage(t) && /^app:\/\/-\/index\.html(?:[?#]|$)/.test(t.url);
const stateFile = new URL('./window-status.json', import.meta.url);
const tempFile = new URL('./window-status-' + process.pid + '-codex.tmp', import.meta.url);
const currentMode = () => 'TreeOnly';

function report(status) {
  // Store diagnostic counts only. No window titles, thread identifiers or text.
  try {
    writeFileSync(tempFile, JSON.stringify({time:new Date().toISOString(), pid:process.pid, ...status}) + '\n');
    renameSync(tempFile, stateFile);
  } catch {
    try { unlinkSync(tempFile); } catch {}
  }
}

export function followWindows({port, browserId, socket = url => new WebSocket(url),
                              watchSignal = null, mode = currentMode, save = report, verifyTarget = null}) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535 ||
      typeof browserId !== 'string' || !idPattern.test(browserId)) throw Error('Invalid Codex instance');
  const base = '127.0.0.1:' + port;
  const browserUrl = 'ws://' + base + '/devtools/browser/' + browserId;
  const browser = socket(browserUrl);
  const windows = new Map();
  let closed = false, ready = false, restored = 0;
  const scope="location.protocol==='app:' && location.host==='-' && location.pathname==='/index.html' && window===top && window['codex-local-tree-launcher']";
  const signal=watchSignal?.((key,focus,tone,count)=>{
    const w=windows.get(key);
    if(closed || !w?.sidebar || !w.observing || w.ws?.readyState!==1 || w.focus!==focus)return;
    const expression=scope+"?.setSignal?.(..."+JSON.stringify([focus,tone,count])+")";
    try{w.ws.send(JSON.stringify({id:5,method:'Runtime.evaluate',params:{expression,returnByValue:true}}));}catch{}
  });
  function unselect(w){
    w.focusTicket=0;
    if(w.focus)signal?.select(w.id,'');
    w.focus=null;
  }
  function waitFocus(w){
    if(!signal || !w.sidebar || !w.observing || w.ws?.readyState!==1 || w.focusTicket)return;
    const expression=scope+"?.waitForFocus?.("+JSON.stringify(w.focus??null)+")";
    w.focusTicket=--w.ticket;
    w.ws.send(JSON.stringify({id:w.focusTicket,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true}}));
  }
  const record = stage => save({stage, port, windows:windows.size,
    attached:[...windows.values()].filter(w=>w.attached).length,
    waitingForShell:[...windows.values()].filter(w=>w.waiting).length,
    waitingForToolbar:[...windows.values()].filter(w=>w.observing && !w.attached).length,
    restored, mode:mode()});
  function forget(id) {
    const w = windows.get(id);
    if (!w) return;
    windows.delete(id);
    unselect(w);
    clearTimeout(w.timer);
    w.ws?.close();
  }
  function stop(reason = 'closed') {
    if (closed) return;
    closed = true;
    signal?.close();
    clearTimeout(startup);
    for (const id of [...windows.keys()]) forget(id);
    browser.close();
    record(reason);
  }
  const startup = setTimeout(() => stop('unavailable'), 8000);
  const verify = verifyTarget || (async (id, pageUrl) => {
    const get = async name => {
      const r = await fetch('http://' + base + '/json/' + name,
        {redirect:'error',signal:AbortSignal.timeout(2500)});
      if (!r.ok) throw Error('Local instance unavailable');
      return r.json();
    };
    const pages = await get('list');
    if ((await get('version')).webSocketDebuggerUrl !== browserUrl) {
      stop('instance-changed');
      return false;
    }
    return pages.some(t => t.id === id && isShellPage({...t,targetId:t.id}) &&
      t.webSocketDebuggerUrl === pageUrl);
  });
  function observe(id,sidebar) {
    if (windows.has(id) || closed) return;
    const w = {id,sidebar,ticket:0,ws:null, attached:false, observing:false, timer:null, retries:0, reconnects:0, seq:10};
    const active = () => !closed && windows.get(id) === w;
    windows.set(id,w);
    const url = 'ws://' + base + '/devtools/page/' + id;
    function later(fn, ms) {
      clearTimeout(w.timer);
      w.timer = setTimeout(() => { if (active()) fn(); },ms);
    }
    function reconnect() {
      if (!active()) return;
      unselect(w);
      w.attached = w.waiting = w.observing = false;
      if (ready) record('listening');
      if (w.reconnects < 5) later(connect, 240 * (2 ** w.reconnects++));
      else {
        // Re-discover once via the lifetime supervisor. The window may have
        // been replaced while the browser connection was recovering.
        stop('unavailable');
      }
    }
    function retry() {
      if (!active()) return;
      const delays = [150,350,650,1200,2200,3600,5000,7000];
      if (w.retries < delays.length) later(apply, delays[w.retries++]);
      else record('waiting');
    }
    function apply() {
      if (!active() || w.ws?.readyState !== 1) return;
      w.waiting = false;
      const expression = buildWindowExpression(mode(), {ensure:true});
      w.ws.send(JSON.stringify({id:++w.seq,method:'Runtime.evaluate',
        params:{expression,awaitPromise:true,returnByValue:true}}));
      later(retry, 4500);
    }
    function watchButton(shown) {
      w.attached = shown;
      w.observing = true;
      waitFocus(w);
      w.reconnects = w.retries = 0;
      if (shown && w.countRestore) { restored++; w.countRestore = false; }
      record('listening');
      // A pending promise is resolved only when the toolbar changes. There is
      // no interval and no reinstallation when the account or thread changes.
      w.ws.send(JSON.stringify({id:++w.seq,method:'Runtime.evaluate',
        params:{expression:waitForTreeButtonChange(shown),awaitPromise:true,returnByValue:true}}));
    }
    async function connect() {
      try {
        if (!await verify(id,url)) { reconnect(); return; }
        if (!active()) return;
        const ws = w.ws = socket(url);
        later(() => ws.close(),5000);
        ws.onopen = () => {
          if (!active()) return ws.close();
          ws.send(JSON.stringify({id:1,method:'Page.enable'}));
          later(apply,120);
        };
        ws.onmessage = ({data}) => {
          if (!active() || w.ws !== ws) return;
          const msg = JSON.parse(data);
          if(w.focusTicket && msg.id===w.focusTicket){
            w.focusTicket=0;
            const value=msg.result?.result?.value;
            if(typeof value!=='string' || value.length>36 || value===w.focus){unselect(w);return;}
            w.focus=value;
            signal.select(w.id,value);
            waitFocus(w);
            return;
          }
          if (msg.method === 'Page.domContentEventFired' || msg.method === 'Page.loadEventFired' ||
              (msg.method === 'Page.frameNavigated' && !msg.params.frame.parentId)) {
            w.seq++;
            unselect(w);
            w.retries = 0;
            w.attached = w.waiting = w.observing = false;
            if (ready) record('listening');
            later(apply,120);
          } else if (msg.id === w.seq) {
            clearTimeout(w.timer);
            const result = msg.result?.result?.value;
            if (w.observing) {
              if (typeof result === 'boolean' && result !== w.attached) watchButton(result);
              else {
                w.observing = w.attached = false;
                record('listening');
                retry();
              }
              return;
            }
            if (w.waiting) {
              w.waiting = false;
              if (result === true) later(apply, 0);
              else retry();
              return;
            }
            if (result?.waitingForShell) {
              w.attached = false;
              w.waiting = true;
              w.retries = 0;
              record('listening');
              // Wait on a single DOM observer. Login can take as long as needed.
              ws.send(JSON.stringify({id:++w.seq,method:'Runtime.evaluate',
                params:{expression:waitForWindowShell(),awaitPromise:true,returnByValue:true}}));
              return;
            }
            if (!result || msg.error || msg.result?.exceptionDetails ||
                (result.treeButton !== true && !result.waitingForToolbar)) {
              retry();
              return;
            }
            w.countRestore = result.status !== 'installed';
            watchButton(result.treeButton === true);
          }
        };
        ws.onclose = () => { if (active() && w.ws === ws) reconnect(); };
        ws.onerror = () => ws.close();
      } catch { reconnect(); }
    }
    connect();
  }
  browser.onopen = () => {
    browser.send(JSON.stringify({id:1,method:'Target.setDiscoverTargets',
      params:{discover:true,filter:[{type:'page'}]}}));
  };
  browser.onmessage = ({data}) => {
    if (closed) return;
    const msg = JSON.parse(data);
    if (msg.id === 1) {
      if (msg.error) return stop('unavailable');
      clearTimeout(startup);
      ready = true;
      record('listening');
      return;
    }
    if (msg.method === 'Target.targetDestroyed') {
      if (windows.has(msg.params.targetId)) {
        forget(msg.params.targetId);
        if (ready) record('listening');
      }
    } else if (msg.method === 'Target.targetCrashed') {
      if (windows.has(msg.params.targetId)) stop('unavailable');
    } else if (msg.method === 'Target.targetCreated' || msg.method === 'Target.targetInfoChanged') {
      const t = msg.params.targetInfo;
      if (isShellPage(t)) observe(t.targetId,isSidebarPage(t));
      else if (windows.has(t.targetId)) {
        forget(t.targetId);
        if (ready) record('listening');
      }
    }
  };
  browser.onclose = () => stop(ready ? 'closed' : 'unavailable');
  browser.onerror = () => stop('unavailable');
  return {stop};
}

// Losing a loopback connection during Modern Standby does not imply that
// Codex exited. Only the original process AND browser identity may be resumed.
function originalProcessExists(pid) {
  try { return process.kill(pid, 0); } catch { return false; }
}
async function sameBrowser(port, browserId) {
  const base = '127.0.0.1:' + port;
  const r = await fetch('http://' + base + '/json/version',
    {redirect:'error',signal:AbortSignal.timeout(2500)});
  if (!r.ok) throw Error('Local desktop is not ready');
  return (await r.json()).webSocketDebuggerUrl === 'ws://' + base + '/devtools/browser/' + browserId;
}

export function maintainWindows({port, browserId, ownerPid, save=report, exists=originalProcessExists,
    matches=sameBrowser, follow=options=>followWindows({...options,watchSignal:watchTreeSignal}), delays=[400,1000,2000,4000,8000,15000,30000]}) {
  if (!Number.isSafeInteger(ownerPid) || ownerPid <= 0 || !Number.isInteger(port) ||
      port < 1024 || port > 65535 || typeof browserId !== 'string' || !idPattern.test(browserId))
    throw Error('Invalid original desktop process');
  let active=null, timer, generation=0, attempt=0, recoveries=0, previousRestores=0, restores=0;
  let stopped=false, everReady=false;
  function publish(stage, fields={}) {
    save({port, mode:currentMode(), ownerPid, windows:0, attached:0, ...fields, stage,
      restored:restores, reconnects:recoveries, attempt});
  }
  function stop(reason='closed') {
    if (stopped) return;
    stopped=true;
    generation++;
    clearTimeout(timer);
    active?.stop();
    active=null;
    publish(reason);
  }
  function retry() {
    if (stopped) return;
    if (!exists(ownerPid)) return stop();
    generation++;
    active=null;
    clearTimeout(timer);
    const delay=delays[Math.min(attempt++,delays.length-1)];
    publish('reconnecting');
    timer=setTimeout(resume, delay);
  }
  async function resume() {
    if (stopped || !exists(ownerPid)) return stop();
    const token=++generation;
    let match;
    try { match=await matches(port,browserId); }
    catch { if (token===generation) retry(); return; }
    if (token!==generation || stopped) return;
    if (!exists(ownerPid)) return stop();
    if (!match) return stop('instance-changed');
    previousRestores=restores;
    let ready=false;
    try {
      const session=follow({port,browserId,save:state=>{
        if (token!==generation || stopped) return;
        restores=previousRestores+(state.restored || 0);
        if (state.stage==='instance-changed') return stop(state.stage);
        if (state.stage==='unavailable' || state.stage==='closed') return retry();
        if (state.stage==='listening' && !ready) {
          if (everReady) recoveries++;
          ready=everReady=true;
          attempt=0;
        }
        publish(state.stage,state);
      }});
      if (token===generation && !stopped) active=session;
      else session.stop();
    } catch { if (token===generation) retry(); }
  }
  resume();
  return {stop};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  maintainWindows({port:Number(process.argv[2]),browserId:process.argv[3],ownerPid:Number(process.argv[4])});
}

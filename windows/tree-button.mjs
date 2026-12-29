// Mounted by the per-user launcher, outside the Store package and plugin caches.
export function installTreeButton() {
  if (window !== top || !document.body) return false;
  const key = 'codex-local-tree-launcher';
  window[key]?.dispose();
  const selector = 'button[data-app-shell-workspace-layout-toggle="main"],button[aria-label="显示标签页"],button[aria-label="隐藏标签页"],button[aria-label="Show tabs" i],button[aria-label="Hide tabs" i]';
  // An independent, known neighbour is a placement anchor only. Never click it.
  const backup = ':is([data-app-shell-header-toolbar],[role="toolbar"]) button[data-thread-summary-panel-toggle]';
  const visible = el => !!el?.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  const allowed = el => !el.closest('[data-turn-key],.app-shell-left-panel,[contenteditable="true"],[inert],[aria-hidden=true]');
  const find = css => [...document.querySelectorAll(css)].find(el=>allowed(el) && visible(el));
  // If both neighbour controls have been renamed, use only the application
  // header, with independent evidence of an active workspace and tabs.
  const header = () => {
    if (!find('main[data-app-shell-main-surface],main.main-surface,.thread-scroll-container') ||
        !(tab() || more() || newTab())) return null;
    return [...document.querySelectorAll('[data-app-shell-header-toolbar] button')].find(el=>
      el!==button && el.id!==key && visible(el) && allowed(el) && !el.closest('dialog,[role=dialog],[role=menu],[role=tablist]'));
  };
  const toolbarAnchor = () => find(selector) || find(backup) || header();
  const placement = el => el.matches(selector) ? 'tabs' : el.matches(backup) ? 'summary' : 'header';
  const tab = () => find('[role="tab"][aria-label="代理任务树"],[role="tab"][aria-label^="代理任务树 · "]') ||
    [...document.querySelectorAll('[role="tab"]')].find(t=>allowed(t) && visible(t) && /^代理任务树(?: · Codex)?$/.test(t.textContent.trim()));
  const more = () => find('button[aria-label="更多工具和快捷方式选项"],button[aria-label="More tools and shortcut options" i]');
  const newTab = () => find('button[aria-label="新标签页"]:not([role=tab]),button[aria-label="New tab" i]:not([role=tab])');
  const card = () => [...document.querySelectorAll('button:not([aria-label]):not([role=tab]),[role="menuitem"]')].find(b =>
    allowed(b) && visible(b) && b.textContent.trim() === '代理任务树');
  const menuItem = () => find('button[aria-label="代理任务树"]:not([role=tab]),[role="menuitem"][aria-label="代理任务树"]') || card();
  const button = document.createElement('button');
  button.id = key;
  button.type = 'button';
  let caption='';
  function describe(text = '打开代理任务树') {
    if(caption && text==='打开代理任务树')text+=' · '+caption;
    button.title = text;
    button.setAttribute('aria-label', text);
  }
  describe();
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('width','16'); svg.setAttribute('height','16');
  svg.setAttribute('aria-hidden','true');
  svg.style.cssText = 'display:block;flex:none;width:16px;height:16px;pointer-events:none';
  const path = document.createElementNS(svg.namespaceURI,'path');
  path.setAttribute('d','M12 8v4M5 16v-2q0-2 2-2h10q2 0 2 2v2M9 2h6v6H9zM2 16h6v6H2zM16 16h6v6h-6z');
  path.setAttribute('stroke','currentColor'); path.setAttribute('stroke-width','1.8');
  path.setAttribute('fill','none'); path.setAttribute('stroke-linejoin','round');
  svg.append(path);
  const dot=document.createElementNS(svg.namespaceURI,'circle');
  for(const [name,value] of Object.entries({cx:'19',cy:'5',r:'4.8',stroke:'#24272e','stroke-width':'1.7'}))
    dot.setAttribute(name,value);
  button.append(svg);
  // Inherit the native toolbar height while keeping a square, icon-only target.
  button.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;flex:none;box-sizing:border-box;width:auto;aspect-ratio:1;min-width:24px;min-height:24px;max-width:32px;max-height:32px;padding:0!important;app-region:no-drag;cursor:pointer';
  const normalStyle=button.style.cssText;
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  let disposed = false;
  let selected='',focusPending,focusObserver;
  const activeRow='[data-app-action-sidebar-thread-row][data-app-action-sidebar-thread-host-id="local"][data-app-action-sidebar-thread-active="true"]';
  function focusId(){
    if(disposed || document.hidden || !button.isConnected || !visible(button))return '';
    const choices=new Set();
    for(const row of document.querySelectorAll(activeRow)){
      if(!row.closest('[data-sidebar-archive-list]') || row.closest('.thread-scroll-container,[inert],[aria-hidden=true]')) continue;
      const value=(row.dataset.sidebarArchiveThreadId || row.dataset.appActionSidebarThreadId || '').replace(/^local:/,'');
      if(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(value))choices.add(value);
    }
    return choices.size===1?[...choices][0]:'';
  }
  function clearSignal(){
    dot.remove();caption='';delete button.dataset.signal;
    if(!button.disabled)describe();
  }
  function signalFocus(){
    if(!focusObserver)return;
    const next=focusId();
    if(next!==selected){selected=next;clearSignal();}
    if(focusPending && (disposed || focusPending.before!==next)){
      const pending=focusPending;
      focusPending=null;
      pending.resolve(disposed?null:next);
    }
  }
  function waitForFocus(before){
    if(disposed)return null;
    if(!focusObserver){
      focusObserver=new MutationObserver(records=>{
        if(records.some(r=>r.type==='attributes' ||
            (!r.target.closest?.('.thread-scroll-container,[data-turn-key]') &&
             [...r.addedNodes,...r.removedNodes].some(n=>n.nodeType===1 &&
               (n.matches(activeRow) || n.querySelector(activeRow))))))signalFocus();
      });
      focusObserver.observe(document.body,{subtree:true,childList:true,attributes:true,
        attributeFilter:['data-app-action-sidebar-thread-active','data-app-action-sidebar-thread-id','data-sidebar-archive-thread-id']});
    }
    signalFocus();
    if(before!==selected)return selected;
    if(!focusPending){
      const entry={before};
      entry.promise=new Promise(resolve=>{entry.resolve=resolve;});
      focusPending=entry;
    }
    return focusPending.promise;
  }
  function setSignal(focus,tone,count){
    signalFocus();
    if(!focus || focus!==selected)return;
    const styles={waiting:['#ffbc60','待处理'],error:['#ff727d','失败'],running:['#40d5ce','运行中'],done:['#7daaff','刚完成']};
    if(!Object.hasOwn(styles,tone) || !Number.isInteger(count) || count<1 || count>255)return clearSignal();
    const [color,label]=styles[tone];
    caption=count+' 个子代理'+label;
    if(!button.disabled)describe();
    dot.setAttribute('fill',color);
    if(!dot.isConnected)svg.append(dot);
    button.dataset.signal=tone;
  }
  async function wait(read, timeout = 2600, current = () => true) {
    const end = Date.now() + timeout;
    while (!disposed && current() && Date.now() < end) {
      const value = read();
      if (value) return value;
      await delay(80);
    }
    return null;
  }
  function viewGuard() {
    // In-place sign-out may replace the main surface without a navigation.
    // Do not continue clicks from an earlier account in the replacement view.
    const surface = document.querySelector('main[data-app-shell-main-surface],main.main-surface') || document.body;
    const path = location.pathname, hash = location.hash;
    return () => !disposed && !document.hidden && surface.isConnected && button.isConnected &&
      location.pathname === path && location.hash === hash && visible(button);
  }
  function failedTreeTab() {
    const active = tab();
    if (!active?.matches('[aria-selected=true]')) return false;
    const panel = document.getElementById(active.getAttribute('aria-controls') || '');
    // Only the host's visible task-tree error. Never inspect a chat turn or
    // trigger Retry, which would re-use the failed document's original URI.
    for (const retry of (panel || document).querySelectorAll('button')) {
      if (!allowed(retry) || retry.closest('.thread-scroll-container,dialog,[role=dialog]') ||
          !/^(重试|Retry)$/i.test(retry.textContent.trim()) || !visible(retry)) continue;
      let box = retry.parentElement;
      for (let i=0; box && i<5 && box !== document.body; i++,box=box.parentElement) {
        if (box.matches('main,[data-app-shell-main-surface]') || box.childElementCount > 8) break;
        const text = box.textContent.replace(/\s+/g,'');
        if (/^(?:未能显示代理任务树(?:·Codex)?重试|(?:Couldnotdisplay|Couldn'tdisplay)代理任务树(?:·Codex)?Retry)$/i.test(text)) return true;
        if (box===panel || text.length > 90) break;
      }
    }
    return false;
  }
  async function openTree(current = viewGuard()) {
    if (!current()) return;
    const toggle = find(selector);
    if (toggle?.getAttribute('aria-pressed') === 'false' || /^(显示标签页|Show tabs)$/i.test(toggle?.getAttribute('aria-label'))) toggle.click();
    await delay(260);
    const entry = await wait(() => tab() || menuItem() || more() || newTab(), 2600, current);
    if (!current()) return;
    if (!entry) throw Error();
    if (tab()) {
      if (tab().getAttribute('aria-selected') !== 'true') tab().click();
      return;
    }
    if (!more() && !menuItem()) {
      newTab()?.click();
      if (!await wait(() => more() || menuItem(), 2600, current)) {
        if (!current()) return;
        throw Error();
      }
    }
    let tile = await wait(menuItem, 420, current);
    if (!current()) return;
    if (!tile) {
      const menu = more();
      if (menu?.getAttribute('data-state') !== 'open') menu?.click();
      const item = await wait(menuItem, 4500, current);
      if (!current()) return;
      if (!item) throw Error();
      const pin = find('button[aria-label="置顶 代理任务树"],button[aria-label="Pin 代理任务树"]');
      if (pin && !pin.disabled) {
        pin.click();
        await delay(170);
      }
      if (visible(item)) tile = item;
      else tile = await wait(menuItem, 2600, current);
    }
    if (!current()) return;
    if (!tile) throw Error();
    tile.click();
    if (!await wait(tab, 3500, current) && current()) throw Error();
  }
  button.onclick = async event => {
    if (button.disabled) return;
    button.disabled = true;
    try {
      const current = viewGuard();
      await openTree(current);
      if (event.isTrusted && current() && failedTreeTab()) {
        describe('正在重新连接代理任务树');
        if (!await window[key].refreshPanel() && current()) throw Error();
      }
    }
    catch {
      describe('请检查「更多工具」里的代理任务树是否可用，然后重试');
      await delay(2400);
    } finally {
      describe();
      button.disabled = false;
    }
  };
  // Watch only the toolbar's ancestors once attached. Streaming chat updates
  // occur in sibling subtrees and do not trigger a document-wide rescan.
  // Re-use the existing toolbar observer for state changes. A disconnected
  // watcher can rejoin the same pending change instead of starting a poller.
  let change;
  const isShown = () => !disposed && button.isConnected && visible(button);
  function signalVisibility() {
    signalFocus();
    if (!change || (!disposed && change.wasShown === isShown())) return;
    const pending = change;
    change = null;
    pending.resolve(disposed ? null : isShown());
  }
  function waitForChange(wasShown) {
    signalVisibility();
    if (disposed) return null;
    if (wasShown !== isShown()) return isShown();
    if (!change) {
      const pending = {wasShown};
      pending.promise = new Promise(resolve => { pending.resolve = resolve; });
      change = pending;
    }
    return change.promise;
  }
  function repair() {
    syncAnchor();
    signalVisibility();
  }
  function syncAnchor() {
    if (disposed) return;
    const intact=anchor?.isConnected && button.isConnected && button.nextElementSibling===anchor &&
      button.dataset.placement===placement(anchor) && anchor.className===button.className &&
      button.style.cssText===normalStyle && !button.hidden && !button.hasAttribute('aria-hidden') &&
      button.id===key && button.firstChild===svg && button.childNodes.length===1 &&
      !button.hasAttribute('inert') && anchor.parentElement?.querySelectorAll('#'+key).length===1;
    if (intact && anchor.matches(selector) && visible(anchor) && allowed(anchor)) return;
    const next = toolbarAnchor();
    if (anchor !== next || (next && !intact)) mount(next);
  }
  const possible = selector+',button[data-thread-summary-panel-toggle],[data-app-shell-header-toolbar],'+
    '[data-app-shell-header-toolbar] button,[role=tab],button[aria-label="新标签页"],button[aria-label="New tab" i],'+
    'button[aria-label="更多工具和快捷方式选项"],button[aria-label="More tools and shortcut options" i]';
  const observer = new MutationObserver(records => {
    if (anchor) {
      // A framework can clone the old subtree into a new toolbar before
      // discarding it. Deduplicate the launcher without touching other UI.
      if (records.some(r=>r.type==='childList' && [...r.addedNodes].some(n=>
          n!==button && n.nodeType===1 && (n.id===key || n.querySelector('#'+key))))) {
        mount();
        signalVisibility();
        return;
      }
      return repair();
    }
    // Ignore unrelated mutations such as streamed text while a toolbar is absent.
    if (records.some(r => r.type === 'attributes' || [...r.addedNodes].some(n =>
        n.nodeType === 1 && (n.matches(possible) || n.querySelector(possible))))) {
      mount();
      signalVisibility();
    }
  });
  const attributes = ['aria-label','hidden','aria-hidden','inert','class','style','data-app-shell-workspace-layout-toggle','data-thread-summary-panel-toggle','data-app-shell-header-toolbar'];
  const visibilityChanged = () => { if (!document.hidden) repair(); else signalFocus(); };
  const resized = new ResizeObserver(repair);
  let anchor;
  function mount(next = toolbarAnchor()) {
    observer.disconnect();
    resized.disconnect();
    if (disposed) return;
    for (const copy of document.querySelectorAll('#' + key)) {
      if (copy !== button) copy.remove();
    }
    anchor = next;
    if (!anchor) {
      button.remove();
      // No toolbar yet. Wait for account sign-in or later shell construction.
      observer.observe(document, {childList:true, subtree:true, attributes:true,
        attributeFilter:['aria-label','hidden','aria-hidden','inert','data-app-shell-header-toolbar','data-app-shell-workspace-layout-toggle','data-thread-summary-panel-toggle']});
      for (const candidate of document.querySelectorAll(possible)) {
        if (!allowed(candidate)) continue;
        resized.observe(candidate);
        for (let el=candidate;el;el=el.parentElement) {
          observer.observe(el,{attributes:true,attributeFilter:attributes});
        }
      }
      return;
    }
    button.id=key;
    button.removeAttribute('hidden');
    button.removeAttribute('aria-hidden');
    button.removeAttribute('inert');
    button.style.cssText=normalStyle;
    if (button.firstChild!==svg || button.childNodes.length!==1) button.replaceChildren(svg);
    button.className = anchor.className;
    button.dataset.placement = placement(anchor);
    anchor.before(button);
    resized.observe(anchor);
    resized.observe(button);
    observer.observe(button, {childList:true,attributes:true,attributeFilter:['id','hidden','aria-hidden','inert','style','class','data-placement']});
    observer.observe(anchor, {attributes:true,attributeFilter:attributes});
    for (let el = anchor.parentElement; el; el = el.parentElement) {
      const isToolbar = el.matches('[data-app-shell-header-toolbar],[role="toolbar"],header');
      observer.observe(el, {childList:true, subtree:isToolbar, attributes:true,
        attributeFilter: isToolbar ? attributes : ['hidden','aria-hidden','inert','class','style']});
    }
    observer.observe(document,{childList:true});
  }
  document.addEventListener('visibilitychange', visibilityChanged);
  window.addEventListener('pageshow', repair);
  window.addEventListener('focus', repair);
  window[key] = {
    version:9,
    waitForFocus,setSignal,
    repair, isShown, waitForChange,
    async refreshPanel() {
      const current = viewGuard();
      const choices = [...document.querySelectorAll('button[aria-label]')].filter(el =>
        /^(?:关闭代理任务树(?:·Codex)?标签页|Close代理任务树(?:·Codex)?tab)$/i.test(
          el.getAttribute('aria-label').replace(/\s+/g,'')) && allowed(el) && visible(el) && !el.disabled);
      if (choices.length!==1 || !tab()?.matches('[aria-selected=true]') || !current()) return false;
      const [close] = choices;
      close.click();
      if (!await wait(() => !tab(),2600,current)) return false;
      await delay(360);
      if (!current()) return false;
      await openTree(current);
      return current() && !!tab();
    },
    dispose() {
      disposed = true;
      signalVisibility();
      focusObserver?.disconnect();
      observer.disconnect();
      resized.disconnect();
      document.removeEventListener('visibilitychange', visibilityChanged);
      window.removeEventListener('pageshow', repair);
      window.removeEventListener('focus', repair);
      button.remove();
    }
  };
  mount();
  return button.isConnected;
}

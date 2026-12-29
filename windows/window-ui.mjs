import {installTreeButton} from './tree-button.mjs';

// Only the Codex app shell may be decorated. A login screen can stay open
// indefinitely while the user switches accounts in the same app document.
const shellSelector = '.thread-scroll-container,main.main-surface,main[data-app-shell-main-surface],[data-app-shell-workspace-layout-toggle],[data-composer-surface-variant],.composer-surface-chrome,[data-app-shell-header-toolbar] [data-thread-summary-panel-toggle],[role="toolbar"] [data-thread-summary-panel-toggle]';
export function waitForWindowShell() {
  return `(async () => {
    if (location.protocol !== 'app:' || window !== top) return false;
    const key = 'codex-local-tree-waiting';
    const ready = () => !!document.body && !!document.querySelector(${JSON.stringify(shellSelector)});
    if (ready()) return true;
    if (!window[key]) window[key] = new Promise(resolve => {
      const observer = new MutationObserver(() => {
        if (!ready()) return;
        observer.disconnect();
        delete window[key];
        resolve(true);
      });
      observer.observe(document, {childList:true, subtree:true, attributes:true,
        attributeFilter:['data-app-shell-main-surface','data-app-shell-workspace-layout-toggle',
          'data-thread-summary-panel-toggle','data-app-shell-header-toolbar','data-composer-surface-variant']});
    });
    return await window[key];
  })()`;
}
export function waitForTreeButtonChange(wasShown) {
  return `(async () => {
    if (location.protocol !== 'app:' || window !== top) return null;
    const controller = window['codex-local-tree-launcher'];
    return await controller?.waitForChange?.(${Boolean(wasShown)}) ?? null;
  })()`;
}
export function buildWindowExpression(mode, {ensure = false} = {}) {
  const inspectOnly = mode === 'Status';
  return `(async () => {
  if (location.protocol !== 'app:' || window !== top) return null;
  if (!document.body || !document.querySelector(${JSON.stringify(shellSelector)}))
    return {status:'waiting-for-shell',waitingForShell:true,treeButton:false};
  if (${inspectOnly}) {
    const displayed = el => !!el?.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
    const buttons = [...document.querySelectorAll('#codex-local-tree-launcher')];
    const shown = buttons.find(displayed);
    const icon = shown?.querySelector(':scope > svg');
    const box = shown?.getBoundingClientRect();
    const tab = [...document.querySelectorAll('[role=tab]')].find(el =>
      displayed(el) && /^代理任务树(?: · |$)/.test(el.getAttribute('aria-label') || el.textContent.trim()));
    return {status:'inspected', treeButton:!!shown, instances:buttons.length,
      controller:!!window['codex-local-tree-launcher'], version:window['codex-local-tree-launcher']?.version || 1, layout:!!document.getElementById('codex-local-transcript-width'),
      signal:shown?.dataset.signal || null, placement:shown?.dataset.placement || null,
      toolbar:[...document.querySelectorAll('[data-app-shell-workspace-layout-toggle="main"],[data-app-shell-header-toolbar],[role="toolbar"] [data-thread-summary-panel-toggle]')].some(displayed),
      selected:tab?.getAttribute('aria-selected') === 'true', tab:!!tab, visible:!document.hidden,
      buttonWidth:Math.round(box?.width || 0), buttonHeight:Math.round(box?.height || 0),
      neighborHeight:Math.round(shown?.nextElementSibling?.getBoundingClientRect().height || 0),
      iconOnly:!!icon && displayed(icon) && shown.childNodes.length===1 && !shown.textContent.trim(),
      labelled:!!shown?.title && shown.getAttribute('aria-label')===shown.title,
      iconWidth:Math.round(icon?.getBoundingClientRect().width || 0),
      threadView:!!document.querySelector('.thread-scroll-container [data-turn-key]')};
  }
  const upgrade = ${ensure} && !!window['codex-local-tree-launcher'];
  if (upgrade && window['codex-local-tree-launcher'].version === 9) {
    window['codex-local-tree-launcher'].repair();
    const treeButton = window['codex-local-tree-launcher'].isShown();
    return {status:'installed',treeButton,waitingForToolbar:!treeButton};
  }
  const layout = {status:'toolbar'};
  {
    try { layout.treeButton = (${installTreeButton.toString()})(); }
    catch { layout.treeButton = false; }
    const visibleButton = () => !!window['codex-local-tree-launcher']?.isShown?.();
    if (!${ensure} && !visibleButton() && window['codex-local-tree-launcher']) {
      const controller = window['codex-local-tree-launcher'];
      if (controller.waitForChange) await new Promise(done => {
        const timer = setTimeout(done, 9500);
        Promise.resolve(controller.waitForChange(false)).then(() => { clearTimeout(timer); done(); });
      });
    }
    layout.treeButton = visibleButton();
    if (!layout.treeButton && window['codex-local-tree-launcher']) layout.waitingForToolbar = true;
    if (${mode === 'RefreshPanel'} && layout.treeButton) {
      try { layout.refreshed = await window['codex-local-tree-launcher'].refreshPanel(); }
      catch { layout.refreshed = false; }
    }
  }
  return layout;
})()`;
}

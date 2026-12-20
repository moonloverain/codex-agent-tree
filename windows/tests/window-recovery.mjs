// Regression tests for Modern Standby, transient host loss, and closing the app.
// No desktop login, network or account data required.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {setTimeout as delay} from 'node:timers/promises';
import {maintainWindows,followWindows} from '../window-watch.mjs';
const waitFor=async fn=>{
  for(let i=0;i<180;i++){if(fn())return;await delay(5);}
  assert.fail('Timed out waiting for a lifecycle event');
};
function setup(t, opts={}) {
  const saved=[], sessions=[];
  let alive=true, origin=true, checks=0, unavailable=0;
  const watcher=maintainWindows({port:41800, browserId:'first', ownerPid:1, delays:[2,5,10],
    save:s=>saved.push(s),
    exists:id=>id===1 && alive,
    matches:async (p,id)=>{
      assert.equal(p,41800);
      assert.equal(id,'first');
      checks++;
      if(unavailable>0) {unavailable--;throw Error('Standby');}
      return origin;
    },
    follow:options=>{
      const session={emit:stage=>options.save({stage,restored:1,attached:stage==='listening'?1:0}),
        stop(){this.emit('closed');}};
      sessions.push(session);
      session.emit('listening');
      return session;
    },...opts});
  t.after(()=>watcher.stop());
  return {watcher,sessions,saved,last:()=>saved.at(-1),checks:()=>checks,
    down:n=>unavailable=n, close:()=>alive=false, replace:()=>origin=false};
}
test('sleep error and subsequent close recover once even after prolonged loss',async t=>{
  const q=setup(t);
  await waitFor(()=>q.last()?.stage==='listening');
  q.down(12);
  q.sessions[0].emit('unavailable');
  q.sessions[0].emit('closed');
  await waitFor(()=>q.sessions.length===2);
  assert.equal(q.last().reconnects,1);
  assert.equal(q.last().restored,2);
  assert.equal(q.last().attempt,0);
  assert.equal(q.checks(),14);
  assert.equal(q.saved.filter(s=>s.stage==='reconnecting').length,13);
  q.sessions[0].emit('instance-changed');
  await delay(35);
  assert.equal(q.checks(),14);
  assert.equal(q.last().stage,'listening');
});
test('clean transport close and repeated standby cycles reconnect without extra workers',async t=>{
  const q=setup(t);
  await waitFor(()=>q.sessions.length>0);
  for(let i=0;i<5;i++){
    q.sessions[i].emit(i%2?'unavailable':'closed');
    await waitFor(()=>q.sessions.length===i+2);
  }
  assert.equal(q.last().reconnects,5);
  q.close();
  q.sessions.at(-1).emit('closed');
  assert.equal(q.last().stage,'closed');
  await delay(25);assert.equal(q.sessions.length,6);
});
test('exiting while disconnected cancels retries',async t=>{
  const q=setup(t);
  await waitFor(()=>q.sessions.length>0);
  q.down(200);
  q.sessions[0].emit('unavailable');
  await waitFor(()=>q.last().attempt>=2);
  q.close();
  await waitFor(()=>q.last().stage==='closed');
  assert.equal(q.sessions.length,1);
});
test('port reused by a new browser fails closed',async t=>{
  const q=setup(t);
  await waitFor(()=>q.sessions.length>0);
  q.replace();
  q.sessions[0].emit('closed');
  await waitFor(()=>q.last().stage==='instance-changed');
  await delay(25);
  assert.equal(q.sessions.length,1);
});
test('stop while verifying identity never creates a later connection',async t=>{
  let resume;
  const q=setup(t,{matches:()=>new Promise(ok=>resume=ok)});
  q.watcher.stop();
  resume(true);
  await delay(15);
  assert.equal(q.last().stage,'closed');
  assert.equal(q.sessions.length,0);
});
test('actual transport error rediscovery reattaches a replacement window',async t=>{
  let epoch=0;
  const connections=[];
  const fake=url=>{
    const root=url.includes('/browser/');
    const s={readyState:1,close(){if(s.readyState===3)return;s.readyState=3;s.onclose?.();},
      respond(m){s.onmessage({data:JSON.stringify(m)});},
      send(raw){
        const req=JSON.parse(raw);
        if(req.method==='Target.setDiscoverTargets'){
          epoch++;
          s.respond({method:'Target.targetCreated',params:{targetInfo:{type:'page',targetId:'desk-'+epoch,url:'app://desktop'}}});
          s.respond({id:req.id,result:{}});
        }
        if(req.method==='Runtime.evaluate' && !req.params.expression.includes('controller?.waitForChange')){
          s.respond({id:req.id,result:{result:{value:{status:'toolbar',treeButton:true}}}});
        }
      }};
    connections.push({root,s});
    queueMicrotask(()=>s.onopen());
    return s;
  };
  const q=setup(t,{follow:o=>followWindows({...o,socket:fake,verifyTarget:async()=>true})});
  await waitFor(()=>q.last()?.attached===1);
  q.down(3);
  connections[0].s.onerror();
  await waitFor(()=>q.last()?.attached===1 && q.last()?.reconnects===1);
  assert.equal(epoch,2);
  assert.equal(q.last().restored,2);
  assert.equal(connections.filter(c=>c.s.readyState===1).length,2);
  connections[2].s.respond({method:'Target.targetCrashed',params:{targetId:'desk-2'}});
  await waitFor(()=>q.last()?.attached===1 && q.last()?.reconnects===2);
  assert.equal(epoch,3);
  q.close();
  connections[4].s.close();
  assert.equal(q.last().stage,'closed');
  assert.ok(connections.every(c=>c.s.readyState===3));
});
test('invalid app owner is rejected',()=>{
  assert.throws(()=>maintainWindows({port:45352,browserId:'local',ownerPid:0}));
});

// Aggregated status for one active local thread. No chat text, tool arguments,
// command results or file names are requested or sent to the renderer.
import {watch} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
const home=process.env.CODEX_SQLITE_HOME || process.env.CODEX_HOME || join(homedir(),'.codex');
const id=/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
const stateFile='state_5.sqlite', historyFile='thread_history_1.sqlite';
const recentMs=120000;
export function summarizeTree(state,history,focus,now=Date.now()) {
  const empty={tone:'',count:0,expires:0};
  if(!id.test(focus))return empty;
  const native=state.prepare("SELECT e.child_thread_id AS child FROM thread_spawn_edges e JOIN threads t ON t.id=e.child_thread_id WHERE e.parent_thread_id=? AND e.status='open' AND t.archived=0 LIMIT 256");
  const local=state.prepare("SELECT a.thread_id AS child,substr(a.payload,1,513) AS binding FROM thread_attachments a JOIN threads t ON t.id=a.thread_id "+
    "WHERE a.identity_key=? AND a.attachment_type='local.agent-tree.child.v1' AND t.thread_source='agent_tree_child' AND t.archived=0 "+
    "AND NOT EXISTS(SELECT 1 FROM thread_spawn_edges e WHERE e.child_thread_id=a.thread_id) "+
    "AND (SELECT count(*) FROM thread_attachments b WHERE b.thread_id=a.thread_id AND b.attachment_type=a.attachment_type)=1 LIMIT 256");
  const latest=history.prepare("SELECT status,completed_at FROM thread_turns WHERE thread_id=? ORDER BY rollout_ordinal DESC LIMIT 1");
  const queue=new Set([focus]), counts={waiting:0,error:0,running:0,done:0};
  let expires=0;
  for(const parent of queue){
    for(const row of [...native.all(parent),...local.all(parent)]){
      if(queue.size>=256)break;
      const child=row.child;
      if(!id.test(child) || queue.has(child))continue;
      if('binding' in row){
        try{
          if(typeof row.binding!=='string'||row.binding.length>512)continue;
          const b=JSON.parse(row.binding);
          if(b?.version!==1 || b.parentId!==parent || b.childId!==child ||
              !id.test(b.requestId) || Object.keys(b).length!==4)continue;
        }catch{continue;}
      }
      queue.add(child);
      const turn=latest.get(child);
      const status=turn?.status?.toLowerCase();
      if((!turn && 'binding' in row) || status==='waitingforinput')counts.waiting++;
      else if(['failed','error','errored'].includes(status))counts.error++;
      else if(['inprogress','running','started'].includes(status))counts.running++;
      else if(['completed','done','complete'].includes(status)){
        const at=Number(turn.completed_at)*(turn.completed_at<1e11?1000:1);
        if(at>0 && at<=now && now-at<recentMs){
          counts.done++;
          expires=Math.min(expires||Infinity,at+recentMs);
        }
      }
    }
    if(queue.size>=256)break;
  }
  const tone=Object.keys(counts).find(k=>counts[k]);
  return tone?{tone,count:counts[tone],expires:tone==='done'?expires:0}:empty;
}

// Reuse the existing per-window worker. Coalesce Windows WAL notifications,
// including writes to the same file. Only read metadata after an actual change.
export function watchTreeSignal(publish,base=home){
  let watcher,timer,expiry,guard,last='',closed=false;
  const handles=new Map(),windows=new Map();
  function release(){
    clearInterval(guard);guard=null;
    for(const h of handles.values())try{h.db.close();}catch{}
    handles.clear();
  }
  function open(name){
    if(!handles.has(name)){
      const {DatabaseSync}=process.getBuiltinModule('node:sqlite');
      const db=new DatabaseSync(join(base,name),{readOnly:true,allowExtension:false,timeout:50});
      const version=db.prepare('PRAGMA data_version');
      handles.set(name,{db,version,seen:version.get().data_version});
    }
    return handles.get(name).db;
  }
  function changed(){
    let dirty=handles.size!==2;
    for(const h of handles.values()){
      const current=h.version.get().data_version;
      if(current!==h.seen)dirty=true;
      h.seen=current;
    }
    return dirty;
  }
  function update(force=false){
    if(closed)return;
    clearTimeout(timer);timer=null;
    if(!windows.size){
      watcher?.close();watcher=null;
      clearTimeout(expiry);release();last='';return;
    }
    if(!watcher)try{
      watcher=watch(base,{persistent:false},(event,file)=>{
        if(!/^(state_5|thread_history_1)\.sqlite(-wal)?$/i.test(file||''))return;
        if(event==='rename' && handles.has(file))release();
        if(!timer)timer=setTimeout(update,1500);
      });
      watcher.on('error',()=>{watcher?.close();watcher=null;});
    }catch{}
    let next=0;
    const values=[];
    try{
      if(!changed() && !force)return;
      for(const [key,focus] of windows){
        const {tone,count,expires}=summarizeTree(open(stateFile),open(historyFile),focus);
        values.push([key,focus,tone,count]);
        if(expires)next=Math.min(next||Infinity,expires);
      }
    }catch{
      release();values.length=0;
      for(const [key,focus] of windows)values.push([key,focus,'',0]);
    }
    clearTimeout(expiry);
    if(next)expiry=setTimeout(()=>update(true),Math.max(1,next-Date.now()+20));
    // Changes to an existing WAL page may lack a directory notification.
    // Only check the data version while a local thread is visible.
    if(!guard){guard=setInterval(()=>{if(!timer)update();},4500);guard.unref?.();}
    const signature=JSON.stringify(values);
    if(signature!==last || force){
      last=signature;
      for(const value of values)publish(...value);
    }
  }
  return {
    select(key,focus){
      if(closed)return;
      if(id.test(focus))windows.set(key,focus);else windows.delete(key);
      update(true);
    },
    close(){windows.clear();update();closed=true;}
  };
}

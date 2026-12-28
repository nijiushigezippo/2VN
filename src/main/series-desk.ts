import fs from 'node:fs/promises';
import { isProjectPath, isBundlePath } from '../shared/project-files';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {readSeriesThumb} from './project-bundle';
import {dispatchStorage} from './storage-bridge';
import {listRecentProjects,reorderSeries} from './recent-projects';
import type {SeriesRequest,SeriesResponse,SeriesConflict} from '../shared/series-library';
import type {WorkSnapshots} from './work-snapshots';
import type {SeriesDiskJob} from './series-storage';
import type {RecentProject} from '../shared/bookshelf';

const record=z.object({
  token:z.string().uuid(),pending:z.boolean(),
  items:z.array(z.object({id:z.string().regex(/^[a-f0-9]{32}$/),key:z.string().regex(/^[a-f0-9]{64}$/),
    original:z.string(),old:z.string(),next:z.string(),checkpoint:z.string().optional(),
    snapshot:z.object({old:z.string(),next:z.string()}).optional()}))
});
type Journal=z.infer<typeof record>;
const version=async(file:string)=>{
  const stat=await fs.lstat(file,{bigint:true});
  if(!stat.isFile())throw Error('项目不是常规文件。');
  return [stat.dev,stat.ino,stat.size,stat.mtimeNs].join('.');
};
const discard=(file:string)=>fs.unlink(file).catch(()=>{});
async function saveLog(file:string,data:Journal){
  await fs.mkdir(path.dirname(file),{recursive:true});
  const temp=file+'.'+randomUUID();
  try{
    await fs.writeFile(temp,JSON.stringify(data),{flag:'wx'});
    await fs.rename(temp,file);
  }finally{await discard(temp);}
}
async function loadLog(file:string){
  try{return record.parse(JSON.parse(await fs.readFile(file,'utf8')));}
  catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
}
const stage=(file:string,token:string)=>file+'.'+token+'.staging';
const backup=(file:string,token:string)=>file+'.'+token+'.inkbak';
// updatedAt alone cannot detect a second save within the same millisecond.
// The two atomic files commit the content-addressed snapshot directory.
async function snapshotState(dir:string){
  const stat=await fs.lstat(dir).catch(e=>{if(e.code!=='ENOENT')throw e;});
  if(!stat)return;
  if(!stat.isDirectory())throw Error('本地恢复点目录异常。');
  const summary=path.join(dir,'summary.json');
  const revision=await version(summary)+'/'+await version(path.join(dir,'project.json'));
  const {updatedAt}=JSON.parse(await fs.readFile(summary,'utf8'));
  if(typeof updatedAt!=='string')throw Error('本地恢复点缺少更新时间。');
  return {revision,updatedAt};
}
async function discardSnapshot(dir:string){
  // Only remove temporary directories created for a specific transaction.
  if(!/^[a-f0-9]{64}\.[0-9a-f-]{36}\.(staging|inkbak)$/.test(path.basename(dir)))return;
  if(!(await fs.lstat(dir).catch(()=>null))?.isDirectory())return;
  const files=await fs.readdir(dir);
  for(const file of files)if(/^(?:[a-f0-9]{64}|project\.json|summary\.json)$/.test(file))
    await discard(path.join(dir,file));
  await fs.rmdir(dir).catch(()=>{});
}
let writing=false;
// On devices without hard links rollback restores a copy with a new file ID.
// The still-open editor can retry only against that exact restored version.
const retries=new Map<string,{editor:string;restored:string}>();
export function seriesWriting(){return writing;}
export async function seriesDesk(root:string,work:WorkSnapshots,request:Exclude<SeriesRequest,{op:'match'}>,
  progress:(note:string)=>void):Promise<SeriesResponse>{
  if(writing)throw Error('正在同步系列，请稍候。');
  const writes=request.op==='apply'||request.op==='undo'||request.op==='order';
  if(writes)writing=true;
  try{
    const {series}=request;
    if(request.op==='order'){await reorderSeries(series,request.ids);return {};}
    const log=path.join(root,'series-undo',series+'.json');
    const members=(await listRecentProjects()).filter(b=>b.series?.id===series);
    const select=(id:string)=>{
      const b=members.find(b=>b.id===id);
      if(!b?.recoveryKey || !isProjectPath(b.filePath))throw Error('系列成员已变化，请重新打开相关作品。');
      return {...b,recoveryKey:b.recoveryKey};
    };
    async function inspect(id:string,expected?:string):Promise<SeriesDiskJob>{
      const b=select(id);
      const stamp=await version(b.filePath);
      const retry=retries.get(b.filePath);
      if(expected!==undefined && expected!==stamp && !(retry?.editor===expected && retry.restored===stamp))
        throw Error('《'+b.title+'》已修改，请刷新角色库后再试。');
      return {kind:'seriesDesk',id,file:b.filePath,stamp,series,key:b.recoveryKey};
    }
    if(request.op==='thumb'){
      const {file,key}=await inspect(request.ref.book,request.ref.stamp);
      if(!isBundlePath(file))return {};
      const bytes=await readSeriesThumb(file,series,key,request.ref.actor);
      return {bytes:bytes??undefined};
    }
    const prior=await loadLog(log);
    if(request.op==='index'||request.op==='detail'){
      const job=request.op==='index'?await inspect(request.book):await inspect(request.ref.book,request.ref.stamp);
      const result=await dispatchStorage({...job,actor:request.op==='detail'?request.ref.actor:undefined});
      await inspect(job.id,job.stamp);
      return {...result,undo:!!prior};
    }
    async function restore(journal:Journal){
      const restoreList:{book:RecentProject; next:string}[]=[];
      const snapshots:{dir:string;current:boolean}[]=[];
      for(const item of journal.items){
        const book=select(item.id);
        const stamp=await version(book.filePath);
        const dir=work.directory(item.key);
        const current=await snapshotState(dir);
        const changed=()=>Error('《'+book.title+'》之后有改动，已停止恢复。请在历史版本中单独恢复。');
        if(book.recoveryKey!==item.key)throw changed();
        if(item.snapshot){
          // A crash between the two directory renames leaves only the backup.
          if(current?.revision!==item.snapshot.old){
            if(current && current.revision!==item.snapshot.next)throw changed();
            if((await snapshotState(backup(dir,journal.token)))?.revision!==item.snapshot.old)
              throw Error('本地恢复点备份已变化，无法安全恢复。');
            snapshots.push({dir,current:!!current});
          }
        }else if((current?.updatedAt??'')>(item.checkpoint??''))throw changed();
        if(stamp===item.old || stamp===item.original)continue;
        if(stamp!==item.next)throw changed();
        const bak=backup(book.filePath,journal.token);
        if(await version(bak)!==item.old)throw Error('备份已变化，无法安全恢复。');
        restoreList.push({book,next:item.next});
      }
      for(const {dir,current} of snapshots){
        if(current)await fs.rename(dir,stage(dir,journal.token));
        await fs.rename(backup(dir,journal.token),dir);
      }
      for(const {book,next} of restoreList){
        if(await version(book.filePath)!==next)throw Error('作品发生变化，已停止恢复。');
        await fs.rename(backup(book.filePath,journal.token),book.filePath);
      }
      for(const item of journal.items){
        const file=select(item.id).filePath;
        await discard(stage(file,journal.token));
        await discard(backup(file,journal.token));
        if(item.snapshot)await discardSnapshot(stage(work.directory(item.key),journal.token));
      }
      await discard(log);
      return journal.items.map(i=>i.id);
    }
    if(request.op==='undo'){
      if(!prior)throw Error('没有可用的批量更新备份。');
      progress('正在恢复上一次更新前的文件…');
      return {changed:await work.withSeriesLock(prior.items.map(i=>i.key),()=>restore(prior)),undo:false};
    }
    if(prior?.pending)throw Error('上次批量更新未完成，请先恢复备份。');
    const changes=request.changes;
    const refs=changes.flatMap(c=>c.targets);
    const ids=[...new Set(refs.map(r=>r.book))];
    const stamps=new Map<string,string>();
    for(const ref of [...refs,...changes.map(c=>c.source)]){
      if(stamps.has(ref.book)&&stamps.get(ref.book)!==ref.stamp)throw Error('检测到多个版本，请刷新角色库。');
      stamps.set(ref.book,ref.stamp);
    }
    const keys=ids.map(id=>select(id).recoveryKey);
    if(new Set(keys).size!==keys.length)throw Error('多部作品共用同一恢复点，请先另存为独立作品。');
    const safety=await work.withSeriesLock([],async()=>{
      const states=new Map<string,Awaited<ReturnType<typeof snapshotState>>>();
      for(const id of stamps.keys()){
        const key=select(id).recoveryKey;
        states.set(key,await snapshotState(work.directory(key)));
      }
      return states;
    });
    const journal:Journal={token:randomUUID(),pending:true,items:[]};
    const shots:string[]=[];
    const conflicts:SeriesConflict[]=[];
    const temps:string[]=[];
    const stagedSnapshots:string[]=[];
    let published=false;
    try{
      for(const [id,stamp] of stamps)await inspect(id,stamp);
      for(const [i,id] of ids.entries()){
        const job=await inspect(id,stamps.get(id));
        const title=select(id).title;
        progress('正在核对作品与本地记录 '+(i+1)+' / '+ids.length+' · '+title);
        const file=stage(job.file,journal.token);
        const bak=backup(job.file,journal.token);
        const state=safety.get(job.key);
        const dir=work.directory(job.key);
        const checkpoint=state && {...state,root:path.dirname(dir),stage:stage(dir,journal.token)};
        if(checkpoint)stagedSnapshots.push(checkpoint.stage);
        temps.push(file,bak);
        const result=await dispatchStorage({...job,stage:file,checkpoint,confirmed:request.confirmed,
          position:select(id).position,changes:changes.filter(c=>c.targets.some(t=>t.book===id))})
          .catch(e=>{throw Error('《'+title+'》'+e.message);});
        if(result.conflicts?.length){conflicts.push(...result.conflicts);continue;}
        for(const shot of result.shots??[])shots.push('《'+title+'》'+shot);
        await inspect(id,job.stamp);
        // The original is never written in-place. A hard link retains the
        // original bytes until the next successful batch, even after restart.
        await fs.link(job.file,bak).catch(async()=>{await fs.copyFile(job.file,bak,fs.constants.COPYFILE_EXCL);});
        const snapshot=checkpoint && {old:checkpoint.revision,next:(await snapshotState(checkpoint.stage))!.revision};
        journal.items.push({id,key:job.key,original:job.stamp,old:await version(bak),next:await version(file),snapshot});
      }
      if(conflicts.length)return {conflicts};
      await work.withSeriesLock(keys,async()=>{
        for(const [id,stamp] of stamps){
          const job=await inspect(id,stamp);
          const current=await snapshotState(work.directory(job.key));
          if(safety.get(job.key)?.revision!==current?.revision)throw Error('本地记录刚刚更新，请重新确认。');
        }
        await saveLog(log,journal);
        published=true;
        try{
          for(const [i,item] of journal.items.entries()){
            const {file}=await inspect(item.id,item.original);
            progress('正在保存 '+(i+1)+' / '+ids.length+' · '+select(item.id).title);
            await fs.rename(stage(file,journal.token),file);
            if(item.snapshot){
              const dir=work.directory(item.key);
              await fs.rename(dir,backup(dir,journal.token));
              await fs.rename(stage(dir,journal.token),dir);
            }
          }
          await saveLog(log,{...journal,pending:false});
        }catch(e){
          await restore(journal);
          for(const item of journal.items){
            const file=select(item.id).filePath;
            if(item.old===item.original || await version(file)!==item.old)continue;
            retries.set(file,{editor:stamps.get(item.id)!,restored:item.old});
            const previous=prior?.items.find(row=>row.id===item.id && row.next===item.original);
            if(previous)previous.next=item.old;
          }
          if(prior)await saveLog(log,prior);
          throw e;
        }
        for(const id of ids)retries.delete(select(id).filePath);
      });
      if(prior)for(const row of prior.items){
        const book=members.find(b=>b.id===row.id);
        if(book)await discard(backup(book.filePath,prior.token));
        if(row.snapshot)await discardSnapshot(backup(work.directory(row.key),prior.token));
      }
      return {changed:ids,shots,undo:true};
    }finally{if(!published){
      await Promise.all(temps.map(discard));
      await Promise.all(stagedSnapshots.map(discardSnapshot));
    }}
  }finally{if(writes)writing=false;}
}

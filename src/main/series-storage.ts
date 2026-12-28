import fs from 'node:fs/promises';
import { readProjectBundle,writeProjectBundle } from './project-bundle';
import { snapshotKey, WorkSnapshots } from './work-snapshots';
import { isDeepStrictEqual } from 'node:util';
import { mapImages, registerImage, originalImage } from './media-store';
import { validateProject } from '../shared/project-utils';
import { actorKey,indexCast,type SeriesChange,type SeriesResponse,type SeriesConflict,type SeriesDecision } from '../shared/series-library';
import { artPrompt } from '../shared/art-workbench';
import { sameBook,sourceOffset } from '../shared/reading-progress';
import { storyVersion } from '../shared/story-entry';
import { changeCast } from '../shared/series-apply';
import { PROJECT_MAX_FILE_SIZE_BYTES } from '../shared/constants';
import { packBackgroundImages } from '../shared/background-storage';
import type { Character, Project, VisualAsset } from '../shared/schema';

export type SeriesDiskJob={
  kind:'seriesDesk'; file:string; id:string; key:string; series:string; stamp:string;
  actor?:string; stage?:string; changes?:SeriesChange[];
  checkpoint?:{root:string;stage:string;revision:string;updatedAt:string};
  confirmed?:SeriesDecision[]; position?:Project['readingProgress'];
};

const time=(value?:string|null)=>Date.parse(value??'')||0;
const promptOf=(c:Character)=>(c.artDraft??artPrompt(c)).trim();
// Both projects are hydrated in the same worker. Identical image bytes resolve
// to the same media URL, even if the two manifests assign different asset IDs.
// Legacy JSON and direct uploads may still contain inline data URLs.
const sameBytes=(a?:string,b?:string)=>a===b || !!a && !!b && registerImage(a)===registerImage(b);
const sameImage=(a?:VisualAsset|null,b?:VisualAsset|null)=>
  sameBytes(a?.dataUrl,b?.dataUrl) && sameBytes(a?.cutout?.dataUrl,b?.cutout?.dataUrl);

function findConflicts(job:SeriesDiskJob,saved:Project,local:Project){
  const revision=job.checkpoint!.revision;
  const conflicts:SeriesConflict[]=[];
  for(const change of job.changes!){
    for(const {book,actor} of change.targets){
      if(book!==job.id)continue;
      const a=saved.characters.find(c=>c.id===actor);
      const b=local.characters.find(c=>c.id===actor);
      if(!a || !b || a.name!==b.name || actorKey(saved,a)!==actorKey(local,b))
        throw Error('本地恢复点中的角色身份已变化，请先核对该作品。');
      const fields:string[]=[];
      if(change.mode==='look' && !sameImage(a.basePortrait,b.basePortrait) &&
        !sameImage(b.basePortrait,change.image))fields.push('立绘');
      if((change.mode==='look'||change.mode==='draft') && promptOf(b)!==change.prompt?.trim() &&
        (promptOf(a)!==promptOf(b)||artPrompt(a)!==artPrompt(b)))fields.push('提示词');
      if(change.aliases && change.source.book===book && !isDeepStrictEqual(a.resolvedAliases??[],b.resolvedAliases??[]) &&
        !isDeepStrictEqual(b.resolvedAliases??[],change.aliases))fields.push('别名');
      if(change.mode!=='draft' && !!a.independentLook!==!!b.independentLook &&
        !!b.independentLook!==(change.mode==='independent'))fields.push('独立造型');
      if(fields.length && !job.confirmed?.some(c=>c.book===book && c.actor===actor && c.revision===revision))
        conflicts.push({book,actor,revision,name:b.name,fields,prompt:promptOf(b),
          portrait:b.basePortrait??undefined,aliases:b.resolvedAliases});
    }
  }
  return conflicts;
}

// A preview project never becomes a save target. Strip every unrelated image
// before hydration, including personal photos, inherited snapshots and scenes.
function projection(data:Record<string,unknown>, actor?:string){
  const book=data as unknown as Project;
  const characters=book.characters.map(c=>{
    const selected=c.id===actor;
    return {...c,readingRole:undefined,referenceImages:undefined,expressionPortraits:undefined,
      posePortraits:undefined,basePortrait:selected?c.basePortrait:null,
      assetArchive:selected?c.assetArchive?.filter(h=>h.kind==='base'):[]};
  });
  return {...book,series:{...book.series,cast:[]},characters,
    scenes:book.scenes.map(s=>({...s,image:null,imageArchive:[]}))};
}
export async function readSeriesDisk(job:SeriesDiskJob):Promise<SeriesResponse>{
  const json=/\.json$/i.test(job.file);
  if(json && (await fs.stat(job.file)).size>PROJECT_MAX_FILE_SIZE_BYTES)throw Error('旧版项目过大，请先另存为单文件项目。');
  let manifest:Record<string,unknown>|undefined;
  const select=(raw:Record<string,unknown>)=>{
    manifest=raw;
    return projection(raw,job.actor);
  };
  const raw=json ? JSON.parse(await fs.readFile(job.file,'utf8')) as Record<string,unknown> : undefined;
  const data=raw ? (job.stage?raw:select(raw)) : await readProjectBundle(job.file,job.stage?undefined:select);
  let book=validateProject(data);
  if(book.series?.id!==job.series || snapshotKey(book)!==job.key)
    throw Error('作品已移动或被替换，请重新打开并保存。');
  if(job.actor){
    if(!book.characters.some(c=>c.id===job.actor))throw Error('找不到该角色。');
    return {project:mapImages(book,registerImage)};
  }
  if(!job.stage){
    // Stats use metadata, never a bundleRef masquerading as a live image URL.
    const prior=new Map((manifest as unknown as Project).characters.map(c=>[c.id,c]));
    const rows=indexCast(book,job.id,job.stamp);
    for(const row of rows){
      const asset=prior.get(row.actor)?.basePortrait;
      const m=asset?.meta;
      row.hasImage=!!asset;
      row.manual ||= !!asset && (!m || m.status!=='approved'||!!m.reveal||/^用户(导入|确认的已有)/.test(m.prompt));
      row.manual ||= !!prior.get(row.actor)?.readingRole;
    }
    return {rows};
  }
  const cp=job.checkpoint;
  const snapshots=cp && new WorkSnapshots(cp.root);
  const verified=new Set<string>();
  if(cp && snapshots){
    const local=await snapshots.load(job.key,verified);
    if(!sameBook(book,local) || local.updatedAt!==cp.updatedAt || !Number.isFinite(Date.parse(local.updatedAt)))
      throw Error('本地恢复点与作品不匹配或正在变化，请核对后重试。');
    const useLocal=time(local.updatedAt)>=time(book.updatedAt);
    if(useLocal){
      if(local.series?.id!==job.series)throw Error('本地恢复点的系列归属已改变，请核对该作品。');
      const conflicts=findConflicts(job,book,local);
      if(conflicts.length)return {conflicts};
    }
    // Apply just the selected edits on top of the latest work, retaining even
    // an older revision's bookmark when its own reading timestamp is newer.
    book=storyVersion(book,local,!useLocal);
  }
  const position=job.position;
  if(position && time(position.timestamp)>time(book.readingProgress.timestamp) &&
    book.novel.paragraphs[position.paragraphIdx] && sourceOffset({...book,readingProgress:position})===position.liveSourceStart &&
    (position.furthestSourceStart??0)<book.novel.fullText.length)book={...book,readingProgress:position};
  const changed=changeCast(book,job.id,job.changes!);
  const next=validateProject(changed.book);
  if(cp && snapshots)await snapshots.stageSeries(next,job.key,cp.stage,verified);
  if(json){
    const encoded=JSON.stringify(packBackgroundImages(mapImages(next,originalImage)),null,2);
    if(Buffer.byteLength(encoded)>PROJECT_MAX_FILE_SIZE_BYTES)throw Error('旧版 JSON 超出容量，请另存为 .2VN。');
    await fs.writeFile(job.stage,encoded,{flag:'wx'});
  }else await writeProjectBundle(job.stage,next);
  return {shots:changed.shots};
}

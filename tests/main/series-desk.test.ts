import {beforeEach,afterEach,expect,it,vi} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {approvedBaseProject,approvedScene,withCharacter,PNG_A,PNG_B,PNG_C} from '../helpers/visual-fixture';
import {rememberProject,rememberPosition,listRecentProjects} from '../../src/main/recent-projects';
import {seriesDesk} from '../../src/main/series-desk';
import {readProjectBundle,writeProjectBundle} from '../../src/main/project-bundle';
import {snapshotKey,WorkSnapshots} from '../../src/main/work-snapshots';
import {refOf,type SeriesRequest,type SeriesChange} from '../../src/shared/series-library';
import {type Project} from '../../src/shared/schema';

const {getPath}=vi.hoisted(()=>({getPath:vi.fn()}));
vi.mock('electron',()=>({app:{getPath}}));
vi.mock('../../src/main/storage-bridge',async()=>({
  dispatchStorage:async(job:import('../../src/main/series-storage').SeriesDiskJob)=>
    (await import('../../src/main/series-storage')).readSeriesDisk(job),
  storageEnabled:()=>false
}));

const series='84befb00-a2b7-4131-9eb8-1b29b9a1190f';
let root:string, work:WorkSnapshots, files:string[],before:Buffer[],change:SeriesChange;
const call=(request:Exclude<SeriesRequest,{op:'match'}>)=>seriesDesk(root,work,request,()=>{});
const apply=()=>call({op:'apply',series,changes:[change]});
const undo=()=>call({op:'undo',series});

beforeEach(async()=>{
  root=await fs.mkdtemp(path.join(os.tmpdir(),'series-desk-'));
  getPath.mockReturnValue(root);
  work=new WorkSnapshots(path.join(root,'work'));
  files=[path.join(root,'a.inkscene'),path.join(root,'b.inkscene')];
  for(const [i,file] of files.entries()){
    const p=approvedBaseProject();
    p.series={id:series,title:'小城',volume:i+1,cast:[]};
    await writeProjectBundle(file,p);
    await rememberProject(file,p);
  }
  const members=(await listRecentProjects()).reverse();
  const indexed=await Promise.all(members.map(m=>call({op:'index',series,book:m.id})));
  const [a,b]=indexed.map(d=>d.rows![0]);
  change={key:a.key,mode:'look',source:refOf(a),targets:[refOf(a),refOf(b)],image:{dataUrl:PNG_B},prompt:'年轻男子，深蓝色的外套，黑色的短发'};
  before=await Promise.all(files.map(f=>fs.readFile(f)));
});
afterEach(async()=>{
  vi.restoreAllMocks();
  await fs.rm(root,{recursive:true,force:true});
});
const read=async(i:number)=>await readProjectBundle(files[i]) as Project;
const later='2099-01-01T00:00:00.000Z';
it('accepts timestamp-only recovery points and restores both books and their snapshots together',async()=>{
  const books=await Promise.all([read(0),read(1)]);
  for(const p of books)await work.save({...p,updatedAt:later});
  expect((await apply()).changed).toHaveLength(2);
  for(const [i,p] of books.entries()){
    const saved=await read(i);
    expect(saved.characters[0].basePortrait?.dataUrl).toBe(PNG_B);
    const cp=await work.read(snapshotKey(p));
    expect(cp.updatedAt).toBe(saved.updatedAt);
    expect(cp.characters[0].basePortrait?.dataUrl).toBe(PNG_B);
  }
  await undo();
  for(const [i,p] of books.entries()){
    expect(await fs.readFile(files[i])).toEqual(before[i]);
    const cp=await work.read(snapshotKey(p));
    expect(cp.updatedAt).toBe(later);
    expect(cp.characters[0].basePortrait?.dataUrl).toBe(PNG_A);
  }
});
it('retains unrelated changes and selects the latest bookmark separately from the art',async()=>{
  const p=approvedScene(withCharacter(await read(1),'char-b','林安'));
  p.characters[1].artDraft='灰色短发';
  p.readingProgress={paragraphIdx:1,timestamp:later};
  await work.save({...p,updatedAt:later});
  const a=await read(0);
  await rememberPosition(snapshotKey(a),{paragraphIdx:2,liveSourceStart:a.novel.paragraphs[2].start,timestamp:later},
    {chapter:'下一段',progress:50,started:true});
  await apply();
  expect((await read(0)).readingProgress.paragraphIdx).toBe(2);
  for(const book of [await read(1),await work.read(snapshotKey(p))]){
    expect(book.readingProgress.paragraphIdx).toBe(1);
    expect(book.characters[1].artDraft).toBe('灰色短发');
    expect(book.scenes[0].prompt).toBe(p.scenes[0].prompt);
    expect(book.characters[0].basePortrait?.dataUrl).toBe(PNG_B);
  }
});
it('refreshes an older snapshot without reviving an outdated design',async()=>{
  const p=await read(0);
  p.characters[0].artDraft='过期草稿';
  await work.save({...p,updatedAt:'2001-03-01T00:00:00.000Z'});
  expect((await apply()).changed).toHaveLength(2);
  expect((await work.read(snapshotKey(p))).characters[0].basePortrait?.dataUrl).toBe(PNG_B);
});
it('returns only actual target conflicts and binds consent to the exact version, including same-time saves',async()=>{
  const p=await read(1);
  p.characters[0].basePortrait={dataUrl:PNG_C};
  p.characters[0].artDraft='新的本地草稿';
  await work.save({...p,updatedAt:later});
  const first=await apply();
  expect(first.conflicts).toHaveLength(1);
  expect(first.conflicts![0]).toMatchObject({fields:['立绘','提示词'],prompt:'新的本地草稿',portrait:{dataUrl:PNG_C}});
  for(const [i,f] of files.entries())expect(await fs.readFile(f)).toEqual(before[i]);
  p.characters[0].artDraft='再次修改';
  await work.save({...p,updatedAt:later});
  const second=await call({op:'apply',series,changes:[change],confirmed:first.conflicts});
  expect(second.conflicts?.[0].prompt).toBe('再次修改');
  const result=await call({op:'apply',series,changes:[change],confirmed:second.conflicts});
  expect(result.changed).toHaveLength(2);
  const saved=await read(1);
  expect(saved.characters[0].basePortrait?.dataUrl).toBe(PNG_B);
  expect(saved.characters[0].assetArchive.some(h=>h.asset.dataUrl===PNG_C)).toBe(true);
  await work.save({...saved,characters:p.characters});
  await expect(undo()).rejects.toThrow(/改动/);
});
it('rolls back checkpoints and projects if the second snapshot cannot be published, then retries',async()=>{
  const books=await Promise.all([read(0),read(1)]);
  for(const p of books)await work.save({...p,updatedAt:later});
  const rename=fs.rename.bind(fs);
  const second=work.directory(snapshotKey(books[1]));
  // Exercise the copy fallback even on NTFS, where links usually succeed.
  vi.spyOn(fs,'link').mockRejectedValue(new Error('not supported'));
  const mock=vi.spyOn(fs,'rename').mockImplementation(async (from,to)=>{
    if(String(from).endsWith('.staging') && to===second)throw Error('checkpoint move failed');
    return rename(from,to);
  });
  await expect(apply()).rejects.toThrow('checkpoint move failed');
  mock.mockRestore();
  for(const [i,p] of books.entries()){
    expect(await fs.readFile(files[i])).toEqual(before[i]);
    expect((await work.read(snapshotKey(p))).updatedAt).toBe(later);
  }
  expect(await fs.readdir(path.dirname(second))).toHaveLength(2);
  expect((await apply()).changed).toHaveLength(2);
});
it('does not overwrite a checkpoint modified while preparing the second book',async()=>{
  const p=await read(0);
  await work.save({...p,updatedAt:later});
  const stage=WorkSnapshots.prototype.stageSeries;
  vi.spyOn(WorkSnapshots.prototype,'stageSeries').mockImplementationOnce(async function(...args){
    await stage.apply(this,args);
    p.characters[0].artDraft='并发保存';
    await work.save({...p,updatedAt:later});
  });
  await expect(apply()).rejects.toThrow(/本地记录刚刚更新/);
  expect((await work.read(snapshotKey(p))).characters[0].artDraft).toBe('并发保存');
  for(const [i,file] of files.entries())expect(await fs.readFile(file)).toEqual(before[i]);
});
it('preserves a same-timestamp local draft and ignores a portrait difference for a draft-only operation',async()=>{
  const p=await read(0);
  p.characters[0].basePortrait={dataUrl:PNG_C};
  p.characters[0].artDraft='同一时间的手稿';
  await work.save(p);
  const draft={...change,mode:'draft' as const,image:undefined,targets:[change.source]};
  const result=await call({op:'apply',series,changes:[draft]});
  expect(result.conflicts?.[0].fields).toEqual(['提示词']);
  await call({op:'apply',series,changes:[draft],confirmed:result.conflicts});
  expect((await read(0)).characters[0]).toMatchObject({artDraft:draft.prompt,basePortrait:{dataUrl:PNG_C}});
  expect(await fs.readFile(files[1])).toEqual(before[1]);
});
it('stops on changed character identity or damaged local images before publishing',async()=>{
  const p=await read(1);
  p.characters[0].name='另一个角色';
  await work.save({...p,updatedAt:later});
  await expect(apply()).rejects.toThrow(/角色身份已变化/);
  const dir=work.directory(snapshotKey(p));
  const blob=(await fs.readdir(dir)).find(file=>/^[0-9a-f]{64}$/.test(file))!;
  await fs.writeFile(path.join(dir,blob),'bad');
  await expect(apply()).rejects.toThrow(/图片校验/);
  for(const [i,file] of files.entries())expect(await fs.readFile(file)).toEqual(before[i]);
});
it('rejects stale files without writing the first book',async()=>{
  await fs.appendFile(files[1],'modified');
  await expect(apply()).rejects.toThrow(/已修改/);
  expect((await fs.readdir(root)).filter(name=>/inkbak|staging/.test(name))).toEqual([]);
});
it('restores every published book after a failed second rename',async()=>{
  const rename=fs.rename.bind(fs);
  vi.spyOn(fs,'rename').mockImplementation(async (from,to)=>{
    if(String(from).endsWith('.staging') && to===files[1])throw Error('failed move');
    return rename(from,to);
  });
  await expect(apply()).rejects.toThrow('failed move');
  for(const [i,file] of files.entries())expect(await fs.readFile(file)).toEqual(before[i]);
});
it('preserves the last revision and refuses to undo over an external save',async()=>{
  const result=await apply();
  expect(result.changed).toHaveLength(2);
  const updated=await fs.readFile(files[0]);
  await fs.appendFile(files[1],'external save');
  await expect(undo()).rejects.toThrow(/改动/);
  expect(await fs.readFile(files[0])).toEqual(updated);
});
it('reorders the library without writing the projects and keeps order when resaving',async()=>{
  const members=await listRecentProjects();
  await call({series,op:'order',ids:members.map(m=>m.id)});
  await rememberProject(files[0],await readProjectBundle(files[0]) as Project);
  expect((await listRecentProjects()).map(m=>m.seriesRank)).toEqual([2,1]);
  await expect(call({series,op:'order',ids:[members[0].id,members[0].id]})).rejects.toThrow();
  for(const [i,file] of files.entries())expect(await fs.readFile(file)).toEqual(before[i]);
});

import { describe, expect, it } from 'vitest';
import { createProject, validateProject } from '../../src/shared/project-utils';
import { SceneSchema, type Project } from '../../src/shared/schema';
import { compileSceneTimeline, frameAt, secondaryBackgroundEnd, resolvePresentationBackground, settingBefore, timelineAt,
  withSceneTimeline } from '../../src/shared/presentation-scene';
import { inspectTimeline, repairTimeline } from '../../src/shared/scene-timeline';
import { scanRepairPlan } from '../../src/shared/repair-plan';
import { packBackgroundImages } from '../../src/shared/background-storage';
import { PNG_A } from '../helpers/visual-fixture';

function add(book: Project, start: number, end: number, location: string, quote: string,
  frame = 'current', role = 'establish') {
  const scene = SceneSchema.parse({ id:'scene-' + book.scenes.length,
    paragraphStartIdx:start, paragraphEndIdx:end, location, narrativeFrame:frame,
    evidenceRefs:[{paragraphId:'p-' + start,quote}], settingRole:role });
  book.scenes.push(scene);
  return scene;
}

function windowOf(start: number, end: number) {
  return { chunkStartIdx:start, chunkEndIdx:end, timestamp:'', success:true,
    sceneDisposition:'scenes' as const, errorMessage:null };
}

function detective() {
  const book = createProject('她走进档案室。\n灯还亮着。\n她走进会客厅。\n他在等她。\n她回到档案室。\n她展开纸条。','侦探');
  add(book,0,2,'档案室','她走进档案室');
  add(book,2,4,'会客厅','她走进会客厅');
  book.analysisHistory = [windowOf(0,2),windowOf(2,6)];
  return book;
}

describe('persisted scene timeline', () => {
  it('repairs an evidenced return offline without a new art task or a changed reading plan', () => {
    const book = detective();
    book.scenes[0].image = { dataUrl: PNG_A };
    book.readingProgress.paragraphIdx = 5;
    expect(resolvePresentationBackground(book,5).scene).toBeNull();
    const plan = scanRepairPlan(book,'all');
    expect(plan.fixTimeline).toBe(true);
    expect(plan.ids.size).toBe(0);
    expect(plan.timeline.links).toHaveLength(1);
    expect(scanRepairPlan(book,'all',true,true,{timeline:false}).project.sceneReturns).toBeUndefined();
    const next = repairTimeline(book, 0, 6);
    expect(next.scenes).toBe(book.scenes);
    expect(next.readingProgress).toBe(book.readingProgress);
    expect(next.readingPlan).toBe(book.readingPlan);
    expect(resolvePresentationBackground(next,4,book.novel.paragraphs[4].start).scene?.location).toBe('会客厅');
    expect(resolvePresentationBackground(next,5).scene?.location).toBe('档案室');
    expect(next.sceneTimeline?.spans.at(-1)?.kind).toBe('restore');
    expect(inspectTimeline(next).links).toHaveLength(0);
    const restored = validateProject(JSON.parse(JSON.stringify(packBackgroundImages(next))));
    expect(restored.sceneTimeline).toEqual(next.sceneTimeline);
    expect(resolvePresentationBackground(restored,5).scene?.location).toBe('档案室');
    expect(resolvePresentationBackground(restored,3).scene?.location).toBe('会客厅');
    expect(resolvePresentationBackground(restored,5).scene?.location).toBe('档案室');
  });

  it('rejects a stale index and invalid links and honors the repair window', () => {
    const book = detective();
    expect(inspectTimeline(book,0,4).links).toHaveLength(0);
    const fixed = repairTimeline(book,0,6);
    const forged = validateProject({ ...fixed, sceneTimeline:{ version:1,spans:[],windows:[] },
      sceneReturns:[{sceneId:'scene-1',evidence:{paragraphId:'p-4',quote:'回到档案室'}}] });
    expect(forged.sceneTimeline?.spans.length).toBeGreaterThan(1);
    expect(resolvePresentationBackground(forged,5).scene).toBeNull();
    expect(validateProject({...book,sceneTimeline:{version:99}}).sceneTimeline).toEqual(compileSceneTimeline(book));
  });

  it('keeps pending imagery independent from the timeline across asset revisions', () => {
    const book = withSceneTimeline(detective());
    const next = { ...book, scenes: book.scenes.map(s=>({...s,image:{dataUrl:PNG_A}})) };
    expect(compileSceneTimeline(next)).toBe(book.sceneTimeline);
    expect(resolvePresentationBackground(next,3).scene?.image?.dataUrl).toBe(PNG_A);
    expect(settingBefore(book,2)?.location).toBe('档案室');
    expect(settingBefore(book,0)).toBeUndefined();
    expect(settingBefore({...book,analysisHistory:[]},2)).toBeUndefined();
    expect(book.sceneTimeline?.windows[0].sceneId).toBe('scene-0');
  });

  it('restores a nested dream to its enclosing flashback then the physical setting on cold seek', () => {
    const book = createProject('他走进教室。\n十年前，他在小镇生活。\n他梦见雪山。\n他醒来了，收拾行李。\n回到现实，铃声响起。\n下课了。','奇幻');
    add(book,0,1,'教室','他走进教室');
    add(book,1,4,'小镇','他在小镇生活','flashback','insert');
    add(book,2,3,'雪山','他梦见雪山','dream','insert');
    const table = compileSceneTimeline(book);
    expect(secondaryBackgroundEnd(book,1,3,book.novel.paragraphs[1].end,'flashback')).toBe(4);
    expect(timelineAt(table,book.novel.paragraphs[2].end)?.returnTo).toBe('scene-1');
    expect(timelineAt(table,book.novel.paragraphs[3].end)?.kind).toBe('restore');
    for (const [i,name] of [[3,'小镇'],[2,'雪山'],[1,'小镇'],[3,'小镇']] as const) {
      expect(frameAt(book,i,book.novel.paragraphs[i].end)?.scene?.location).toBe(name);
    }
    expect(timelineAt(table,book.novel.paragraphs[4].end)?.sceneId).toBe('scene-0');
    expect(table.spans.every((s,i)=>s.end > s.start && (!i || table.spans[i-1].end===s.start))).toBe(true);
  });

  it('accepts an independent activity in the new protocol and bounds a temporary cut', () => {
    const book = createProject('她走进庭院。\n众人在茶楼喝茶。\n她望着树梢。','日常');
    add(book,0,1,'庭院','她走进庭院');
    add(book,1,2,'茶楼','众人在茶楼喝茶','current','insert');
    expect(resolvePresentationBackground(book,1).scene?.location).toBe('茶楼');
    expect(resolvePresentationBackground(book,2).scene?.location).toBe('庭院');
  });

  it.each(['他说，昨天回到档案室。','她打算回到档案室。','她回到档案室门外。','她回到档案室旁边的街道。',
    '监控显示，她回到档案室。','她梦见回到档案室。','她并未回到档案室。'])('does not auto-bind %s', line => {
    const book = createProject('她走进档案室。\n他走进了大厅。\n'+line,'反例');
    add(book,0,1,'档案室','她走进档案室');
    expect(inspectTimeline(book).links).toHaveLength(0);
  });

  it('distinguishes deliberate darkness from an unconfirmed location after a move', () => {
    const source = (line:string)=>['她走进书房。',line,...Array(12).fill('她等着。')].join('\n');
    const check = (line:string)=>{
      const book = createProject(source(line),'长间隔');
      add(book,0,1,'书房','她走进书房');
      return inspectTimeline(book).issues.map(row=>row.kind);
    };
    expect(check('她离开了房间。')).toContain('gap');
    expect(check('周围漆黑一片，什么也看不见。')).not.toContain('gap');
  });
});

it.each(['他关上了门。','她锁上了房门。','他放下了房门钥匙。'])('does not turn a local action into a move: %s',line=>{
  const book=createProject('他走进书房。\n'+line+'\n两个人在谈话。','现实');
  add(book,0,1,'书房','他走进书房');
  expect(resolvePresentationBackground(book,2).scene?.location).toBe('书房');
});

it('supports a short arrival after leaving and does not promote placing an object into a room',()=>{
  const book=createProject('他走进车站。\n他离开车站，进了砖仓。\n木箱没有挪动。\n他把钥匙扔进了库房。\n大雨落下。','车站');
  add(book,0,1,'车站','他走进车站');
  add(book,1,3,'砖仓','进了砖仓');
  add(book,3,4,'库房','进了库房');
  expect(resolvePresentationBackground(book,2).scene?.location).toBe('砖仓');
  expect(resolvePresentationBackground(book,4).scene?.location).toBe('砖仓');
});

it('resolves spoken dreams and thoughts without rewriting saved reading units',()=>{
  const book=createProject('她开始讲述：那晚，她做了一个梦。\n在梦里，她沿着银廊往前走。\n她醒了。\n她说完了。\n她的思绪回到五年前。那时她坐在塔桥上。\n雨一直下。','梦境');
  add(book,1,2,'银廊','她沿着银廊往前走','dream','insert');
  add(book,4,6,'塔桥','那时她坐在塔桥上','flashback','insert');
  expect(frameAt(book,1,book.novel.paragraphs[1].start)?.frame).toBe('dream');
  expect(frameAt(book,5,book.novel.paragraphs[5].start)?.frame).toBe('flashback');
});

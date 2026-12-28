import {sequelOf} from '../../src/shared/series';
import {it,expect} from 'vitest';
import {approvedBaseProject,PNG_A,PNG_B,withCharacter} from '../helpers/visual-fixture';
import {SceneSchema} from '../../src/shared/schema';
import {actorKey,indexCast,groupCast,refOf,type SeriesChange} from '../../src/shared/series-library';
import {changeCast} from '../../src/shared/series-apply';
import {orderedLibrary,seriesShelf} from '../../src/shared/shelf-series';
import {resolveApprovedBase} from '../../src/shared/visual-workflow';
import {validateProject} from '../../src/shared/project-utils';
import {seriesPairs} from '../../src/renderer/components/SeriesBatch';
import {artPrompt} from '../../src/shared/art-workbench';

function books(){
  const id='71b188cd-39ee-4f7d-a2c6-6528b32df536';
  const a=approvedBaseProject('小溪，小溪。\n林溪，林溪。\n河岸。');
  const b=approvedBaseProject('林溪来了。\n河水上涨。');
  a.series={id,volume:1,title:'山间',cast:[]};
  b.series={id,volume:2,title:'山间',cast:[]};
  a.characters[0].resolvedAliases=['小溪'];
  const from=indexCast(a,'a','a')[0],to=indexCast(b,'b','b')[0];
  const change:SeriesChange={source:refOf(from),targets:[refOf(to)],key:from.key,
    mode:'look',prompt:'身穿棕色外套的青年，头发乌黑，表情镇定',image:{dataUrl:PNG_B}};
  return {a,b,from,to,change};
}

it('keeps the actual series identifiers separate from reordered shelf positions',()=>{
  const {a,b}=books();
  const first={id:'a',series:a.series,seriesRank:2,title:'初雪',chapter:'',progress:0};
  const next={...first,id:'b',series:b.series,seriesRank:1};
  const list=orderedLibrary([first,next]);
  expect(seriesShelf(list,true).items[0].id).toBe('b');
  expect(seriesShelf(list,true,a.series!.id).items.map(r=>r.id)).toEqual(['b','a']);
  expect(a.series!.volume).toBe(1);
});

it('uses confirmed aliases, counts a paragraph once and does not equate mentions with presence',()=>{
  const {a}=books();
  const book=withCharacter(a,'char-b','小吴');
  book.scenes=[1,2].map(n=>SceneSchema.parse({id:'scene-'+n,paragraphStartIdx:0,paragraphEndIdx:1,
    type:'background',presentCharacters:['char-b','char-b']}));
  const rows=indexCast(book,'a','stamp');
  expect(rows[0].mentions).toBe(4);
  expect(rows[0].count).toBe(0);
  expect(groupCast(rows)[0].first.name).toBe('小吴');
  expect(groupCast(rows)[0].count).toBe(1);
});

it('offers names for review only, skips manual and independent portraits, orders batch sources by reading order',()=>{
  const {from,to}=books();
  to.count=72;
  const list=[from,to];
  expect(groupCast(list)).toHaveLength(2);
  expect(seriesPairs(groupCast(list),list)).toEqual([{from,to,linked:false}]);
  to.manual=true;
  expect(seriesPairs(groupCast(list),list)).toEqual([]);
  to.manual=false;to.independent=true;
  expect(seriesPairs(groupCast(list),list)).toEqual([]);
});

it('applies one locally imported look, archives the previous image and leaves bookmarks and private roles intact',()=>{
  const {from,b,change}=books();
  b.characters[0].readingRole={name:'自己',speech:true,narration:false,carry:false,photo:{dataUrl:PNG_A}};
  const updated=validateProject(changeCast(b,'b',[change]).book);
  const actor=updated.characters[0];
  expect(artPrompt(actor)).toBe(change.prompt);
  expect(actor.seriesIdentity).toBe(from.key);
  expect(resolveApprovedBase(updated,actor)?.dataUrl).toBe(PNG_B);
  expect(actor.basePortrait?.meta?.prompt).toMatch(/^用户导入/);
  expect(actor.assetArchive.some(a=>a.asset.dataUrl===PNG_A)).toBe(true);
  expect(b.characters[0].basePortrait?.dataUrl).toBe(PNG_A);
  expect(updated.readingProgress).toEqual(b.readingProgress);
  expect(actor.readingRole).toEqual(b.characters[0].readingRole);
  expect(groupCast([from,...indexCast(updated,'b','b')])).toHaveLength(1);
});

it('unlinking a founding actor splits the identity without losing images',()=>{
  const {a,change,from}=books();
  const updated=changeCast(a,'a',[{...change,mode:'unlink',targets:[refOf(from)]}]).book;
  expect(actorKey(updated,updated.characters[0])).not.toBe(from.key);
  expect(updated.characters[0].basePortrait?.dataUrl).toBe(PNG_A);
});

it('rejects duplicate writes and mismatched identities before publishing',()=>{
  const {b,change}=books();
  expect(()=>changeCast(b,'b',[change,change])).toThrow();
  b.characters[0].seriesIdentity='someone-else';
  expect(()=>changeCast(b,'b',[change])).toThrow();
  expect(b.characters[0].basePortrait?.dataUrl).toBe(PNG_A);
});

it('keeps existing illustrations and reports only those with outdated portrait references',()=>{
  const {b,change}=books();
  const scene=SceneSchema.parse({id:'scene-1',type:'illustration',paragraphStartIdx:0,paragraphEndIdx:1,summary:'雨天'});
  scene.image={dataUrl:PNG_A,meta:{...b.characters[0].basePortrait!.meta!,kind:'scene',
    cgReferences:[{kind:'portrait',ownerId:'char-a',fingerprint:'old'}]}};
  b.scenes=[scene];
  const result=changeCast(b,'b',[change]);
  expect(result.shots).toEqual(['第 1 段 · 雨天']);
  expect(result.book.scenes[0].image).toBe(scene.image);
});

it('an independent portrayal never becomes the default for a subsequent title',()=>{
  const {a,b,change}=books();
  b.series=sequelOf(a);
  const updated=changeCast(b,'b',[{...change,mode:'independent'}]).book;
  expect(updated.characters[0].independentLook).toBe(true);
  expect(sequelOf(updated).cast[0].volume).toBe(1);
});

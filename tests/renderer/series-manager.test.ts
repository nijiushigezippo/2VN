import { expect, it } from 'vitest';
import { applySeriesChoices, detachSeries, listSeriesActors, seriesVolumeProblem } from '../../src/renderer/components/series-manager-model';
import { inheritSeries, sequelOf } from '../../src/shared/series';
import { validateProject } from '../../src/shared/project-utils';
import { getReadablePortrait } from '../../src/shared/visual-workflow';
import { approvedBaseProject, PNG_A, PNG_B } from '../helpers/visual-fixture';

function volumes() {
  const origin=approvedBaseProject();
  origin.series={id:'3faaa00e-7966-48c0-9e14-a0123626a883',title:'山间',volume:1,cast:[]};
  const book=approvedBaseProject();
  const actor=book.characters[0];
  const series=sequelOf(origin);
  book.series=series;
  actor.basePortrait={dataUrl:PNG_B,meta:{...actor.basePortrait!.meta!,identityFingerprint:undefined}};
  return {book,actor,member:series.cast[0]};
}

it('validates the target volume against siblings and the latest inherited look',()=>{
  const {book}=volumes();
  expect(seriesVolumeProblem(2,[1],book.series)).toBe('');
  for(const n of [0,NaN,10000,1.5,1,3]) expect(seriesVolumeProblem(n,[3],book.series)).toBeTruthy();
});

it('leaving a series preserves local portraits but revokes photo carry before joining another series',()=>{
  const {book,actor,member}=volumes();
  actor.readingRole={name:'小溪',photo:{dataUrl:PNG_A},carry:true,speech:true,narration:true};
  actor.seriesIdentity=member.key;
  const detached=detachSeries(book);
  expect(detached.series).toBeUndefined();
  expect(detached.characters[0].seriesIdentity).toBeUndefined();
  expect(detached.characters[0].readingRole?.photo).toBe(actor.readingRole.photo);
  expect(detached.characters[0].basePortrait).toBe(actor.basePortrait);
  expect(actor.readingRole.carry).toBe(true);
  detached.series={id:'bd485cec-186b-4639-8b15-e76b89ccb350',title:'另一个系列',volume:1,cast:[]};
  expect(sequelOf(detached).cast[0].role).toBeUndefined();
});

it('existing portraits are untouched until a reviewed choice is applied, then archived and readable',()=>{
  const {book,actor,member}=volumes();
  actor.appearanceFacts=[];
  expect(inheritSeries(book)).toBe(book);
  expect(listSeriesActors(book)[0].batch).toBe(true);
  const saved=validateProject(applySeriesChoices(book,[{actor,member}]));
  expect(actor.basePortrait?.dataUrl).toBe(PNG_B);
  expect(saved.characters[0].seriesIdentity).toBe(member.key);
  expect(getReadablePortrait(saved,saved.characters[0],'')?.dataUrl).toBe(PNG_A);
  expect(saved.characters[0].assetArchive.some(item=>item.asset.dataUrl===PNG_B)).toBe(true);
  expect(listSeriesActors(saved)[0].batch).toBe(false);
});

it('can bind the same identity without replacing the current portrait or inheriting a personal photo',()=>{
  const {book,actor,member}=volumes();
  member.role={name:'小溪',photo:{dataUrl:PNG_A},carry:true,narration:true,speech:true};
  expect(listSeriesActors(book)[0].batch).toBe(false);
  const bound=applySeriesChoices(book,[{actor,member,keep:true}]);
  expect(bound.characters[0].readingRole).toBeUndefined();
  expect(bound.characters[0].basePortrait).toBe(actor.basePortrait);
  expect(sequelOf(bound).cast.map(c=>[c.key,c.base?.dataUrl,c.role])).toEqual([[member.key,PNG_B,undefined]]);
});

it('excludes manual imports, private roles, pending work, protected appearances and ambiguous candidates from bulk review',()=>{
  const {book,actor,member}=volumes();
  const allowed=()=>listSeriesActors(book).some(row=>row.batch);
  actor.artDraft='手工';
  expect(allowed()).toBe(false);
  actor.artDraft=undefined;actor.independentLook=true;
  expect(allowed()).toBe(false);
  actor.independentLook=false;actor.visualDesign.pendingPortraitReview=true;
  expect(allowed()).toBe(false);
  actor.visualDesign.pendingPortraitReview=false;
  actor.readingRole={name:'小溪',carry:false,narration:true,speech:true};
  expect(allowed()).toBe(false);
  actor.readingRole=undefined;
  actor.basePortrait!.meta!.prompt='用户导入的基准图';
  expect(allowed()).toBe(false);
  actor.basePortrait!.meta!.prompt='自动生成';
  member.age='少年';actor.visualDesign.age='老人';
  expect(allowed()).toBe(false);
  member.age='老人';
  expect(allowed()).toBe(true);
  book.characters.push({...actor,id:'char-b'});
  expect(allowed()).toBe(false);
  book.characters.pop();
  book.series!.cast.push({...member,key:'other'});
  expect(allowed()).toBe(false);
});

it('rejects stale or double bindings atomically',()=>{
  const {book,actor,member}=volumes();
  const second={...actor,id:'char-b'};
  book.characters.push(second);
  expect(()=>applySeriesChoices(book,[{actor,member},{actor:second,member}])).toThrow();
  expect(()=>applySeriesChoices(book,[{actor,member:{...member}}])).toThrow();
  expect(()=>applySeriesChoices(book,[{actor:{...actor},member,keep:true}])).toThrow();
  expect(actor.basePortrait?.dataUrl).toBe(PNG_B);
  expect(actor.seriesIdentity).toBeUndefined();
});

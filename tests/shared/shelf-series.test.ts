import { expect, it } from 'vitest';
import { seriesShelf, volumeTitle } from '../../src/shared/shelf-series';

function volume(id:string, n:number, seriesId='a', time=''){
  return {
    id, title:'山间 · '+id, series:{title:'山间',id:seriesId,volume:n},
    chapter:'', progress:time ? 35 : 0,lastReadAt:time
  };
}
const first=volume('first',1,'a','2026-02-01');
const second=volume('second',2,'a','2026-03-01');
const third=volume('third',3);
const other=volume('other',1,'b');
const single={id:'novel',title:'山间 · 独立作品',progress:0,chapter:''};
const shelf=[first,single,third,other,second];

it('groups by explicit identity at the first slot, showing the last read volume, not the last edited book',()=>{
  const collapsed=seriesShelf(shelf,true);
  expect(collapsed.items).toEqual([second,single,other]);
  expect([...collapsed.badges]).toEqual([['second',3]]);
  expect(collapsed.items[0]).toBe(second);
  expect(seriesShelf(shelf,false).items).toBe(shelf);
  expect(seriesShelf(shelf,true,'','third').items[0]).toBe(third);
});

it('opens in reading order and returns to a normal shelf if a series disappears or has only one volume left',()=>{
  const scoped=seriesShelf(shelf,true,'a');
  expect(scoped.items).toEqual([first,second,third]);
  expect(scoped.badges.size).toBe(0);
  expect(scoped.scope?.id).toBe('a');
  expect(seriesShelf(shelf,true,'b').scope).toBeUndefined();
  expect(seriesShelf(shelf,false,'a').scope).toBeUndefined();
  expect(seriesShelf([single,second],true,'a').items).toEqual([single,second]);
  expect(shelf[0]).toBe(first);
});

it('respects legacy timestamps, undated reading and unread volume order',()=>{
  const older={...first,lastReadAt:''};
  expect(seriesShelf([third,older],true).items[0]).toBe(older);
  const position={...third,position:{timestamp:'2026-04-01'}};
  expect(seriesShelf([second,position],true).items[0]).toBe(position);
  const beginning={...older,progress:0};
  expect(seriesShelf([third,beginning],true).items[0]).toBe(beginning);
});

it('only strips the duplicated, explicitly assigned series prefix',()=>{
  expect(volumeTitle(second)).toBe('second');
  expect(volumeTitle(single)).toBe(single.title);
  expect(volumeTitle({...first,title:'山间漫步'})).toBe('山间漫步');
  expect(volumeTitle({...first,title:'山间-第一卷'})).toBe('第一卷');
});

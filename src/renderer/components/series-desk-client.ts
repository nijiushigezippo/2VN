import type {ActorEntry,SeriesRequest} from '@shared/series-library';
import {refOf} from '@shared/series-library';

export async function desk(input:SeriesRequest){
  const result=await window.inkscene.seriesDesk(input);
  if(!result.ok)throw Error(result.error);
  return result.data;
}
export async function detail(series:string,row:ActorEntry){
  const data=await desk({series,op:'detail',ref:refOf(row)});
  const book=data.project!;
  const actor=book.characters.find(c=>c.id===row.actor);
  if(!actor)throw Error('角色已更新，请刷新。');
  return {book,actor};
}
export const rowId=(r:ActorEntry)=>r.book+'/'+r.actor;
export type Detail=Awaited<ReturnType<typeof detail>>;

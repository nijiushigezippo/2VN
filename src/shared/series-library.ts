import { z } from 'zod';
import { VisualAssetSchema, type Character, type Project, type VisualAsset } from './schema';
import { castNames } from './cast-names';
import { projectInstance } from './reading-progress';
import { artPrompt } from './art-workbench';
import { compilePresentationSegments } from './novel-presentation';

const shelfId=z.string().regex(/^[a-f0-9]{32}$/);
const identity=z.string().min(1).max(260);
const actorId=z.string().regex(/^char-[a-z0-9-]+$/);
const address=z.object({book:shelfId,stamp:z.string().min(1).max(160),actor:actorId});
const decision=z.object({book:shelfId,actor:actorId,revision:z.string().max(300)});
const base=z.object({series:z.string().uuid()});
export const SeriesChangeSchema=z.object({
  key:identity, source:address,
  mode:z.enum(['look','link','independent','unlink','draft']),
  targets:z.array(address).min(1).max(60),
  prompt:z.string().max(12000).optional(), image:VisualAssetSchema.optional(),
  aliases:z.array(z.string().trim().min(1).max(80)).max(50).optional()
});
export const SeriesRequestSchema=z.discriminatedUnion('op',[
  base.extend({op:z.literal('order'),ids:z.array(shelfId).min(1).max(60)}),
  base.extend({op:z.literal('index'),book:shelfId}),
  base.extend({op:z.literal('thumb'),ref:address}),
  base.extend({op:z.literal('detail'),ref:address}),
  base.extend({op:z.literal('apply'),changes:z.array(SeriesChangeSchema).min(1).max(120),
    confirmed:z.array(decision).max(7200).optional()}),
  base.extend({op:z.literal('undo')}),
  base.extend({op:z.literal('match'),items:z.array(z.object({
    name:z.string().max(100),facts:z.string().max(500),context:z.string().max(420)
  })).min(2).max(80)})
]);
export type SeriesRequest=z.infer<typeof SeriesRequestSchema>;
export type SeriesChange=z.infer<typeof SeriesChangeSchema>;
export type SeriesRef=z.infer<typeof address>;
export type SeriesDecision=z.infer<typeof decision>;
export interface SeriesConflict extends SeriesDecision {
  name:string; fields:string[]; prompt:string; portrait?:VisualAsset;
  aliases?:string[];
}
export interface SeriesResponse {
  bytes?:Uint8Array; rows?:ActorEntry[]; project?:Project; changed?:string[]; undo?:boolean;
  conflicts?:SeriesConflict[];
  shots?:string[]; matches?:{a:number;b:number;reason:string}[];
}
export interface ActorEntry extends SeriesRef {
  name:string; key:string; linked:boolean; aliases:string[]; independent:boolean;
  count:number; mentions:number; speech:number; hasImage:boolean; manual:boolean; hasDraft?:boolean;
  facts:string; context:string; prompt:string;
}
export const refOf=({book,actor,stamp}:ActorEntry):SeriesRef=>({book,actor,stamp});
export function actorKey(book:Project,c:Character) {
  return c.seriesIdentity ?? c.seriesLocalId ?? projectInstance(book)+'/'+c.id;
}

// No images are decoded for this pass. Count each evidenced paragraph once,
// even when a speaker is named repeatedly in the same line.
export function indexCast(book:Project,id:string,stamp:string):ActorEntry[] {
  const counters=new Map(book.characters.map(c=>[c.id,{present:new Set<string>(),mentions:0,speech:0,context:''}]));
  const scan=castNames(book.characters);
  const lines=new Map(book.dialogueLines.map(line=>[line.paragraphId,line]));
  for(const identity of book.storyState?.identities ?? [])if(identity.presence==='present')
    counters.get(identity.characterId)?.present.add(identity.evidence.paragraphId);
  for(const s of book.scenes) {
    const anchor=book.novel.paragraphs[s.paragraphStartIdx]?.id;
    if(anchor)for(const who of s.presentCharacters)counters.get(who)?.present.add(anchor);
  }
  for(const p of book.novel.paragraphs){
    scan(p.text,(who,_label,at)=>{
      const row=counters.get(who)!;
      row.mentions++;
      if(!row.context)row.context=p.text.slice(Math.max(0,at-40),at+80);
    });
    const line=lines.get(p.id);
    if(!line)continue;
    for(const seg of compilePresentationSegments(book,p,line)){
      if(seg.type!=='dialogue')continue;
      const row=counters.get(seg.sourceSpeakerId ?? seg.speakerId ?? '');
      if(row){
        row.present.add(p.id);row.speech++;
        if(row.context.length<230)row.context+=' '+p.text.slice(seg.start,seg.end).slice(0,100);
      }
    }
  }
  return book.characters.map(c=>{
    const row=counters.get(c.id)!;
    const meta=c.basePortrait?.meta;
    return {actor:c.id,book:id,stamp,key:actorKey(book,c),name:c.name,linked:!!c.seriesIdentity,
      independent:!!c.independentLook,aliases:[...new Set([...(c.resolvedAliases??[]),...(c.mergedNames??[])])],
      count:row.present.size,mentions:row.mentions,speech:row.speech,context:row.context.slice(0,410),
      hasImage:!!c.basePortrait,hasDraft:c.artDraft!==undefined,manual:!!c.readingRole || c.artDraft!==undefined ||
        !!c.basePortrait && (!meta || meta.status!=='approved' || !!meta.reveal || /^用户(导入|确认的已有)/.test(meta.prompt)),
      facts:[c.visualDesign.age,c.visualDesign.clothing,...c.appearanceFacts.map(f=>f.description)].filter(Boolean).join('，').slice(0,490),
      prompt:c.artDraft ?? artPrompt(c)};
  });
}

export function groupCast(rows:ActorEntry[]) {
  const groups=new Map<string,ActorEntry[]>();
  for(const row of rows){
    const list=groups.get(row.key)??[];
    list.push(row);groups.set(row.key,list);
  }
  return [...groups.entries()].map(([key,entries])=>{
    const first=entries.find(e=>!e.independent && e.hasImage) ?? entries.find(e=>!e.independent) ?? entries[0];
    const sum=(field:'speech'|'count'|'mentions')=>entries.reduce((n,e)=>n+e[field],0);
    return {key,entries,first,count:sum('count'),speech:sum('speech'),mentions:sum('mentions')};
  }).sort((a,b)=>b.count-a.count || b.speech-a.speech || b.entries.length-a.entries.length ||
    b.mentions-a.mentions || a.first.name.localeCompare(b.first.name,'zh-CN'));
}
export type CastGroup=ReturnType<typeof groupCast>[number];
export function sameName(a:ActorEntry,b:ActorEntry){
  return [a.name,...a.aliases].some(n=>n.trim().length>1 && [b.name,...b.aliases].includes(n));
}
export function candidates(group:CastGroup,rows:ActorEntry[]){
  return rows.filter(r=>!r.linked && !r.independent && r.key!==group.key &&
    !group.entries.some(e=>e.book===r.book) && group.entries.some(e=>sameName(e,r)));
}

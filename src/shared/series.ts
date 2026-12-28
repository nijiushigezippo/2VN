import type { Character, Project, Series, VisualAsset } from './schema';
import { characterPortraitDescription } from './reading-quality';
import { resolveApprovedBase, getReadablePortraitTarget } from './visual-workflow';

type Member=Series['cast'][number];
function aliases(c:Character) {
  return [...new Set([...(c.resolvedAliases ?? []),...(c.mergedNames ?? [])].filter(v=>v!==c.name && v.trim().length>1))];
}
const facts=(c:Character)=>c.appearanceFacts.map(f=>f.description.trim()).filter(f=>f.length>=3);

function usable(pic:VisualAsset|null|undefined,kind:'base'|'expression') {
  return pic?.meta?.status==='approved' && pic.meta.kind===kind && !pic.meta.reveal;
}

// Existing snapshots can predate the current asset checks. Only offer
// candidates that can still be adopted, retaining the original references.
export function availableSeriesCast(book:Project) {
  const series=book.series;
  return series ? series.cast.filter(m=>m.volume<series.volume &&
    (m.base ? usable(m.base,'base') : m.role?.carry)) : [];
}

// Carry the most recent usable look for each identity. An absent actor can return
// several volumes later. No scene, source paragraph, or future reveal offset is copied.
export function sequelOf(book:Project):Series {
  const series=book.series;
  if (!series || series.volume>=9999) throw Error('请先为前作设置系列和有效卷号。');
  const cast=new Map<string,Member>();
  for (const member of availableSeriesCast(book)) {
    const expressions=Object.fromEntries(Object.entries(member.expressions).filter(([,pic])=>
      member.base && usable(pic,'expression') && pic?.meta?.baseId===member.base.meta?.id));
    cast.set(member.key,{...member,expressions,role:member.role?.carry ? member.role : undefined});
  }
  for (const c of book.characters) {
    const key=c.seriesIdentity ?? c.seriesLocalId ?? (book.instanceId ?? book.id)+'/'+c.id;
    // A per-book variation must not replace the shared look for a sequel.
    if(c.independentLook){
      const prior=cast.get(key);
      if(prior?.role && !c.readingRole?.carry){
        if(prior.base)cast.set(key,{...prior,role:undefined});
        else cast.delete(key);
      }
      continue;
    }
    const candidate=resolveApprovedBase(book,c);
    const role=c.readingRole?.carry ? c.readingRole : undefined;
    const base=candidate && usable(candidate,'base') && c.visualDesign.status==='approved' &&
      book.visualStyle.status==='approved' ? candidate : null;
    if (!base && !role) {
      const prior=cast.get(key);
      if (prior?.role) {
        if (prior.base) cast.set(key,{...prior,role:undefined});
        else cast.delete(key);
      }
      continue;
    }
    const expressions:Member['expressions']={};
    for (const [slot,pic] of Object.entries(c.expressionPortraits)) {
      if (base && pic && usable(pic,'expression') && pic.meta?.baseId===base.meta?.id &&
          getReadablePortraitTarget(book,c,slot)?.asset===pic)
        expressions[slot as keyof typeof expressions]=pic;
    }
    const prior=cast.get(key);
    cast.set(key,{key,role,name:c.name,aliases:[...new Set([...aliases(c),...(prior ? [prior.name,...prior.aliases]:[])])].filter(n=>n!==c.name),volume:series.volume,base,expressions,
      prompt:characterPortraitDescription(c.visualDesign),age:c.visualDesign.age,clothing:c.visualDesign.clothing,features:facts(c)});
  }
  return {id:series.id,title:series.title,volume:series.volume+1,cast:[...cast.values()]};
}

function signature(text:string) {
  return [text.match(/(?:男性|男人|男孩|男生|男青年|男士|女性|女人|女孩|女生|女青年|女士)/)?.[0][0],
    text.match(/幼儿|儿童|少年|青年|中年|老年|老人/)?.[0]];
}
export function seriesMatches(book:Project,c:Character) {
  const labels=[c.name,...aliases(c)];
  const design=c.visualDesign;
  const prompt=characterPortraitDescription(design);
  const features=facts(c);
  const matches=availableSeriesCast(book).filter(a=>
    [a.name,...a.aliases].some(n=>n.trim().length>1 && labels.includes(n)));
  return matches.map(member=>{
    const names=[member.name,...member.aliases];
    const conflict=book.characters.some(other=>other!==c && (other.seriesIdentity===member.key ||
      [other.name,...aliases(other)].some(label=>names.includes(label)))) ||
      [ [member.age,design.age], [member.clothing,design.clothing] ].some(([a,b])=>a && b && a!==b) ||
      signature(member.prompt).some((v,i)=>v && signature(prompt)[i] && v!==signature(prompt)[i]);
    const evidence=labels.filter(n=>names.includes(n)).length>=2 ||
      features.some(f=>member.features.includes(f)) ||
      (prompt.length>=15 && member.prompt===prompt && prompt.includes(c.name));
    return {member,conflict,automatic:matches.length===1 && evidence && !conflict && !member.base?.meta?.reveal};
  });
}

// Rebind dependencies to this book. Never transfer another book's approval of a design,
// nor overwrite a local drawing in an automatic pass.
export function useSeriesLook(book:Project,c:Character,member:Member,manual=false):Character {
  if (!book.series?.cast.includes(member) || member.volume>=book.series.volume ||
      !book.characters.includes(c) || book.characters.some(other=>other!==c && other.seriesIdentity===member.key))
    throw Error('该造型已关联其他角色，或来源已变化。');
  if (c.visualDesign.status!=='approved' || c.visualDesign.pendingPortraitReview || book.visualStyle.status!=='approved')
    throw Error('请先确认本卷风格及角色设计。');
  if (!manual && (c.basePortrait || c.assetArchive.length || c.artDraft!==undefined || c.independentLook || c.seriesIdentity)) return c;
  if (!member.base) {
    if (!member.role?.carry) throw Error('该人物没有可继承的造型。');
    return {...c,readingRole:c.readingRole ?? member.role,seriesIdentity:member.key,independentLook:false};
  }
  const version=c.visualDesign.version;
  const adopt=(pic:VisualAsset,kind:string,slot='',baseId:string|null=null):VisualAsset=>{
    if (pic.meta?.status!=='approved' || pic.meta.kind!==kind || pic.meta.reveal) throw Error('前卷图片不可复用。');
    return {dataUrl:pic.dataUrl,cutout:pic.cutout,meta:{
      id:'series-'+c.id+'-'+kind+'-'+slot+'-'+pic.meta.id.slice(-64),kind,status:'approved',
      designVersion:version,styleVersion:book.visualStyle.version,baseId,referenceId:baseId,
      createdAt:pic.meta.createdAt,prompt:pic.meta.prompt,sourcePrompt:member.prompt,approvalMode:'manual'
    }};
  };
  const base=adopt(member.base,'base');
  const expressions={...c.expressionPortraits};
  for (const [key,pic] of Object.entries(member.expressions)) {
    const slot=key as keyof typeof expressions;
    if (pic && usable(pic,'expression') && !expressions[slot] && pic.meta?.baseId===member.base.meta?.id)
      expressions[slot]=adopt(pic,'expression',key,base.meta!.id);
  }
  const archive=c.basePortrait && c.basePortrait.dataUrl!==base.dataUrl ?
    [...c.assetArchive,{kind:'base' as const,slot:null,asset:c.basePortrait}] : c.assetArchive;
  return {...c,readingRole:c.readingRole ?? (member.role?.carry ? member.role : undefined),seriesIdentity:member.key,independentLook:false,basePortrait:base,expressionPortraits:expressions,
    assetArchive:archive,readingPose:'base'};
}

export function inheritSeries(book:Project):Project {
  if (!book.series?.cast.length || book.visualStyle.status!=='approved') return book;
  let changed=false;
  const characters=book.characters.map(c=>{
    if (c.basePortrait || c.independentLook || c.seriesIdentity || c.visualDesign.pendingPortraitReview ||
        c.visualDesign.status!=='approved') return c;
    const match=seriesMatches(book,c).find(m=>m.automatic);
    if (!match) return c;
    try {
      const next=useSeriesLook(book,c,match.member);
      if (next!==c) changed=true;
      return next;
    } catch { return c; }
  });
  return changed ? {...book,characters} : book;
}

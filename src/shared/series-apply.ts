import type { Project, Character, VisualAsset } from './schema';
import { artPrompt } from './art-workbench';
import { approveCharacterDesign, updateCharacterDesign, createGeneratedAsset, confirmCharacterAsset } from './visual-workflow';
import type { SeriesChange } from './series-library';
import { actorKey } from './series-library';
import { portraitSourceFingerprint } from './portrait-cutout';

export function swapPortrait(book:Project,actor:Character,asset:VisualAsset,prompt:string){
  if(asset.meta && (asset.meta.kind!=='base' || asset.meta.reveal || asset.meta.status==='rejected'))
    throw Error('不能同步受限或已拒绝的图片。');
  const value=prompt.trim();
  if(!value)throw Error('请先填写立绘提示词。');
  if(actor.basePortrait && actor.basePortrait.meta?.status==='approved' &&
    actor.basePortrait.meta.styleVersion===book.visualStyle.version &&
    actor.basePortrait.meta.designVersion===actor.visualDesign.version &&
    actor.visualDesign.status==='approved' && !actor.artDraft && value===artPrompt(actor) &&
    portraitSourceFingerprint(actor.basePortrait)===portraitSourceFingerprint(asset) &&
    actor.basePortrait.cutout?.dataUrl===asset.cutout?.dataUrl)return book;
  const design=value===artPrompt(actor) ? book : updateCharacterDesign(book,actor.id,{portraitPrompt:value});
  const next=approveCharacterDesign(design,actor.id);
  const prior=actor.basePortrait;
  const archive=[...actor.assetArchive];
  if(prior && (portraitSourceFingerprint(prior)!==portraitSourceFingerprint(asset) || value!==artPrompt(actor))){
    archive.unshift({kind:'base',slot:null,asset:prior.meta ? {...prior,meta:{
      ...prior.meta,sourcePrompt:prior.meta.sourcePrompt ?? artPrompt(actor)
    }} : prior});
  }
  const image=createGeneratedAsset(next,{type:'character',id:actor.id,kind:'base'},asset.dataUrl,asset.meta?.prompt || '用户导入的系列立绘');
  image.cutout=asset.cutout;
  image.meta!.sourcePrompt=value;
  image.meta!.approvalMode='manual';
  const updated=confirmCharacterAsset({...next,characters:next.characters.map(c=>c.id!==actor.id ? c : {
    ...c,basePortrait:image,assetArchive:archive,artDraft:undefined,readingPose:'base' as const
  })},actor.id,'base');
  if(updated.readingPlan.designVersions[actor.id]!==undefined){
    const plan=updated.readingPlan;
    updated.readingPlan={...plan,designVersions:{...plan.designVersions,
      [actor.id]:updated.characters.find(c=>c.id===actor.id)!.visualDesign.version}};
  }
  return updated;
}

export function changeCast(input:Project,id:string,changes:SeriesChange[]){
  let book=input;
  const used=new Set<string>();
  const shots=new Set<string>();
  for(const change of changes){
    for(const ref of change.targets.filter(t=>t.book===id)){
      const actor=book.characters.find(c=>c.id===ref.actor);
      if(!actor || used.has(ref.actor))throw Error('角色已变化或被重复选择。');
      used.add(ref.actor);
      const {key,mode,image,prompt}=change;
      if(mode!=='unlink' && mode!=='draft' && book.characters.some(c=>c!==actor && actorKey(book,c)===key))
        throw Error('本作品已有同一身份的关联角色。');
      if(actor.seriesIdentity && actor.seriesIdentity!==key)throw Error('角色已有其他关联，请先解除。');
      if(mode==='look'){
        if(!image || !prompt)throw Error('缺少可用立绘或提示词。');
        const next=swapPortrait(book,actor,image,prompt);
        const updated=next.characters.find(c=>c.id===actor.id)!.basePortrait!;
        if(next!==book){
          const fingerprint=portraitSourceFingerprint(updated);
          for(const scene of book.scenes)if(scene.type==='illustration' && scene.image?.meta?.cgReferences?.some(
            r=>r.kind==='portrait' && r.ownerId===actor.id && (r.fingerprint!==fingerprint||r.assetId!==updated.meta?.id)))
              shots.add('第 '+(scene.paragraphStartIdx+1)+' 段 · '+(scene.summary || scene.id).slice(0,28));
        }
        book=next;
      }
      book={...book,characters:book.characters.map(c=>{
        if(c.id!==actor.id)return c;
        if(mode==='unlink')return {...c,seriesIdentity:undefined,seriesLocalId:crypto.randomUUID(),independentLook:true};
        if(mode==='draft')return {...c,artDraft:prompt?.trim()===artPrompt(c)?undefined:prompt?.trim()};
        const aliases=change.aliases && [
          ...(change.source.book===id ? [] : c.resolvedAliases??[]),...change.aliases
        ].filter(n=>n!==c.name);
        return {...c,seriesIdentity:key,independentLook:mode==='independent',
          resolvedAliases:aliases ? [...new Set(aliases)] : c.resolvedAliases};
      })};
      // Refresh the local inheritance cache too. Do not copy the source
      // book's role/photo, story evidence, or character approval versions.
      const current=book.characters.find(c=>c.id===ref.actor)!;
      if(mode==='look' && book.series)book={...book,series:{...book.series,
        cast:book.series.cast.map(m=>m.key===key ? {...m,base:current.basePortrait,
          prompt:artPrompt(current),expressions:{},aliases:current.resolvedAliases ?? m.aliases} : m)}};
    }
  }
  if(!used.size)throw Error('未选择任何角色。');
  return {book:{...book,updatedAt:new Date().toISOString()},shots:[...shots]};
}

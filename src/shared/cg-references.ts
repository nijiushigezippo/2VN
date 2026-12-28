import type { CgReference, Project, Scene, VisualAsset } from './schema';
import { castForShot, shotEnd, shotPeople } from './cg-cast';
import { compileSceneTimeline, timelineAt, withTimelineScan } from './presentation-scene';
import { assetRevealDecision } from './background-presentation';
import { portraitSourceFingerprint, assetSourceFingerprint } from './portrait-cutout';
import { characterPortraitDescription } from './reading-quality';
import { basePortraitAppearanceFacts, getReadableSceneImage, resolveApprovedBase } from './visual-workflow';

export function shotBackground(book: Project, scene: Scene, timeline?: ReturnType<typeof compileSceneTimeline>) {
  if (scene.cgBackground === 'off') return;
  const span = scene.cgBackground ? null : timelineAt(timeline ?? compileSceneTimeline(book),Math.max(0,shotEnd(book,scene)-1));
  if (span && (span.frame !== (scene.narrativeFrame ?? 'current') || span.kind === 'blank' || span.kind === 'unknown')) return;
  const id = scene.cgBackground ?? span?.sceneId;
  return id ? book.scenes.find(s=>s.type==='background' && s.id===id && s.paragraphStartIdx<=scene.paragraphStartIdx) : undefined;
}

type Input = { asset: VisualAsset; stamp: CgReference };
function input(asset: VisualAsset, kind: CgReference['kind'], ownerId: string): Input {
  return {asset,stamp:{kind,ownerId,assetId:asset.meta?.id,fingerprint:portraitSourceFingerprint(asset)}};
}

export function referenceRoles(book:Project, scene:Scene, roles=castForShot(book,scene)) {
  return [...roles].sort((a,b)=>Number(a.importance==='supporting')-Number(b.importance==='supporting')).slice(0,3);
}

// A photo is never a fallback for a missing base. Only a one-request selection
// accepted in the main process may replace a base with a personal photo.
export function cgPlan(book:Project, scene:Scene, photos: readonly string[] = []) {
  const people = shotPeople(book,scene);
  const cast = castForShot(book,scene);
  const selected = referenceRoles(book,scene,cast);
  const refs: Input[] = [];
  const directions: string[] = [];
  const privateImages = new Set(book.characters.flatMap(c=>c.readingRole?.photo ? [portraitSourceFingerprint(c.readingRole.photo)] : []));
  const eligible = (asset: VisualAsset) => asset.meta?.status==='approved' &&
    !asset.meta.prompt.startsWith('用户导入') && !asset.meta.prompt.startsWith('用户确认的已有') && !privateImages.has(portraitSourceFingerprint(asset));
  const actors = selected.map(role=>{
    const actor = book.characters.find(c=>c.id===role.characterId)!;
    const name = people.find(c=>c.id===actor.id)!.name;
    const photo = photos.includes(actor.id) && actor.readingRole?.photo;
    const base = resolveApprovedBase(book,actor);
    // The design window can end later than this scene. Check the evidence used
    // for this base, not the date at which its analysis window was closed.
    const safe = basePortraitAppearanceFacts(actor).every(f=>f.evidenceParagraphIds.some(id=>Number(id.slice(2)) <= scene.paragraphStartIdx));
    const ref = photo ? input(photo,'photo',actor.id) :
      base && safe && eligible(base) ? input(base,'portrait',actor.id) : undefined;
    const duplicate = ref && refs.some(r=>r.stamp.fingerprint===ref.stamp.fingerprint);
    const number = ref && !duplicate ? refs.push(ref) : undefined;
    const description = !ref && safe && actor.visualDesign.status==='approved' ?
      characterPortraitDescription(actor.visualDesign).slice(0,180) : '';
    directions.push([number ? '图'+number+'对应'+name : name,role.importance==='primary'?'主要人物':'次要人物',
      role.position,role.action,description].filter(Boolean).join('，'));
    const reason = duplicate ? '重复立绘，仅用文字' : !base ? '尚无已确认立绘' : !safe ? '避免提前揭示外貌' : '本地图片不自动上传';
    return {role,name,number,reason:number ? '' : reason};
  });
  const background = shotBackground(book,scene);
  const art = getReadableSceneImage(book,background ?? null);
  if (background && art && eligible(art) && assetRevealDecision(book,background,art,shotEnd(book,scene)).allowed) {
    directions.push('图'+refs.push(input(art,'background',background.id))+'只参考空间、材质与光线，忽略其中人物，按本镜头重新构图');
  }
  const direction = assetSourceFingerprint(JSON.stringify([cast.map(r=>[r.characterId,r.importance,r.action,r.position]),scene.cgBackground]));
  return {actors,background,refs,direction,directions};
}

export function cgPrompt(prompt:string, plan:ReturnType<typeof cgPlan>) {
  const core=prompt.split('\n').filter(line=>!line.startsWith('角色视觉设定：')).join('\n');
  if (!plan.directions.length) return core;
  const identity=plan.actors.some(a=>a.number)
    ? '人物参考图仅用于保持各自的脸型、年龄、发型发色与辨识特征。不可互换身份、复制立绘姿势或底色。服装、表情、动作、景别以画面内容为准。' : '';
  return [core,...plan.directions,identity,'绘制一幅连贯的剧情画面，不拼图，不添加图号、姓名或文字。'].filter(Boolean).join('\n');
}

export function outdatedShots(book: Project) {
  const candidates=book.scenes.filter(s=>s.type==='illustration' && s.image?.meta?.cgReferences);
  return !candidates.length ? new Set<string>() : withTimelineScan(book,()=>new Set(
    candidates.filter(s=>cgReferencesChanged(book,s)).map(s=>s.id)));
}

export function cgReferencesChanged(book:Project, scene:Scene, image=scene.image) {
  const meta=image?.meta;
  if (scene.type!=='illustration' || !meta?.cgReferences) return false;
  const original=meta.cgReferences;
  const plan=cgPlan(book,scene,original.filter(r=>r.kind==='photo').map(r=>r.ownerId));
  return (meta.cgDirection !== undefined && meta.cgDirection!==plan.direction) ||
    original.length!==plan.refs.length || original.some((r,i)=>{
      const current=plan.refs[i].stamp;
      return current.kind!==r.kind || current.ownerId!==r.ownerId || current.assetId!==r.assetId || current.fingerprint!==r.fingerprint;
    });
}

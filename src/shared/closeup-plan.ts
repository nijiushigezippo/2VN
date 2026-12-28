import { figurativeOnly, eventPage, keyEvents, recordReason, sourceFocus } from './key-events';
import { getApprovedSceneImages } from './visual-workflow';
import { isValidDataImageUrl } from './url-utils';
import { SceneSchema, type Project, type Scene } from './schema';
import { exactSourceQuoteEnd, narrativeFrameRegion } from './presentation-scene';

export type Density = NonNullable<Project['closeupDensity']>;
type Beat = NonNullable<Scene['closeupBeat']>;
export type BeatKind = Beat['kind'];
const rates = [
  [/恐怖|惊悚|灵异|鬼怪/u, 12], [/悬疑|刑侦|推理|犯罪|探案|侦探|破案|谋杀/u, 11],
  [/玄幻|冒险|奇幻|科幻/u, 10], [/武侠|历史|战争/u, 8], [/爱情|言情|恋爱/u, 6], [/日常|生活/u, 4]
] as const;

export function closeupBudget(book: Project, start = 0, end = book.novel.paragraphs.length,
  density: Density = book.closeupDensity ?? 'smart') {
  const p = book.novel.paragraphs;
  const length = Math.max(0,(p[end-1]?.end ?? 0)-(p[start]?.start ?? 0));
  const label = book.visualStyle.genre + ' ' + book.name;
  const rate = rates.find(([pattern])=>pattern.test(label))?.[1] ??
    (/凶手|凶杀|刑警|破案|命案/.test(book.novel.fullText.slice(0,3500)) ? 11 : 7);
  const factor = density === 'rich' ? 1.45 : density === 'sparse' ? 0.58 : 1;
  const spacing = Math.round(10000/(rate*factor));
  const shortBook=start===0 && end===p.length && length>=350 && length<=2800 && density!=='sparse';
  const target = length ? Math.max(shortBook?2:1,Math.round(length/spacing)) : 0;
  return { target, spacing, low:Math.floor(target*0.84), high:Math.round(target*1.12), length };
}

// Only locate visual beats locally. A model must still write and verify the actual image prompt.
const objects = /一双[\p{Script=Han}]{1,5}的手|电脑|笔记本|徽章|资料|奖章|证书|肩章|手铐|手表|行李|旗帜|信件|宿舍号码|寝室的号码|电话|红色帐篷|通风窗|血手印|铁门|木门|铁锁|锁孔|门闩|碎片|尸检报告|鞋印|脚步|床铺|窗帘|白布|纸袋|硬币|伤痕|纽扣|红线|皮箱|手电筒|镜子|车灯|衣柜|刀片|绳索|绳子|雪花|雪堆|冰块|蚊帐|帐篷|斧子|毛发|假发|档案|烟头|衣袖|窗户|铁窗|纸币|钞票|证件|钱包|指甲|指纹|脚印|痕迹|血迹|钥匙|门锁|照片|画像|纸条|信封|弹壳|凶器|录音带|档案袋|监控录像|摄像头|通风窗(?:口)?|通气窗(?:口)?|望远镜|底盘|行李箱|口袋|手套|匕首|刀刃|手枪|冰面|碎玻璃|裂痕|玫瑰|花瓣|护身符|戒指|项链|眼泪|泪珠|泪水|手指|掌心|手腕|指尖|眼眶|瞳孔|影子|人影|黑影|怪物|伤口|面具|雪人|书包|鞋子|双手|徽章|烛火|火光|残骸|宝剑|剑锋|剑光|灵石|法阵|符咒|宝藏|石碑|机关|战旗|箭矢|玉佩|秘笈|星舰|舷窗|飞船|屏幕|星空|吊坠|怀表|信纸|红绳|花束|婚纱|日记|车票|遗书|相框|玻璃瓶|手帕|印章|信物|古卷/u;
const action = /写下|接到|显示着|举着|按住|敲响|摔碎|烧毁|破裂|俯身|打破|出现在|躲进|丢下|戴着|散落|插进|披着|沾着|挂在|一层|一双|射出|扔下|抛弃|剪断|掉在|凝固|只剩|看着|爬上|翻开|亮着|摊开|坐着|跪着|变成|发出|抬起|埋在|穿过|伸手|拿起|取出|抛出|落在|发现|露出|掀开|打开|推开|握住|拿出|伸出|举起|捡起|看见|看到|递给|放进|跪在|残破|残留|沾满|染着|画着|画出|绽放|映出|划过|亮起|出现|消失|滑落|颤抖|紧握|落下|掉落|破碎|坠落|闪过|流下|涌出|吻合|摆放|躺在|站着|留下|掏出|形成|挂着|闪烁|展开|倒下|燃起|拔出|凝结|飘落|碎裂|穿着|写着|盯着|洒满|飞出|融化/u;
const shock = /突然|猛然|惊恐|愣住|惊叫|骤然|竟然|骇人|不见了|冲出|吓得|爆炸|倒塌|炸裂/u;
const clue = /痕迹|指纹|脚印|钥匙|照片|画像|纸条|门锁|血迹|通风窗|底盘|凶器|机关|印章|戒指|信物/u;
const emotion = /含泪|哭|颤抖|泪|紧握|玫瑰|心形|一颗心|拥抱|孤独|微笑|告别|思念|想念/u;
const doubt = /如果|假如|会不会|是否|也许|可能是|想象|猜测|推测|应该是|假设|要是/u;
export function beatKind(text: string, frame: Scene['narrativeFrame']): BeatKind {
  if (frame === 'dream') return 'dream';
  if (/监控|录像|摄像头/u.test(text)) return 'surveillance';
  if (frame === 'flashback' || frame === 'reported') return 'memory';
  if (/爆炸|崩塌|决战|真相大白|坠毁|万箭齐发/u.test(text)) return 'climax';
  if (shock.test(text)) return 'shock';
  return emotion.test(text) ? 'emotion' : 'clue';
}

export const beatLabels: Record<BeatKind,string> = {
  clue:'关键细节',shock:'突发瞬间',surveillance:'监控画面',memory:'回忆与转述',
  dream:'梦境',emotion:'情感细节',climax:'剧情高潮'
};

export function rateBeat(text:string, kind:BeatKind, origin:Beat['origin'], focus:string) {
  const key = clue.test(text), movement = action.test(text), surprise = shock.test(text);
  const importance = origin === 'director' || kind === 'climax' ? 25 : key || movement ? 20 : 10;
  const impact = surprise ? 20 : movement ? 15 : 6;
  const evidence = text.includes(focus) && text.length >= 10 ? 20 : 12;
  return importance + impact + evidence + (key ? 15 : 5) + (emotion.test(text) ? 10 : 3) +
    (origin === 'local' ? 5 : 10);
}

function localBeats(book: Project, start:number, end:number) {
  const result:Scene[] = [];
  for (let i=start;i<end;i++) {
    const p=book.novel.paragraphs[i];
    if (!p || p.text.length<9 || !objects.test(p.text) && !shock.test(p.text)) continue;
    let best:Scene | undefined;
    for (const part of p.text.matchAll(/[^。！？!?；;\n]+[。！？!?；;]?/gu)) {
      const sentence=part[0].trim();
      const eyewitness = /(?:我|她|他)(?:在[^。！？：:]{1,14})?(?:看到|亲眼看见|目睹)/u.test(sentence) &&
        /(?:说|证实|反映|讲述)[：:]/u.test(p.text.slice(0,part.index+sentence.length));
      if (sentence.length<8 || /光着身子|赤裸|裸体|脱光|色情片|露出私处/u.test(sentence) || (!eyewitness && /[“”「」『』]|[：:]|说[，,]|问[，,]|《|第.{1,6}章/u.test(sentence)) || doubt.test(sentence)) continue;
      const found = clue.exec(sentence) ?? objects.exec(sentence);
      if (!found || !(action.test(sentence) || shock.test(sentence) || emotion.test(sentence))) continue;
      const focus = found[0];
      if(figurativeOnly(sentence,focus)) continue;
      const quote=sentence.slice(Math.max(0,found.index-64),found.index+76);
      const evidence={paragraphId:p.id,quote};
      const at=exactSourceQuoteEnd(book,evidence);
      if (at===null) continue;
      const frame=narrativeFrameRegion(book,i,at) ?? 'current';
      if (frame==='mentioned') continue;
      const kind=eyewitness ? 'memory' : beatKind(quote,frame);
      const score=rateBeat(quote,kind,'local',focus);
      if (score<58 || (best?.closeupBeat?.score ?? 0)>=score) continue;
      best=SceneSchema.parse({
        id:'scene-'+(i*1000+950),type:'illustration',closeup:true,closeupFocus:focus,
        paragraphStartIdx:i,paragraphEndIdx:i+1,narrativeFrame:frame,evidenceRefs:[evidence],
        summary:beatLabels[kind]+' · '+focus,requiredObjects:objects.test(focus)?[focus]:[],
        cgPresentation:kind==='climax'?'full':kind==='memory'||kind==='dream'?'overlay':'closeup',
        closeupBeat:{kind,score,origin:'local',reviewed:false}
      });
    }
    if (best) result.push(best);
  }
  return result;
}

export function eventCoverage(book:Project,events:Scene[]) {
  const known=new Map<number,Scene[]>();
  for(const scene of book.scenes) if(scene.type==='illustration' && scene.closeup) {
    const i=scene.paragraphStartIdx;
    known.set(i,[...(known.get(i)??[]),scene]);
  }
  const important=events.filter(s=>s.closeupBeat!.score>=75);
  let planned=0,ready=0;
  const gaps:Scene[]=[];
  for(const event of important) {
    const found=known.get(event.paragraphStartIdx)?.filter(s=>matchesEvent(s,event));
    if(found?.length) planned++;
    if(found?.some(s=>getApprovedSceneImages(book,s).some(asset=>isValidDataImageUrl(asset.dataUrl)))) ready++;
    else gaps.push(event);
  }
  return {total:important.length,planned,ready,gaps};
}

function matchesEvent(s:Scene,event:Scene) {
  const quote=s.evidenceRefs[0]?.quote, focus=event.closeupFocus!;
  if(!quote || !sourceFocus(quote,focus) || !event.evidenceRefs[0].quote.includes(quote) &&
    !quote.includes(event.evidenceRefs[0].quote)) return false;
  if(s.closeupBeat?.event) return s.closeupBeat.event.stage===event.closeupBeat!.event!.stage &&
    s.closeupBeat.event.thread===event.closeupBeat!.event!.thread;
  return event.evidenceRefs[0].quote.includes(quote) && !!sourceFocus(s.closeupFocus||s.prompt,focus);
}

function occupiedPages(book:Project,rows:Scene[]) {
  const locked=new Set<number>(),pages=new Set<string>();
  const key=(s:Scene)=>s.paragraphStartIdx+'-'+eventPage(book,s);
  function add(s:Scene) {
    if(!s.closeupBeat?.event || s.promptStatus==='rejected' || s.promptStatus==='edited' ||
       s.artDraft!==undefined || eventPage(book,s)<0) locked.add(s.paragraphStartIdx);
    pages.add(key(s));
  }
  rows.forEach(add);
  return {add,has:(s:Scene)=>locked.has(s.paragraphStartIdx)||pages.has(key(s))};
}

export function planCloseups(book:Project,start:number,end:number,density:Density,proposals:Scene[]=[],includeLocal=true) {
  const budget=closeupBudget(book,start,end,density);
  const existing=book.scenes.filter(s=>s.type==='illustration');
  const occupied=occupiedPages(book,existing);
  const short=budget.length<=2800 && start===0 && end===book.novel.paragraphs.length;
  const left=Math.max(0,Math.min(budget.target-existing.filter(s=>s.paragraphStartIdx>=start && s.paragraphStartIdx<end).length,
    closeupBudget(book,0,book.novel.paragraphs.length,density).target-existing.filter(s=>s.closeup).length));
  const events=includeLocal ? keyEvents(book,start,end) : [];
  const pageKey=(s:Scene)=>s.paragraphStartIdx+'-'+eventPage(book,s);
  const byIndex=new Map(events.map(s=>[pageKey(s),s]));
  const pool=proposals.map(s=>{
    const event=byIndex.get(pageKey(s));
    // Keep the model's composition only when it shares the exact instant of a grounded event.
    if(!event || !s.closeupBeat || !matchesEvent(s,event) ||
      !s.evidenceRefs[0].quote.endsWith(event.evidenceRefs[0].quote)) return s;
    return {...s,cgPresentation:event.cgPresentation,closeupBeat:{...event.closeupBeat!,origin:s.closeupBeat.origin}};
  });
  pool.push(...events);
  if(includeLocal && left>0) pool.push(...localBeats(book,start,end));
  const reasons:Record<string,number>={};
  const accepted:Scene[]=[],ids=new Set(book.scenes.map(s=>s.id));
  const position=(s:Scene)=>(s.evidenceRefs[0] && exactSourceQuoteEnd(book,s.evidenceRefs[0])) ??
    book.novel.paragraphs[s.paragraphStartIdx]?.start ?? 0;
  const neighbors=new Map<number,Scene[]>();
  function remember(s:Scene) {
    const slot=Math.floor(position(s)/budget.spacing);
    const group=neighbors.get(slot)??[];
    group.push(s);neighbors.set(slot,group);
  }
  existing.forEach(remember);
  const bySlot=new Map<number,Scene[]>();
  const ranked:Scene[]=[];
  const base=book.novel.paragraphs[start]?.start ?? 0;
  for(const s of pool) {
    const i=s.paragraphStartIdx,ref=s.evidenceRefs[0];
    if(i<start || i>=end || !ref || exactSourceQuoteEnd(book,ref)===null || !s.closeupBeat) {
      recordReason(reasons,'anchor');continue;
    }
    if(s.narrativeFrame==='mentioned') {recordReason(reasons,'frame');continue;}
    if(occupied.has(s)) {recordReason(reasons,'occupied');continue;}
    if(s.closeupBeat.score<60) {recordReason(reasons,'weak');continue;}
    ranked.push(s);
  }
  const chains=new Set([...events,...existing].flatMap(s=>{
    const e=s.closeupBeat?.event;
    return e?.prior.length ? [e.thread] : [];
  }));
  const payoffs=new Set(events.filter(s=>s.closeupBeat!.event!.stage==='reveal' &&
    s.closeupBeat!.event!.prior.length>=2).map(s=>s.closeupBeat!.event!.thread));
  const priority=(s:Scene)=>{
    const beat=s.closeupBeat!,event=beat.event;
    if(!event) return Math.min(89,beat.score);
    // Complete three-stage arcs outrank isolated reactions. With one or two slots
    // reserve the payoff, then the concealment; chronological sorting comes later.
    if(payoffs.has(event.thread)) return event.stage==='reveal'?250:event.stage==='conceal'?249:248;
    if(beat.score>=90) return 120+beat.score+(event.stage==='reveal'?10:0);
    if(chains.has(event.thread)) return 110+(event.stage==='conceal'?2:1);
    return beat.score;
  };
  ranked.sort((a,b)=>priority(b)-priority(a) ||
    (short && left===1 ? position(b)-position(a) : 0));
  for(const s of ranked) {
    const slot=Math.floor((position(s)-base)/budget.spacing);
    const group=bySlot.get(slot)??[];
    group.push(s);bySlot.set(slot,group);
  }
  // Reserve S moments and linked stages before sharing the remaining slots across the text.
  const order=ranked.filter(s=>priority(s)>=110);
  const ordinary=[...bySlot.values()].map(group=>group.filter(s=>priority(s)<110));
  for(let n=0,groups=ordinary;groups.length;n++) {
    groups=groups.filter(g=>g.length>n);
    for(const group of groups) order.push(group[n]);
  }
  const name=(s:Scene)=>s.closeupFocus || s.requiredObjects[0] || objects.exec(s.evidenceRefs[0]?.quote ?? '')?.[0];
  function exclude(s:Scene) {
    if(occupied.has(s)) return 'duplicate';
    if(accepted.length>=left) return 'budget';
    const pos=position(s),slot=Math.floor(pos/budget.spacing);
    const event=s.closeupBeat!.event;
    const near=s.closeupBeat!.kind==='climax'||shock.test(s.evidenceRefs[0].quote)?0.23:0.43;
    for(let j=slot-2;j<=slot+2;j++) for(const prev of neighbors.get(j)??[]) {
      const prior=prev.closeupBeat?.event;
      if(event && prior?.thread===event.thread && prior.stage!==event.stage) continue;
      const distance=Math.abs(pos-position(prev))/budget.spacing;
      if(name(s) && name(prev)===name(s) && distance<2 &&
         !(event && prior && event.stage!==prior.stage && distance>=0.23)) return 'duplicate';
      if(distance<near && !(event && s.closeupBeat!.score>=(short?75:90))) return 'spacing';
    }
  }
  for(const s of order) {
    const reason=exclude(s);
    if(reason) {recordReason(reasons,reason);continue;}
    let id=s.id,suffix=951;
    while(ids.has(id)) id='scene-'+(s.paragraphStartIdx*1000+suffix++);
    accepted.push({...s,id});ids.add(id);occupied.add(s);remember(s);
  }
  return {budget,candidates:pool.length,events,reasons,scenes:accepted.sort((a,b)=>a.paragraphStartIdx-b.paragraphStartIdx || position(a)-position(b))};
}

export function attachCloseups(book:Project, additions:Scene[], density:Density): Project {
  const plan=book.readingPlan, ids=new Set(book.scenes.map(s=>s.id));
  const occupied=occupiedPages(book,book.scenes.filter(s=>s.type==='illustration'));
  const fresh=additions.filter(s=>{
    if(ids.has(s.id) || occupied.has(s)) return false;
    ids.add(s.id);occupied.add(s);return true;
  });
  const deferred=fresh.filter(s=>s.paragraphStartIdx>=plan.startIdx && s.paragraphStartIdx<plan.endIdx).map(s=>s.id);
  return {...book,closeupDensity:density,scenes:[...book.scenes,...fresh].sort((a,b)=>a.paragraphStartIdx-b.paragraphStartIdx),
    readingPlan:plan.status==='approved' && deferred.length ? {...plan,deferredSceneIds:[...(plan.deferredSceneIds??[]),...deferred]} : plan};
}

/** Narrative offsets, never image count alone, determine pacing across chapter and analysis boundaries. */
export function closeupRhythm(book: Project, additions: Scene[] = [], density = book.closeupDensity ?? 'smart') {
  const size = Math.max(1,book.novel.fullText.length);
  const bars = Array.from({length:16},()=>({existing:0,added:0}));
  const positions = [0,size];
  const blocks = new Set(additions);
  const list = [...book.scenes,...additions].filter(s=>s.type==='illustration' && s.closeup);
  for (const row of list) {
    const offset = book.novel.paragraphs[row.paragraphStartIdx]?.start;
    if (offset===undefined) continue;
    positions.push(offset);
    const bar=bars[Math.min(bars.length-1,Math.floor(offset/size*bars.length))];
    if (blocks.has(row)) bar.added++; else bar.existing++;
  }
  positions.sort((a,b)=>a-b);
  const threshold = closeupBudget(book,0,book.novel.paragraphs.length,density).spacing*2.5;
  let longest = 0, gaps = 0;
  for (let i=1;i<positions.length;i++) {
    const distance=positions[i]-positions[i-1];
    if (distance>threshold) gaps++;
    longest=Math.max(longest,distance);
  }
  return {bars,longest,gaps};
}

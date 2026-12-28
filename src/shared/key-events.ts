import { RENPY_SAY_MAX_CHARS, renpySourceReadingEnds } from './reading-pages';
import { SceneSchema, type Project, type Scene, type SceneEvidenceRef } from './schema';
import { exactSourceQuoteEnd, narrativeFrameRegion } from './presentation-scene';

type Beat = NonNullable<Scene['closeupBeat']>;
type Event = NonNullable<Beat['event']>;
type Category = Event['category'];
export const eventLabels:Record<Category,string>={
  horror:'恐怖揭露',debut:'首次现身',vista:'壮观场景',suspense:'悬念铺垫',discovery:'关键发现',
  twist:'剧情反转',danger:'生死危机',emotion:'情感转折',hero:'人物高光',wonder:'世界奇观'
};
export const stageLabels={setup:'建立',conceal:'遮掩',reveal:'揭露',moment:'瞬间'};
export function eventGrade(score:number) {
  return score>=90?'S':score>=75?'A':score>=60?'B':score>=40?'C':'D';
}
export const reasonLabels:Record<string,string>={
  anchor:'引文缺失、重复或顺序错误',range:'超出分析范围',structure:'候选结构错误',focus:'主体无证据',
  frame:'仅提及或推测',occupied:'已有画面或保留稿',spacing:'间隔过近',duplicate:'重复主体或阶段',
  budget:'预算已满',review:'提示词待重写',service:'导演未返回结果',weak:'视觉依据不足'
};
export function recordReason(counts:Record<string,number>,reason:string) {
  counts[reason]=(counts[reason]??0)+1;
}

// Variants share a referent, never a reveal offset. Always return a literal source span.
const variants=[
  /(?:白纸糊裱的)?纸(?:扎(?:成)?的?|糊的)?(?:女|男)?人(?:偶)?/u,
  /(?:木制的?|木头|木)(?:人偶|偶|假人)/u, /稻草(?:扎成的|扎的)?人/u,
  /(?:堆成的)?雪人/u, /(?:面具|假面)/u, /(?:相片|照片)/u, /(?:玉坠|玉佩吊坠)/u
];
export function hasMaterialFocus(focus:string) {
  return variants.some(re=>re.exec(focus)?.[0]===focus);
}

export function sourceFocus(quote:string,focus:string) {
  if (quote.includes(focus)) return focus;
  const family=variants.find(re=>re.exec(focus)?.[0]===focus);
  return family?.exec(quote)?.[0];
}
const make=/扎了|扎成|糊成|画上|画好|做成|制成|雕成|刻成|堆了|堆成|缝成|拼成|拼出|装扮成|扮作|伪装成|打扮成|铸成|锻成|编成/u;
const hide=/盖了|盖上|遮住|遮掩|蒙上|藏在|藏进|藏到|藏好|埋进|塞进|掩住|包好|裹住|锁进|冒充|假扮|替换|掉包/u;
const expose=/原来是|竟是|居然是|竟然是|分明是|却是|赫然|竟然|才发现|才看清|露出真|真面目|揭开|掀开|扯下|撕下|摘下|吓死|吓得|——是|猛地睁|睁开了眼|活了过来/u;
const dread=/屍|吓|惊恐|毛骨悚然|白脸|直勾勾|惨白|僵硬|尸|骷髅|诡异|怪脸|鬼脸|惊叫|一动不动|狞笑|倒吸|冷汗/u;
const discover=/取起|取下|摸出|取了出来|提了出来|发现|发觉|看见|看清|看出|看到了|看去|一看|一瞧|看时|瞧见|望见|只见|找到|认出|辨认|露出|翻开|翻出|映入|露在|打开|取出|掏出|捡起|拾起|捧出|亮出|拂开|显出|现出|浮现|勘察/u;
const peril=/刺去|刺出|追杀|冲刺|掷向|劈下|飞扑|扑向|扑来|冲向|坠入|爆炸|坍塌|崩塌|坠落|跌倒|摔倒|倒地|淹没|吞没|倒下|咬住|撕咬|厮杀|搏斗|刺向|砍下|斩下|砍去|滚下|挣扎|翻倒|炸开|逼近|悬在半空/u;
const care=/搀着|扶着|扶起|扶住|搀扶|攀着|攀住|抱了|抱着|抱起|背起|护着|托起|跪下|抱回|拉起|牵起|递到/u;
const exchange=/排出|摆出|摊出|数出|甩出|撒出|交出|递出|塞给|交给|掏出|摸出/u;
const hero=/纵身|挺身|跃起|飞身|举剑|挥剑|拔剑|挡在|护住|拼命|奋力|攀着|爬上|搀扶|搀着|扶起|扶着|跪下|伸手接住|背起|救起|拖出|接住|抱起|抱着|递过|递给|放下|掷出|抛出|推开|挽住/u;
const feeling=/眼泪|流泪|泪水|泪珠|热泪|泪光|眼眶|颤抖|发抖|泣不成声|痛哭|流下泪|哭了|拥抱|紧紧抱|紧握|吻了|诀别|跪在|背影|告别|挥手|再也没|含着泪|红了眼/u;
const vista=/豁然开朗|拔地而起|高耸入云|直入云霄|铺天盖地|一望无际|漫山遍野|遮天蔽日|映入眼帘|尽收眼底|万丈光芒|万马奔腾|腾空而起|拔地而出|横亘|冲天而起|裂开一道|忽逢|忽见|骤然亮/u;
const wonder=/巨龙|神殿|宫殿|巨塔|巨兽|地宫|仙境|异兽|星河|星云|飞船|星舰|行星|飞龙|火龙|金龙|奇光|天门|光柱|幽灵|怪兽|怪物|巨蛇|鬼影|黑洞|极光|浮空|凌空|腾空|漂浮|悬浮|飞碟/u;
const prop=/浮[尸屍]|遗体|骸骨|尸骨|骨头|棺木|钢叉|银两|银子|银元|铜钱|大钱|钞票|纸币|钱包|钱袋|铜板|银票|金子|礼物|信物|手绢|手帕|手掌|两手|两脚|满手|剑柄|剑靶|刀柄|剑匣|宝刀|雪人|纸人|人偶|木偶|假人|雕像|塑像|面具|铜镜|画像|皮囊|替身|傀儡|玩偶|布偶|娃娃|棺材|石棺|箱子|盒子|包裹|匣子|遗书|信封|密信|残书|古书|卷轴|照片|相片|画像|证据|足迹|脚印|指纹|血迹|刻痕|刀痕|字迹|字缝|裂缝|痕迹|戒指|吊坠|项链|玉佩|钥匙|机关|暗门|暗道|密室|宝剑|长剑|青剑|匕首|宝石|明珠|尸体|头颅|人头|人脸|人影|黑影|怪物|影子|眼睛|双手|老鼠|巨鼠|蛇头|火焰|火光|石碑|铜鼎|金鼎/u;
const surprise=/突然|忽然|猛然|猛地|陡然|骤然|从未见过|第一次|初次|从天而降|大吃一惊|大惊|惊呆|惊叫|愣住/u;
const doubt=/没有.{0,4}(?:爬|跳|走|拿|举|抱|出)|分析认为|初步判定|鉴定结果|推断|推测|假定|怀疑是|没有经过|不能确定|决不能|如果|假如|设想|也许|会不会|假设|猜测|要是|万一|可能是|梦见过|是不是|想象|比方说|据说|传说中|似乎是|应该是|说不定|恐怕是|打算|准备要|不曾|并没有|没(?:有)?(?:看见|发现|看到|找到|认出)|[？?]/u;
const comparison=/(?:仿佛|彷佛|彷彿|好似|(?<!图|画|雕|塑|人|影|肖)像是?|宛如|犹如|如同)(?:[一二三四两几\d]+[个座只头具道张颗条枚朵把块]?)?/u;
export function figurativeOnly(source:string,focus:string) {
  const match=comparison.exec(source);
  if(!match) return false;
  const tail=source.slice(match.index+match[0].length).split(/[，。；！？]/u)[0];
  return tail.includes(focus) && !source.slice(0,match.index).includes(focus);
}

// Relations that remain visually meaningful even when the object is new to the vocabulary.
const exchangeSequence=/(?:抢过|递给|拿出|扯下|抓起|夺过|交到|取出|掏出|摊开).{1,40}(?:裹|递|塞|抢|抛|交|接过|还给|扔|撕|摔|掷|举|放到)/u;
const absence=/(?:忽然|竟|突然|如今|此刻|转眼|却|竟然).{0,8}(?:全都?|一个也)?(?:不见了|消失了|不翼而飞|空无一人|无影无踪|空空如也)|(?:再也没有|全没有).{0,20}(?:踪迹|踪影|影子)/u;
const feat=/(?:取|举|拿|提|挽|挥|执|抽|拾).{1,25}(?:置[於于]|覆其|穿过|对准|瞄准|架在|搭在).{1,36}(?:而|入|出|中|落|穿|过|破|断)|(?:射箭|发矢|拉弓|射出).{0,14}(?:中|穿|破|落)/u;
const emergence=/(?:原来有|竟有|分明有|赫然有|忽然有|却有|突然有|冒出|钻出|飞出|窜出|跳出)(?:了)?[一二三四五六七八九十几两](?:个|只|片|道|圈|束|团|条|头|匹|朵|层|座|枚|缕|阵|幅|抹|双|对|排|行)/u;
const physicalChange=/合上(?:了)?盖|碎成|碎裂|跌碎|砸碎|破成|摔破|四分五裂|裂成|烧成|化为灰|撕成|断成|塌了|合上盖|忽然断|突然断/u;
const entrance=/(?:走来|进门|走进|进来|现身|露面|站在门口).{0,34}(?:都站|纷纷|齐刷刷|沉默|惊呼|起身|让开|转过头|迎上|望向|看向)/u;
const landscape=/月色|月光|霞光|晨光|暮色|夕阳|朝阳|晚霞|星光|银河|灯火|夜色|雾气|风雪|闪电/u;
const spatial=/朦胧|弥漫|笼罩|照在|映在|洒在|铺满|倒映|照亮|两岸|海面|水面|水气|群山|江面|天边/u;
const discoveryAction=/触着|触到|摸到|挖起|挖出|掘出|掘到|掏出|捞起|捞出|捞将|取出|打开/u;
const examination=/仔细|察看|细看|端详|打量|古怪|奇怪|异常|一排|形状|形的|松脆|坚硬/u;
const changed=/先前|从前|当年|过去|记忆中|昔日|原本/u;
const contrast=/变作|变成|变得|如今|皱纹|苍老|白发|认不出|再也认|不敢认/u;
const sharedAction=/(?:大家|一齐|几个|众人|孩子们|伙伴们|一同|一起).{0,50}(?:生火|点火|围坐|围着|搭起|抬起|摘了|煮|分吃|抛入|划船|摇船|奔跑|唱歌)/u;

type Cue={category:Category;stage:Event['stage'];key:string;focus:string};
function classify(text:string):Cue|undefined {
  const family=variants.findIndex(re=>re.test(text));
  const subject=variants[family]?.exec(text)?.[0] ?? prop.exec(text)?.[0] ?? wonder.exec(text)?.[0];
  const key=family>=0?'v'+family:subject;
  const surpriseSeen=surprise.test(text), discovery=discover.test(text), fearful=dread.test(text);
  const cue=(category:Category,trigger:RegExp,stage:Event['stage']='moment'):Cue=>{
    const focus=subject ?? trigger.exec(text)![0].slice(0,16);
    return {category,stage,focus,key:key ?? focus};
  };
  if(subject && figurativeOnly(text,subject)) return;
  if(absence.test(text)) return cue('twist',absence,'reveal');
  if(emergence.test(text)) return cue('debut',emergence,'reveal');
  if(exchangeSequence.test(text) || feat.test(text)) return cue('hero',feat.test(text)?feat:exchangeSequence);
  if(physicalChange.test(text)) return cue('twist',physicalChange,'reveal');
  if(entrance.test(text)) return cue('debut',entrance);
  if(landscape.test(text) && spatial.test(text) && !comparison.test(text)) return cue('vista',landscape);
  if(sharedAction.test(text)) return cue('hero',sharedAction);
  if(discoveryAction.test(text) && examination.test(text)) return cue('discovery',discoveryAction);
  if(changed.test(text) && contrast.test(text)) return cue('emotion',contrast);
  if(subject && hide.test(text) && !expose.test(text)) return cue('suspense',hide,'conceal');
  if(subject && make.test(text) && !expose.test(text)) return cue('debut',make,'setup');
  if((subject || discovery) && (expose.test(text) || fearful && discovery && !/脸上.{0,8}(?:现出|露出)/u.test(text) || /原来|竟用|竟有|竟在/u.test(text)))
    return cue(fearful?'horror':'twist',expose.test(text)?expose:discover,'reveal');
  if(vista.test(text)) return cue(wonder.test(text)?'wonder':'vista',vista);
  if(peril.test(text)) return cue('danger',peril);
  if(wonder.test(text) && (discovery || surpriseSeen || /出现|飞来|升起|亮起|飞出/u.test(text))) return cue('wonder',wonder);
  if(exchange.test(text) && subject) return cue('discovery',exchange);
  if(care.test(text) && /走|回|囘|爬|起|上|下|手|脚|臂|老人|女人|孩子/u.test(text)) return cue('emotion',care);
  if(feeling.test(text) && !/不能忘记|难忘|想起|记得|忘不了/u.test(text)) return cue('emotion',feeling);
  if(hero.test(text)) return cue('hero',hero);
  if(subject && (discovery || surpriseSeen)) return cue(surpriseSeen?'debut':'discovery',discover);
  if(discovery && surpriseSeen) return cue('discovery',discover);
  return;
}

function visualScores(text:string,cue:Cue,linked:boolean,first:boolean):Event['scores'] {
  const payoff=cue.stage==='reveal', staged=cue.stage!=='moment', intense=dread.test(text)||surprise.test(text);
  const concrete=linked || !payoff || cue.category==='horror' || physicalChange.test(text) ||
    emergence.test(text) || absence.test(text) || prop.test(text) || wonder.test(text);
  const turn=payoff && concrete || ['danger','wonder'].includes(cue.category);
  const clue=prop.test(text)||wonder.test(text), emotional=cue.category==='emotion';
  const gesture=care.test(text) && emotional && !/正抱着|站着|静静/u.test(text) || exchange.test(text) && clue;
  const decisive=exchangeSequence.test(text) || feat.test(text) || physicalChange.test(text) || entrance.test(text) || sharedAction.test(text) ||
    discoveryAction.test(text) && examination.test(text) || changed.test(text) && contrast.test(text) ||
    landscape.test(text) && spatial.test(text) || gesture || discover.test(text) && clue && /捏着|提了出来|亮出|举起|握住|取出/u.test(text) || /咬住|厮杀|搏斗|撕咬/u.test(text);
  return [
    turn || linked || decisive || cue.category==='vista' ? 25 : staged || emotional || clue ? 21 : 16,
    !concrete ? 11 : payoff || linked || intense || decisive ? 20 : staged || clue ? 17 : 12,
    turn || vista.test(text) || decisive ? 20 : staged || intense ? 17 : 14,
    !concrete ? 8 : payoff ? 15 : linked || staged || intense || decisive || cue.category==='vista' ? 13 : clue || turn ? 10 : 6,
    first || linked ? 10 : 4,
    emotional || intense || turn || exchangeSequence.test(text) && /抢|夺|扯|撕/u.test(text) ? 10 : staged || hero.test(text) ? 7 : 4
  ];
}

type Link={idx:number;thread:string;stage:Event['stage'];refs:SceneEvidenceRef[]};
function eventScene(book:Project,i:number,ref:SceneEvidenceRef,cue:Cue,threads:Map<string,Link>) {
  const at=exactSourceQuoteEnd(book,ref);
  if(at===null) return;
  const frame=narrativeFrameRegion(book,i,at) ?? 'current';
  if(frame==='mentioned') return;
  const key=frame+'-'+cue.key;
  const seen=threads.get(key);
  const last=seen && i-seen.idx<=12 && seen.idx<i ? seen : undefined;
  const linked=!!last && (last.stage==='setup' && (cue.stage==='conceal'||cue.stage==='reveal') ||
    last.stage==='conceal' && cue.stage==='reveal');
  const prior=linked ? last!.refs : [];
  const scores=visualScores(ref.quote,cue,linked,!last);
  const thread=linked ? last!.thread : ref.paragraphId+'-'+key;
  if (!last || linked || cue.stage==='setup' || last.stage==='moment')
    threads.set(key,{idx:i,thread,stage:cue.stage,refs:[...prior,ref].slice(-2)});
  const {category,stage,focus}=cue;
  const score=scores.reduce((a,b)=>a+b,0);
  const kind:Beat['kind']=frame==='dream'?'dream':frame!=='current'?'memory':
    stage==='reveal'||category==='wonder'||category==='vista'?'climax':category==='danger'?'shock':category==='emotion'?'emotion':'clue';
  return SceneSchema.parse({
    id:'scene-'+(i*1000+950),type:'illustration',closeup:true,closeupFocus:focus,
    paragraphStartIdx:i,paragraphEndIdx:i+1,narrativeFrame:frame,evidenceRefs:[ref],
    summary:eventLabels[category]+' · '+focus,
    cgPresentation:kind==='climax'?'full':frame!=='current'?'overlay':'closeup',
    closeupBeat:{kind,score,origin:'local',reviewed:false,event:{category,stage,thread,prior,scores}}
  });
}

// Cache source-only page cuts, never the mutable set of selected images.
const pageCuts=new WeakMap<Project['novel']['paragraphs'][number],number[]>();
export function eventPage(book:Project,s:Scene) {
  const p=book.novel.paragraphs[s.paragraphStartIdx],ref=s.evidenceRefs[0];
  const at=ref && exactSourceQuoteEnd(book,ref);
  if(!p || at==null || p.id!==ref.paragraphId) return -1;
  if(p.text.length<=RENPY_SAY_MAX_CHARS && !/[“”「」『』：]/u.test(p.text)) return 0;
  let cuts=pageCuts.get(p);
  if(!cuts) {cuts=renpySourceReadingEnds(p.text);pageCuts.set(p,cuts);}
  return cuts.findIndex(c=>p.start+c>=at);
}

export function keyEvents(book:Project,start:number,end:number) {
  const threads=new Map<string,Link>();
  const out:Scene[]=[];
  const paragraphs=book.novel.paragraphs;
  for(let i=Math.max(0,start-12);i<Math.min(end,paragraphs.length);i++) {
    const p=paragraphs[i];
    if(/^\s*(?:第.{1,10}[章回卷节]|序章|尾声|引子)/u.test(p.text)) {threads.clear(); continue;}
    const pages=new Map<number,Scene>();
    // Skip quoted speech including subsequent sentences inside the same utterance.
    let inSpeech=false;
    for(const m of p.text.matchAll(/[“”「」『』]|[^。！？!?；;“”「」『』\n]+[。！？!?；;]?/gu)) {
      if(/^[“「『]$/u.test(m[0])) {inSpeech=true;continue;}
      if(/^[”」』]$/u.test(m[0])) {inSpeech=false;continue;}
      if(inSpeech) continue;
      const quote=m[0].trim().replace(/^.{0,60}(?:(?:图画|画面|景象|情景|场面|景色)(?:来|是)?|(?:仔细|靠着|往|朝|向).{0,15}(?:看|望|瞧))[：:]/u,'').split(/(?:，|,)(?:心里想|心想|打算|准备要|要是|假如|推说|想象)/u)[0]
        .replace(/(?:，[^，。]{0,12}(?:说|问|道))?[：:]$/u,'')
        .replace(/(?:说|问|道)[，,]$/u,'');
      if(quote.length<6 || /[：:]|说[，,]|问[，,]|赤裸|裸体|脱光|色情片|露出私处|光着身子/u.test(quote) || doubt.test(quote)) continue;
      const cue=classify(quote);
      if(!cue || figurativeOnly(quote,cue.focus)) continue;
      const index=quote.indexOf(cue.focus);
      // Keep the literal inscription at the end of a discovery, not an unrelated next sentence.
      const after=p.text.slice(m.index+m[0].length,m.index+m[0].length+64);
      const inscription=/(?:写着|刻着|印着|绣着|题着|写的是|个字是)[^。！？]{0,10}$/u.test(quote) ?
        /^[“「『][^“”「」『』\n]{1,24}[”」』]/u.exec(after)?.[0] : undefined;
      const panorama=cue.category==='vista' && quote.length<18 ?
        /^[^“”「」『』。！？：:]{3,28}。/u.exec(after)?.[0] : undefined;
      const span=quote+(inscription ?? (panorama && !doubt.test(panorama)?panorama:''));
      // Do not anchor a long sentence before the action or truncate its payoff.
      if(span.length>275 && index<span.length-275) continue;
      const ref={paragraphId:p.id,quote:span.slice(-275)};
      const row=eventScene(book,i,ref,cue,threads);
      if(!row || i<start) continue;
      const page=eventPage(book,row),best=pages.get(page);
      if(!best || row.closeupBeat!.score>best.closeupBeat!.score) pages.set(page,row);
    }
    out.push(...pages.values());
  }
  return out;
}

// The director can nominate events beyond the local vocabulary. The category has no
// authority to introduce facts. Require a literal action in the already validated anchor.
export function directedEvent(book:Project,scene:Scene,category:Category,stage:Event['stage'],action:string) {
  const ref=scene.evidenceRefs[0],beat=scene.closeupBeat;
  if(!beat || !ref || !scene.closeupFocus || !ref.quote.includes(action) || action===scene.closeupFocus ||
     doubt.test(ref.quote) || figurativeOnly(ref.quote,action)) return scene;
  const cue={category,stage,key:scene.closeupFocus,focus:scene.closeupFocus};
  const source=eventScene(book,scene.paragraphStartIdx,ref,cue,new Map());
  if(!source) return scene;
  const event=source.closeupBeat!.event!;
  // Director evidence boosts grounded actions, without accepting a self-reported score.
  event.scores[0]=25;
  event.scores[1]=Math.max(17,event.scores[1]);
  event.scores[2]=Math.max(17,event.scores[2]);
  const score=event.scores.reduce((a,b)=>a+b,0);
  return {...scene,cgPresentation:source.cgPresentation,
    closeupBeat:{...beat,kind:source.closeupBeat!.kind,score,event}};
}

export function eventDirection(scene:Scene) {
  const event=scene.closeupBeat?.event;
  if(!event) return;
  return {category:eventLabels[event.category],stage:stageLabels[event.stage],anchor:scene.evidenceRefs[0]?.quote,
    direction:absence.test(scene.evidenceRefs[0]?.quote ?? '') ? '表现消失后的空缺或原文明确留下的痕迹，不画已经消失的主体，也不推测原因。' : {
      setup:'建立主体材质、形态和正在进行的动作，保留未完成状态。',
      conceal:'以遮挡关系和人物动作制造悬念，只画当前仍可见的部分，不能透视或掀开遮盖。',
      reveal:'按原文观察者视线，首次清楚呈现揭露的主体和反常细节，保留真实材质。',
      moment:'突出决定性的动作、空间反差或表情变化。'
    }[event.stage]};
}

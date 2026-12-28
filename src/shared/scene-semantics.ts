import type { Scene } from './schema';

// Normalize for comparison only. Offsets, evidence and the resulting scene name
// always come from the unchanged source. Spatial relations are never stripped.
function placeKey(text: string) {
  return text.normalize('NFKC')
    .replace(/一[座间家处栋条所幢片辆个](?=[\p{Script=Han}])/gu,'')
    .replace(/(破旧|简陋|安静|幽暗|狭窄|空旷|废弃|老旧|宽敞|明亮|昏暗)的/gu,'$1')
    .replace(/(附近|旁边|对面|尽头|外侧|里面)的/gu,'$1');
}

export function sourcePlace(quote:string, name:string, literal?:string|null):string|undefined {
  if (name && quote.includes(name)) return name;
  if (literal && quote.includes(literal) && !oppositePlace(name,literal)) return literal;
  const key=placeKey(name);
  if (key.length < 2 || key.length>100) return;
  // Match one contiguous fragment. No edit distance, token bag or synonym
  // search: e.g. the hospital gate and its ward are different locations.
  const matches=new Set<string>();
  for(let i=0;i<quote.length;i++){
    if (quote[i].normalize('NFKC')!==key[0]) continue;
    for(let n=Math.max(2,key.length-4);n<=Math.min(100,key.length+12,quote.length-i);n++){
      const candidate=quote.slice(i,i+n);
      if (/[\s，。！？；：、]/u.test(candidate)) break;
      if (placeKey(candidate)===key) matches.add(candidate);
    }
  }
  if(matches.size===1) return [...matches][0];
}

const indoor = /地下停车场|室内|屋内|房间|办公室|会议室|教室|卧室|宿舍内|寝室|病房|厨房|地下室|车厢|电梯|大厅|书房|仓库/u;
const outdoor = /室外|露天|屋外|桥下|桥上|桥边|桥头|河边|湖边|路边|街头|街道|马路|路口|校门口|学校门口|院子|广场|公园|天台|门外|屋顶|山坡|停车场/u;
function space(label:string) {
  if (/门外|门口|屋外|室外|露天/u.test(label)) return 'outdoor';
  return indoor.test(label)?'indoor':outdoor.test(label)?'outdoor':null;
}
export function oppositePlace(a:string,b:string) {
  const x=space(a), y=space(b);
  return !!(x && y && x!==y) || [['桥下','桥上'],['门内','门外'],['楼上','楼下'],['校内','校外']]
    .some(([l,r])=>(a.includes(l)&&b.includes(r))||(b.includes(l)&&a.includes(r)));
}

export type PlaceCue = { place:string; near?:string; at:number };
const unsafe = /(?:没(?:有)?|并未|未曾|未能|不能|不想|不打算|想去|想要|或许|原本|不可能|将会|要是|倘若|假设|希望|建议|决定去|即将|正要|并非|不是|不在|不曾|不会|不愿|从未|打算|将要|如果|假如|计划|准备|听说|可能|好像|望向|指着|想起|提起|提到|以为|明天|据说|是否|曾经|仿佛|似乎)/u;
const posture = /(?:跪|蹲|站|坐|躺|停|留|等|守|待|聚集|围|身处|走|跑|赶|回|来|抵|驶)(?:了)?(?:在|到|进|入)$/u;
const landmark = /(停车场|广场|车站|公园|学校|医院|路口|商场|码头)(附近|旁边|对面|外侧|尽头)的?(?:一[座处条])?(?:天桥|大桥|石桥|高架桥|立交桥|桥|河|马路|街道|巷子)(?:下方|上方|底下|下|上|边|头|口)?/gu;
const places=/(?:室外|屋外|室内|屋内|桥下|桥上|桥边|桥头|河边|湖边|路边|街头|街道|马路|路口|校门口|学校门口|院子|广场|公园|天台|屋顶|山坡|停车场|办公室|会议室|教室|病房|书房|仓库)/gu;

function validSetting(before:string, after:string) {
  const lead=before.split(/[。！？；\n]/u).at(-1)!;
  if(unsafe.test(lead) || /(?:说|问|答|表示|喊|告诉|回复)(?:道)?[：:]/u.test(lead)) return false;
  const event = /^(?:发生了|发生着|出了|突发|传来巨响|围满了|站满了)/u.test(after);
  if (event && !lead.split(/[，,]/u).at(-1)?.trim()) return true;
  const occupied = /在$/u.test(lead) && /^(?:一直|正|又)?(?:等|站|跪|蹲|坐|躺|守|停留)/u.test(after);
  return (occupied || posture.test(lead) || /(?:另一个地方|另一边|与此同时)[，,]\s*$/u.test(lead)) &&
    !/^(?:附近|旁边|对面|外侧|里面的|门外|门口|的|方向|之外)/u.test(after);
}

// A rejected draft may quote only part of a sentence. Check the lead-in
// too, so a positive-looking substring in “并没有走进…” cannot be restored.
export function situatedPlace(text:string, end:number, quote:string, place:string) {
  const local = quote.indexOf(place);
  if (local<0 || quote.indexOf(place,local+1)>=0) return false;
  const start = end-quote.length+local;
  if (start<0 || text.slice(end-quote.length,end)!==quote) return false;
  const lead = text.slice(0,start).split(/[。！？；\n]/u).at(-1)!;
  const rest = text.slice(start+place.length);
  if (validSetting(lead,rest)) return true;
  return !unsafe.test(lead) && /(?:走进|进入|抵达|来到|住在|回到)$/u.test(lead) &&
    !/^(?:附近|旁边|对面|外侧|里面的|门外|门口|的|方向|之外)/u.test(rest);
}

// Run only over contiguous narration, not quoted speech. Use the last explicit
// placement in each clause, so a cut back to another actor has its own offset.
export function placeCues(text:string, offset:number):PlaceCue[] {
  const result:PlaceCue[]=[];
  const compounds:[number,number][]=[];
  for(const m of text.matchAll(landmark)){
    const end=m.index!+m[0].length;
    const prefix=m[1];
    const from=m.index!;
    compounds.push([from,end]);
    const before=text.slice(0,from), after=text.slice(end);
    if (!validSetting(before,after)) continue;
    result.push({place:text.slice(from,end),near:prefix,at:offset+end});
  }
  for(const m of text.matchAll(places)){
    const from=m.index!,end=from+m[0].length;
    if(compounds.some(([a,b])=>a<=from && from<b)) continue;
    if(!validSetting(text.slice(0,from),text.slice(end))) continue;
    result.push({place:m[0],at:offset+end});
  }
  return result.sort((a,b)=>a.at-b.at);
}

export function placeMatches(scene:Scene, place:string) {
  const key=placeKey(place);
  return [scene.location,scene.locationCanonicalName,...(scene.locationAliases??[])].some(n=>n && placeKey(n)===key);
}

export function nearbyCompatible(scene:Scene, cue:PlaceCue, context:string) {
  if(!cue.near || !placeMatches(scene,cue.near) || scene.imageReplacementReviewRequired ||
    scene.narrativeFrame==='mentioned' || scene.promptStatus==='rejected' || scene.promptStatus==='edited') return false;
  const desc=[scene.location,scene.environment?.description,scene.timeOfDay,scene.environment?.timeOfDay,
    scene.environment?.weather,scene.prompt].filter(Boolean).join(' ');
  if (oppositePlace(cue.place,scene.location) || /地下停车场|室内|封闭车库|车库内部|血迹|尸体|凶器/u.test(desc)) return false;
  const day=/正午|白昼|白天|清晨|烈日|晴朗的午/u, night=/深夜|夜幕|夜晚|午夜|黑夜/u;
  if ((day.test(context)&&night.test(desc)) || (night.test(context)&&day.test(desc))) return false;
  return !(/暴雨|大雨/u.test(context)&&/晴空|阳光明媚/u.test(desc) ||
    /大雪|暴雪|雪花/u.test(context)&&/盛夏|烈日|暴雨/u.test(desc));
}

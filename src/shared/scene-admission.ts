import type { Scene } from './schema';

// Only evaluate a unique quote from the current narrator. The prefix includes
// text outside the extractor's quote, so cropping out a negation cannot help.
const hypothetical = /如果|假如|要是|倘若|明天|曾经|打算|计划|准备去|准备到|将要|正要|想去|想要|可能|仿佛|好像|听说|据说|听到|记得|回忆|提起|提到|谈到|望向|看向|指着|以为|是否|并未|没有|没能|未曾|未能|并非|不是|从未|不曾|本来要|即将|建议|决定去|可以去|应该去|声称|据称|不在|(?:说|问|答)[道，,：:]/u;
const blockedSuffix = /^(?:票|地图|照片|模型|方向|的方向|的照片|的地图|附近|对面|旁边|门外|门口|外面|之外|以前|之前|的话|去的路上|[吗么？?])/u;
const arrival = /(?:到达|抵达|赶到|下到|来到|回到|走到|到了|去了|进了|扎进|钻进|闯进|冲进|跑进|跌入|掉进|退入|翻进|爬回|退回|爬上|登上|走上|抢至|置身于|身处|被困在|住在|宿在|扎营在|扎在|睡在|坐在|站在|跪在|蹲在|躺在|停在|留在)(?:了)?([^，,。！？；\n]{0,16})$/u;
const anchor = /(?:这里|这儿|此处|脚下|下面|眼前|我们所在的地方|我所在的地方|我们所在的位置|我们所在之处|周围|四周)(?:确实|原来|正|就|竟然|竟|全|都)?(?:是|成了|就是)(?:一[处座条间个片])?(?:[^，。！？；\n]{0,10}的)?$/u;
const occupied = /^(?:里|中|内|上)?[，,]?(?:摆摊|摆个小摊|见到|住|睡|吃|喝|过夜|休整|休息|宿营|扎营|扎了帐篷|挖了|行走|越走越|等了|避雨|躲雨|走了|围坐|停留|搜查|查看|调查|守了|站了|坐了)/u;

export function classifySetting(before: string, after: string, name: string): 'place'|'review'|'ignore' {
  const sentence = before.split(/[。！？；\n]/u).at(-1)!;
  const prefix = sentence.split(/[，,]/u).at(-1)!;
  if (name.length < 2 || /^(?:隔壁|侧面|旁边|这里|那里|附近|远处|方向|宿营|未知地点)$/u.test(name) ||
      hypothetical.test(prefix) || /(?:如果|假如|要是|倘若|听说|据说|明天|是否)/u.test(sentence) ||
      /(?:没|不|未|别|想|要|将|不能|不要|打算|决定|准备|无法|不会|不敢|不想)(?:再|曾|就|能|会|让|他|她|我们){0,3}(?:去|进|到|走|住|在|回|跑|赶|抵|下|登|爬|钻|扎|离开)[^，。！？]{0,16}$/u.test(prefix) ||
      blockedSuffix.test(after) || /[？?]/u.test(after.split(/[，,。！；\n]/u)[0])) return 'ignore';
  if (/(?:扔|丢|塞|放|装|倒|抛|射|伸|送|搬|推|挤|打|投|寄|藏|带|运|拉|滚|溅)(?:进|到|入)了?[^，。]{0,10}$/u.test(prefix) ||
      /(?:把|将)[^，。]{1,10}(?:进|到|入)了?[^，。]{0,8}$/u.test(prefix)) return 'ignore';
  const reached = arrival.exec(prefix);
  if (reached && !/(?:没|不|未|不能|想|要|将|别|决定|准备|无法|希望|还得|建议|应该|可以|差点|险些|差一点|可能|似乎|仿佛|看|买|听|拿|找|收|得|问|说|想|碰|见|遇|用|等|感|提|梦|转告)$/u.test(prefix.slice(0,reached.index))
      && !/(?:去往|通往|离开|前往|方向|门口|附近|对面|旁边|路上|门外|从|说|看|想|买|票|再去|不到|才去|进入)/u.test(reached[1])
      && (!reached[1] || /(?:的|一[个间处片条所家座栋幢]|那[个间座]|这[个间座]|到|在)$/u.test(reached[1]))) return 'place';
  if (/(?:我们|我|众人)(?:找到|发现)了(?:一[条片个座处])?(?:山谷|谷地|村庄|古城|山洞|遗址|营地)[，,]这里(?:应该|想必)?就是(?:传说中)?的?$/u.test(sentence)) return 'place';
  if (anchor.test(prefix) && !/似乎|也许|远处|好像|想象|可能/u.test(prefix)) return 'place';
  if (/(?:在|于)$/u.test(prefix) && occupied.test(after) && !/需要|得有|应当/u.test(prefix)) return 'place';
  if (/(?:大家|我们|众人)扎了$/u.test(prefix) && /^(?:休息|过夜|宿营)/u.test(after)) return 'place';
  if (!prefix.trim() && /^(?:内|里|中)?(?:本就|十分|很是|的面积|四壁|到处都是|挤满了|空无一人)/u.test(after)) return 'place';
  return 'review';
}

// Group aliases only inside the same occurrence. Keep distinct rooms, different
// viewpoints, handwritten choices, and independent occurrences of generic names.
export function duplicateSettings(scenes: Scene[], paragraphs: {text:string}[]) {
  const groups = new Map<string,Scene[]>();
  for (const s of scenes) {
    if (s.type!=='background' || s.narrativeFrame!=='current' || s.locationAuthority==='manual' ||
        s.evidenceRefs.length!==1 || !s.location || !s.evidenceRefs[0].quote.includes(s.location)) continue;
    const {quote,paragraphId}=s.evidenceRefs[0];
    const text=paragraphs[s.paragraphStartIdx]?.text;
    const start=text?.indexOf(quote) ?? -1;
    if (start<0 || start!==text.lastIndexOf(quote) || quote.indexOf(s.location)!==quote.lastIndexOf(s.location)) continue;
    const key=JSON.stringify([s.paragraphStartIdx,paragraphId,start+quote.indexOf(s.location)+s.location.length]);
    const group=groups.get(key) ?? [];
    group.push(s);
    groups.set(key,group);
  }
  const duplicates = new Map<string,Scene>();
  const score=(s:Scene)=>s.image ? 4 : s.promptStatus==='approved' ? 3 : s.transitionEvidence ? 2 : s.prompt ? 1 : 0;
  for (const group of groups.values()) {
    if(group.length<2) continue;
    group.sort((a,b)=>score(b)-score(a) || b.location.length-a.location.length || a.id.localeCompare(b.id));
    for (const [i,s] of group.entries()) {
      if (s.image || s.artDraft!==undefined || s.promptStatus!=='unreviewed' || s.backgroundPromptOverride) continue;
      const owner=group.slice(0,i).find(first=>!duplicates.has(first.id) &&
        (first.location.endsWith(s.location) || s.location.endsWith(first.location)));
      if (owner) duplicates.set(s.id,owner);
    }
  }
  return duplicates;
}

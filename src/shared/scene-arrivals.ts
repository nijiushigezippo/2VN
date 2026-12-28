import type { Scene } from './schema';

// A fact is a hint. Check the complete source sentence, including material
// outside the quote, before treating a verb as movement of the viewpoint.
const deny = /如果|要是|假如|曾经|当年|记得|回忆|打算|想象|准备|计划|明天|可能|好像|仿佛|听说|据说|提到|问道|告诉|听见|看见|看到|望着|说(?:道|过|是|起|了|他|她|我)|让他|派人|听人|(?:没有|并未|没|未|不曾|不要|不敢|不能|不会|不想|不|想|要|将|别|应该|即将|差点|险些|还没)(?:再|能|会|就|敢|曾|一起|马上|重新|已经)?$/u;
const motion = /(?:回到|返回|走进|走入|跨进|进入|来到|抵达|到达|赶到|钻进|冲进|扎进|退进|爬进|跑进|踏入|驶入|下到|爬上|登上|(?<![扔塞放投插射抛丢装送搬运推拉滚溅行跟前嵌掉落伸钻扎冲])进(?=了))了?(?:一[座处片间个家条]|那[座处片间个家条])?([\p{Script=Han}0-9]{0,8}?(?:宿舍|寝室|办公室|会议室|档案室|停车场|操场|医院|学校|教室|车站|车厢|饭馆|旅馆|小屋|木屋|里屋|老家|营地|帐篷|山村|村庄|村子|屯子|村里|古城|城楼|街道|码头|树林|森林|密林|草原|山谷|峡谷|沙漠|地面|洞穴|山洞|石洞|古墓|墓室|石室|密室|地下室|通道|隧道|仓库|要塞|[村屯山沟]))(?:之中|里面|里|内|中|上)?(?=$|[，,。！；\s]|一看|之后|以后|休息|想吃|寻找|过夜)/gu;
const continuation = /^(?:[“「『"]|[^，。！？；]{0,10}(?:答道|问道|[说问答喊道][：:]|接着说|继续说|说道|回答|摇头|点头|反问|追问|接过话|接着问|笑道|接着道)|(?:两人|他们|众人|大家|我们)(?:继续|仍然|依旧)(?:交谈|谈话|谈论|讨论|争论|等待|坐着))/u;

export function arrivalIn(text:string, quote:string) {
  const matches=[...quote.matchAll(motion)];
  if (matches.length!==1) return;
  const match=matches[0], place=match[1];
  const from=text.indexOf(quote)+match.index;
  const prefix=text.slice(0,from).split(/[。！？；\n]/u).at(-1)!;
  const after=text.slice(from+match[0].length);
  if (deny.test(prefix) || /(?:(?<!火)把|将|送|扔|丢|射|派|放|搬|运|抬|投|塞|插|掷|推|拉|装|滚|掉|撞|说|问|喊|让|叫)[^，,]{0,14}$/u.test(prefix) ||
      /[了又到去在着把从过就这那的个一行走]/u.test(place) ||
      !/^(?:$|[，,。！；\s]|一看|之后|以后|休息|想吃|寻找|过夜)/u.test(after) ||
      /[？?]/u.test(after.split(/[，,。！；\n]/u)[0])) return;
  return {place, returning:/^(?:回到|返回)/u.test(match[0])};
}

export function compatibleTime(scene:Scene,text:string) {
  const time=scene.environment?.timeOfDay || scene.timeOfDay || '';
  return !(/夜|漆黑|天黑/u.test(text) && /白天|早晨|清晨|上午|正午|下午|日间/u.test(time) ||
    /天亮|清晨|晨光|曙光|中午|白天/u.test(text) && /夜|傍晚/u.test(time));
}

// Weak dialogue cues can bridge a short gap but cannot carry scenery
// indefinitely. Only a fresh, located reference replenishes the full budget.
export function carryUntil(scene:Scene, names:string[], limit:number, end:number,
  paragraphs:readonly {text:string}[], narration:(text:string)=>string) {
  // Preserve a bounded grace interval for unannotated prose. Active
  // dialogue and fresh place references renew it by different amounts.
  let until=Math.min(limit+8,end), cap=Math.min(limit+28,end);
  for(let i=limit;i<until;i++) {
    const text=paragraphs[i].text.trim();
    const source=narration(text);
    if (!compatibleTime(scene,source) || /^(?:数月后|几个月后|数年后|几小时后|与此同时，另一边|镜头转到)/u.test(source)) return i;
    if (names.some(name=>name.length>=2 && source.includes(name) &&
      !deny.test(source) && !/不在|没在|远处|谈起|提及|传说|想起|看向|望向|指着/u.test(source) &&
      ['仍在','留在','守在','身处','我们在','大家在','我在','众人在'].some(v=>source.includes(v+name)))) {
      until=Math.min(i+9,end);
      cap=Math.min(i+29,end);
    } else if (continuation.test(text)) until=Math.max(until,Math.min(i+6,cap));
  }
  return until;
}

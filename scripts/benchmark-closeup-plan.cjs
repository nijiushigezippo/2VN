// Offline synthetic long-book benchmark. No storage, provider, or model calls.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),mod={exports:{}};
const entry=['shared/closeup-plan','shared/presentation-scene','shared/project-utils','shared/schema','shared/visual-shot-resolver','tests/helpers/visual-fixture']
 .map(n=>"export * from './"+(n.startsWith('tests/')?'':'src/')+n+"';").join('\n');
const code=require('esbuild').buildSync({stdin:{contents:entry,resolveDir:root},platform:'node',loader:{'.png':'dataurl'},bundle:true,write:false}).outputFiles[0].text;
new Function('module','exports','require',code)(mod,mod.exports,require);
const l=mod.exports;


const cues=['她发现玫瑰落在雪地上。','飞船残骸中突然闪过一束光。','风中露出一枚玉佩。','他紧握手中的信封。','桌上发现带有指纹的照片。','角落突然出现一个黑影。'];
const text=Array.from({length:10000},(_,i)=>i%32?'他在一旁安静地坐着，听着屋外的大雨敲打着窗户。':cues[(i/32)%cues.length]).join('\n');
const book=l.baseProject(text);
for(const genre of ['日常生活','科幻冒险','历史武侠','都市言情','刑侦推理','恐怖灵异']){
 const source={...book,visualStyle:{...book.visualStyle,genre}};
 const start=performance.now();
 const result=l.planCloseups(source,0,source.novel.paragraphs.length,'smart');
 assert(result.scenes.length<=result.budget.target);
 assert(result.scenes.at(-1).paragraphStartIdx>8000);
 console.log(genre,'chars',text.length,'ms',Math.round(performance.now()-start),'beats',result.scenes.length,'target',result.budget.target);
}

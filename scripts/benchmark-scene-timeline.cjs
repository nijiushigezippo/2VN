// Offline synthetic long-book benchmark. No storage, provider, or model calls.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),mod={exports:{}};
const entry=['shared/presentation-scene','shared/project-utils','shared/schema','shared/visual-shot-resolver','tests/helpers/visual-fixture']
 .map(n=>"export * from './"+(n.startsWith('tests/')?'':'src/')+n+"';").join('\n');
const code=require('esbuild').buildSync({stdin:{contents:entry,resolveDir:root},platform:'node',loader:{'.png':'dataurl'},bundle:true,write:false}).outputFiles[0].text;
new Function('module','exports','require',code)(mod,mod.exports,require);
const l=mod.exports;

for(const n of [200,1000]){
 const count=n*10;
 const t=Array.from({length:count},(_,i)=>i%10?'他拉开窗帘，坐在桌前，静静地思考刚才听到的那些话。':'他走进第'+i+'号教室。');
 const b=l.createProject(t.join('\n'),'时间线长篇合成回归');
 for(let i=0;i<count;i+=10)b.scenes.push(l.SceneSchema.parse({id:'scene-'+i,location:'第'+i+'号教室',paragraphStartIdx:i,paragraphEndIdx:i+10,narrativeFrame:'current',evidenceRefs:[{paragraphId:'p-'+i,quote:t[i].slice(0,-1)}]}));
 for(let i=0;i<count;i+=100)b.analysisHistory.push({success:true,timestamp:'',errorMessage:null,chunkStartIdx:i,chunkEndIdx:i+100,sceneDisposition:'scenes'});
 const begin=performance.now(),built=l.withSceneTimeline(b),ready=performance.now(),table=built.sceneTimeline;
 for(let i=0;i<100;i++){const p=(i*149)%count;if(p%10)assert.equal(l.timelineAt(table,b.novel.paragraphs[p].start).sceneId,'scene-'+(p-p%10));}
 const lookup=performance.now();
 for(let i=0;i<100;i++){const p=(i*149)%count;l.resolveVisualPresentation(built,p,b.novel.paragraphs[p].start);}
 const done=performance.now();
 const refreshed=l.withSceneTimeline({...built,scenes:built.scenes.map(s=>({...s,image:{dataUrl:l.PNG_A}}))});
 assert.equal(refreshed.sceneTimeline,table);
 console.log({chars:b.novel.fullText.length,paragraphs:count,scenes:n,compileMs:ready-begin,lookup100Ms:lookup-ready,resolve100Ms:done-lookup,refreshMs:performance.now()-done});
}

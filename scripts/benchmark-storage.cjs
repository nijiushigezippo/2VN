// npm run bench:storage -- --latest   (read-only source, private temporary round-trip)
const fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const mod={exports:{}};
const entry=['main/work-snapshots','main/project-bundle','main/media-store','main/storage-bridge',
  'shared/project-utils','shared/checkpoint','shared/portrait-cutout','shared/character-identity',
  'shared/reading-quality','shared/reading-flow','shared/schema','tests/helpers/visual-fixture']
  .map(n=>"export * from './"+(n.startsWith('tests/')?'':'src/')+n+"';").join('\n');
const code=require('esbuild').buildSync({stdin:{contents:entry,resolveDir:root},platform:'node',bundle:true,write:false}).outputFiles[0].text;
new Function('module','exports','require',code)(mod,mod.exports,require);
const lib=mod.exports;
const now=()=>performance.now(), metrics={};
const timed=async(name,fn)=>{
  const start=now();let last=start, gap=0;
  const ping=()=>{const t=now();gap=Math.max(gap,t-last);last=t;};
  const timer=setInterval(ping,10);
  try{return await fn()}finally{clearInterval(timer);ping();metrics[name]={ms:Math.round(last-start),maxGapMs:Math.round(gap)}}
};
async function main(){
  lib.enableMedia();
  lib.configureStorageWorker(path.join(root,'dist-electron/storage-worker.cjs'));
  const latest=process.argv.includes('--latest');
  const directory=path.join(root,'.task');
  fs.mkdirSync(directory,{recursive:true});
  const file=path.join(directory,'roundtrip-'+require('node:crypto').randomUUID()+'.inkscene');
  let book;
  try {
    if(latest){
      const store=new lib.WorkSnapshots(path.join(process.env.APPDATA,'inkscene','work-resume'));
      const [row]=await store.list();
      if(!row)throw new Error('No local snapshots');
      book=await timed('restore',()=>store.read(row.key));
    } else {
      book=lib.approvedScene(lib.approvedBaseProject());
      book.scenes[0].image={dataUrl:lib.registerImage('data:image/png;base64,'+Buffer.concat([Buffer.from(lib.PNG_A.split(',')[1],'base64'),Buffer.alloc(1024*1024)]).toString('base64'))};
    }
    const roles=book.characters.filter(c=>c.basePortrait);
    metrics.counts={paragraphs:book.novel.paragraphs.length,portraits:roles.length,assets:lib.mediaOf(book).length};
    const first=await timed('checkpoint',()=>lib.prepareCheckpoint(book));
    const base={token:'preview',ids:first.ids};
    const second=await timed('unchanged',()=>lib.prepareCheckpoint(book,base));
    metrics.unchangedBytes=second.transfer.assets.reduce((n,x)=>n+(x.dataUrl?.length??0),0);
    assert.equal(metrics.unchangedBytes,0);
    await timed('firstSix',()=>roles.slice(0,6).map(c=>lib.getAssetDisplayDataUrl(c.basePortrait)));
    await timed('allPortraits',()=>roles.map(c=>lib.getAssetDisplayDataUrl(c.basePortrait)));
    if(roles.length>=2){
      const c=roles[0];
      const choice={ids:roles.slice(0,2).map(c=>c.id),designId:c.id,portraitId:c.id,name:c.name,prompt:lib.characterPortraitDescription(c.visualDesign)};
      const merged=await timed('merge',()=>lib.dispatchStorage({kind:'merge',project:book,choice}));
      await timed('postMerge',()=>lib.prepareCheckpoint(merged,base));
    }
    await timed('queue',()=>lib.getReadingAssetQueue(book));
    await timed('save',()=>lib.dispatchStorage({kind:'save',project:lib.validateProject(book),file,mode:'replace'}));
    metrics.fileMiB=Math.round(fs.statSync(file).size/1048576);
    if(process.argv.includes('--desktop'))await measureDesktop(file);
    const loaded=await timed('open',()=>lib.dispatchStorage({kind:'open',file,bundle:true}));
    assert.deepEqual(lib.mediaOf(loaded).map(a=>a.hash).sort(),lib.mediaOf(book).map(a=>a.hash).sort());
    assert.equal(loaded.novel.fullText,book.novel.fullText);
    assert.deepEqual(loaded.readingProgress,book.readingProgress);
    assert.equal(loaded.characters.filter(c=>c.basePortrait?.cutout).length,roles.filter(c=>c.basePortrait.cutout).length);
    metrics.verified=true;
  } finally {
    if(fs.existsSync(file))fs.unlinkSync(file);
    console.log(JSON.stringify(metrics));
  }
}
async function measureDesktop(file){
  const { _electron }=require('@playwright/test');
  const profile=fs.mkdtempSync(path.join(root,'.task','timing-'));
  const exe=process.argv[process.argv.indexOf('--desktop')+1];
  if(!exe)throw new Error('Specify packaged executable');
  const settings={schemaVersion:1,readingEngine:'live',textProvider:{model:''},imageProvider:{enabled:false}};
  fs.writeFileSync(path.join(profile,'settings.json'),JSON.stringify(settings));
  const launch=()=>_electron.launch({executablePath:path.resolve(exe),cwd:root,
    env:{...process.env,INKSCENE_PERF:'1',INKSCENE_TEST_USER_DATA:profile,LOCALAPPDATA:profile,APPDATA:profile}});
  let app=await launch();
  try{
    app.process().stdout.on('data',chunk=>{
      const match=/\[storage\] open (\d+) ms/.exec(chunk.toString());
      if(match)(metrics.desktopReads??=[]).push(Number(match[1]));
    });
    const page=await app.firstWindow();
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},file);
    const button=name=>page.getByRole('button',{name,exact:true});
    await button('打开项目').waitFor();
    const started=now();
    await button('打开项目').click();
    await button('一键修复').waitFor({timeout:30000});
    metrics.firstEditorMs=Math.round(now()-started);
    await page.waitForFunction(()=>Array.from(document.querySelectorAll('.asset-gallery img')).some(el=>el.naturalWidth>0),null,{timeout:20000});
    metrics.firstPreviewMs=Math.round(now()-started);
    metrics.blob=await page.evaluate(()=>Array.from(document.querySelectorAll('.asset-gallery img')).some(el=>el.src.startsWith('blob:')));
    const again=now();
    await button('打开').click();
    await page.locator('.busy-panel:not(.background-busy)').waitFor({state:'hidden',timeout:20000});
    metrics.reopenMs=Math.round(now()-again);
    const saving=now();
    await button('保存').click();
    await page.locator('.save-toast').filter({hasText:'已保存'}).waitFor({timeout:20000});
    metrics.desktopSaveMs=Math.round(now()-saving);
    await app.close();
    app=await launch();
    const second=await app.firstWindow();
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},file);
    const open=second.getByRole('button',{name:'打开项目',exact:true});
    await open.waitFor();
    const restart=now();
    await open.click();
    await second.getByRole('button',{name:'一键修复',exact:true}).waitFor({timeout:20000});
    metrics.restartEditorMs=Math.round(now()-restart);
  }finally{
    await app.evaluate(({session})=>session.defaultSession.clearStorageData()).catch(()=>{});
    await app.close();
  }
}
main().catch(e=>{console.error(e.message,e.stack.split('\n').slice(1,4));process.exitCode=1});

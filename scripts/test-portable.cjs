// Test the ZIP itself without test-mode profile redirection or a system Python/SDK.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { _electron, expect } = require('@playwright/test');
const extract = require('extract-zip');
const pkg = require('../package.json');
const root = path.resolve(__dirname, '..');
const zip = path.join(root, 'release', '2VN-Portable-' + pkg.version + '-win-x64.zip');
const base = path.join(root, '.task');
fs.mkdirSync(base, {recursive:true});
const tmp = fs.mkdtempSync(path.join(base, 'portable-check-'));
const read = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(path$|python|renpy|INKSCENE_)/i.test(k)));
Object.assign(env, {APPDATA:tmp, LOCALAPPDATA:tmp, PATH:process.env.SystemRoot+'\\System32;'+process.env.SystemRoot});
const take = result => { assert.ok(result.ok, result.error); return result.data; };

async function start(folder, check) {
  const executablePath = path.join(folder, pkg.build.productName + '.exe');
  const app = await _electron.launch({executablePath, env, cwd:tmp});
  const profile = path.join(folder, 'Data', 'Profile');
  try {
    const dirs = await app.evaluate(({app,dialog}) => {
      globalThis.fetch = async () => { throw Error('offline'); };
      dialog.showSaveDialog = async opts => ({canceled:false, filePath:opts.defaultPath});
      return ['userData', 'sessionData'].map(key => app.getPath(key));
    });
    assert.deepEqual(dirs, [profile, path.join(folder, 'Data', 'Cache')]);
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.inkscene);
    assert.equal(await page.title(), '2VN');
    const api = async (name,...args) => take(await page.evaluate(([key,...input]) => window.inkscene[key](...input),[name,...args]));
    const sdk = await api('renpyDetectSdk','');
    assert.equal(sdk.directory, path.join(folder, 'resources', 'renpy-sdk'));
    console.log('Bundled SDK',sdk.version);
    await check(api, profile, page, app);
  } finally { await app.close(); }
}

async function main() {
  console.log('Testing', zip, tmp);
  await extract(zip, {dir:tmp});
  const a = path.join(tmp, '2VN'), b = path.join(tmp, '移动后 中文路径');
  assert(!fs.existsSync(path.join(a,'Data')));
  assert(fs.existsSync(path.join(a,'使用说明.txt')));
  const fixture = path.join(tmp,'fixture.cjs');
  require('esbuild').buildSync({entryPoints:[path.join(root,'src/shared/project-utils.ts')],platform:'node',bundle:true,outfile:fixture});
  const book = require(fixture).createProject('序章\n窗台落下一片叶子。\n林溪推开了窗。\n街角亮起一盏灯。','迁移检查');
  book.characters=[{id:'char-a',name:'林溪',readingRole:{name:'叶小雨',narration:true,speech:true,carry:false}}];
  // A real bundled test texture exercises publication, reveal timing and the Ren'Py layer
  // without contacting a provider or including user media.
  book.visualStyle.status='approved';
  const anchor=book.novel.paragraphs[2];
  book.scenes=[{id:'scene-2950',type:'illustration',paragraphStartIdx:2,paragraphEndIdx:3,
    closeup:true,closeupFocus:'窗',narrativeFrame:'current',cgPresentation:'full',
    closeupBeat:{kind:'climax',origin:'local',score:95,reviewed:true,
      event:{category:'twist',stage:'reveal',thread:'p-2-current-window',prior:[],scores:[25,20,20,15,10,5]}},
    evidenceRefs:[{paragraphId:anchor.id,quote:anchor.text}],prompt:'打开的窗户近景，平视。',promptVersion:1,promptStatus:'approved',
    image:{dataUrl:'data:image/png;base64,'+fs.readFileSync(path.join(root,'src/atmosphere/rain.png')).toString('base64'),
      meta:{id:'cg-fixture',kind:'scene',status:'approved',styleVersion:book.visualStyle.version,promptVersion:1}}}];
  const location = dir => path.join(dir,'Data','Books',book.name+'.2VN');
  const position = {paragraphIdx:2,liveSourceStart:book.novel.paragraphs[2].start,timestamp:new Date().toISOString()};
  let id;
  await start(a, async (api,profile) => {
    assert.deepEqual(await api('listRecentProjects'),[]);
    const {settings} = await api('getSettings');
    await api('saveSettings',{...settings,saveApiKeys:true});
    assert.equal((await api('saveProject',book,false)).filePath, location(a));
    assert(await api('rememberPosition',book.instanceId ?? book.id,position,{chapter:'序章',progress:50,started:true}));
    id = (await api('listRecentProjects'))[0].id;
    assert.equal(read(path.join(profile,'recent-projects.json'))[0].filePath,'portable:/Data/Books/'+book.name+'.2VN');
    const hash = text => require('node:crypto').createHash('sha256').update(text).digest('hex');
    const saveId = 'inkscene-' + hash(book.instanceId ?? book.id).slice(0,16) + '-' + hash(book.novel.fullText).slice(0,12) + '-live-v6';
    const saves = path.join(a, 'Data', 'RenPy', saveId);
    fs.mkdirSync(saves, {recursive:true});
    fs.writeFileSync(path.join(saves,'1-9-LT1.save'),'incomplete archive');
    console.log('PASS default save and position');
  });
  assert.equal(path.dirname(a),tmp);
  assert.equal(path.dirname(b),tmp);
  // Windows can retain an image handle briefly after Electron exits.
  for (let attempt = 0; ; attempt++) {
    try { fs.renameSync(a,b); break; }
    catch (e) {
      if (!['EBUSY','EPERM','EACCES'].includes(e.code) || attempt >= 20) throw e;
      await new Promise(resolve => setTimeout(resolve,250));
    }
  }
  const keys = path.join(b,'Data','Profile','credentials.json');
  fs.writeFileSync(keys,JSON.stringify({text:Buffer.from('invalid-test-record').toString('base64')}));
  await start(b, async (api,profile,page,app) => {
    const config = await api('getSettings');
    assert(config.settings.saveApiKeys && config.credentialWarning && !config.keyStatus.text);
    const [entry] = await api('listRecentProjects');
    assert.equal(entry.filePath,location(b));
    assert.equal(entry.id,id);
    const {project} = await api('openRecentProject',id);
    const resumed = await api('liveReaderRecovery',project);
    assert.equal(resumed.readingProgress.paragraphIdx,2);
    assert.equal((await api('listRecentProjects')).length,1);
    const catalog = await api('storySaves',resumed);
    assert.equal(catalog.slots[0]?.slot, '1-9');
    assert.equal((await api('storyPreviews',catalog.ticket,['1-9']))[0].invalid,true);
    console.log('PASS moved shelf, settings, unavailable credentials, reading position and isolated damaged slot');
    await page.evaluate(()=>{ window.inkscene.onLiveReaderEvent(event=>{if(event.kind==='mounted')window.mountedId=event.sessionId}) });
    const session = await api('liveReaderStart',resumed,false,true);
    assert(session.embedded);
    try {
      const runtime = path.join(profile,'runtime-reader');
      await expect.poll(() => {
        const m = read(path.join(runtime,'last-reader.json'));
        const beat = m && read(path.join(runtime,m.projectKey,m.scriptVersion+'-'+m.source,'inkscene-reader-heartbeat.json'));
        return beat?.pid ? beat.ordinal : null;
      },{timeout:55000}).toBe(2);
      const info=read(path.join(runtime,'last-reader.json'));
      const dir=path.join(runtime,info.projectKey,info.scriptVersion+'-'+info.source);
      assert.deepEqual(fs.readFileSync(path.join(dir,'game','2vn-icon.png')),fs.readFileSync(path.join(root,'resources','brand','2vn.png')));
      for (const name of ['NotoSerifSC-VF.ttf', 'NotoSerifSC-OFL.txt', 'NotoSansCJKsc-Regular.otf', 'NotoSansCJK-OFL.txt']) {
        const installed = fs.readFileSync(path.join(dir, 'game', 'fonts', name));
        assert.ok(installed.equals(fs.readFileSync(path.join(root, 'resources', 'renpy-fonts', name))), name);
      }
      assert.match(fs.readFileSync(path.join(dir,'game','inkscene_font_fallback.rpy'),'utf8'), /inkscene_serif/);
      const glass=fs.readFileSync(path.join(dir,'game','inkscene_glass.rpy'),'utf8');
      assert.match(glass,/screen quick_menu\(\)/);
      for(const name of ['ink_ui_round_24.png','ink_ui_library.svg','ink_ui_save.svg','inkscene_dialogue_veil.png']){
        assert.ok(fs.statSync(path.join(dir,'game',name)).size>0);
      }
      const bridge=read(path.join(dir,'inkscene-live-session.json'));
      assert.match(bridge.origin,/^http:\/\/127\.0\.0\.1:\d+$/);
      const assets=await fetch(bridge.origin+'/v1/assets',{redirect:'error',headers:{
        Authorization:'Bearer '+bridge.token,'X-InkScene-Session':bridge.sessionId,
        'X-InkScene-Project':Buffer.from(bridge.projectId).toString('base64url'),
        'X-InkScene-Source':bridge.sourceFingerprint
      }});
      const current=await assets.json();
      assert.equal(current.displayText,'叶小雨推开了窗。');
      assert.equal(current.unit,2);
      assert.equal(current.cg?.id,'cg-fixture');
      assert.equal(current.cgKind,'reveal');
      assert.equal(current.cgPresentation,'full');
      assert(!current.next?.cg && !current.lookbehind.some(row=>row.cg));
      assert(fs.existsSync(path.join(dir,'game',current.cg.file)));
      await new Promise(resolve=>setTimeout(resolve,1800));
      assert.equal(read(path.join(dir,'inkscene-reader-heartbeat.json')).ordinal,2);
      assert(!fs.existsSync(path.join(dir,'traceback.txt')),'RenPy reported a script error');
      console.log('PASS isolated reveal asset and adjacent pages');
      assert(resumed.novel.fullText.includes('林溪推开了窗。'));
      console.log('PASS live display name after folder migration with unchanged source');
      assert(fs.existsSync(path.join(b,'Data','RenPy','tokens')));
      await page.waitForFunction(id=>window.mountedId===id,session.sessionId,{timeout:15000});
      if (process.argv.includes('--session-only')) {
        assert(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isEnabled()));
        assert.equal(read(path.join(dir,'inkscene-reader-heartbeat.json')).sessionId, bridge.sessionId);
        console.log('PASS enabled portable host and session identity (desktop pixels not checked)');
      } else await require('./check-embedded-frame.cjs')(app, page, profile, 'portable');
      console.log('PASS RenPy heartbeat at resumed paragraph and local save tokens');
    } finally { await api('liveReaderStop',session.sessionId); }
  });
  // A closing Electron or Ren'Py child can briefly keep its working directory open on Windows.
  assert.equal(path.dirname(tmp), base);
  assert.match(path.basename(tmp), /^portable-check-[a-zA-Z0-9]+$/);
  assert.equal(fs.realpathSync.native(tmp), path.join(fs.realpathSync.native(base), path.basename(tmp)));
  await fs.promises.rm(tmp, {recursive:true, force:true, maxRetries:10, retryDelay:250});
}
main().catch(err => { console.error(err); process.exitCode = 1; });

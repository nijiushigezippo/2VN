// Windows-only prototype. Start via the project Electron, never the main app.
const {app,BrowserWindow,ipcMain}=require('electron');
const path=require('node:path'),fs=require('node:fs'),{spawn}=require('node:child_process');
const root=path.resolve(__dirname,'../../..'),sdk=path.join(root,'.runtime/renpy-sdk');
const base=fs.mkdtempSync(path.join(root,'.task/widescreen-'));
app.setPath('userData',path.join(base,'profile'));
app.setPath('sessionData',path.join(base,'cache'));
const test=process.argv.includes('--smoke');
let win,session,serial=0;
const books=require('./books.cjs');
function log(s){fs.appendFileSync(path.join(base,'demo.log'),s+'\n')}
function emit(s){
  log(s);
  if(!win || win.isDestroyed())return;
  win.setTitleBarOverlay({color:'#00000000',symbolColor:['reading','loading'].includes(s)?'#faf7ee':'#243630',height:46});
  win.webContents.send('demo:status',s);
}
function end(){
  if(!session || session.closing)return;
  const job=session;job.closing=true;
  fs.writeFileSync(path.join(job.dir,'exit'),'');
  job.force=setTimeout(()=>{if(session===job&&!job.child.killed)job.child.kill()},1800);
}
function start(id) {
  if(session||!Number.isInteger(id)||!books[id])return false;
  const dir=path.join(base,'scene'+(++serial)),game=path.join(dir,'game');
  fs.mkdirSync(game,{recursive:true});
  fs.copyFileSync(path.join(__dirname,'scene.rpy'),path.join(game,'script.rpy'));
  fs.copyFileSync(path.join(__dirname,'art',books[id].img+'.jpg'),path.join(game,'art.jpg'));
  const font=path.join(root,'resources/renpy-fonts/NotoSansCJKsc-Regular.otf');
  fs.copyFileSync(font,path.join(game,'zh.otf'));
  fs.writeFileSync(path.join(dir,'story.txt'),books[id].lines.join('\n'));
  const handle=win.getNativeWindowHandle().readBigUInt64LE().toString();
  const child=spawn(path.join(sdk,'lib/py3-windows-x86_64/python.exe'),['-B',path.join(sdk,'renpy.py'),dir,'run'],{
    cwd:sdk,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,RENPY_SKIP_MAIN_MENU:'1',
      RENPY_PATH_TO_SAVES:dir,PREVIEW_DIR:dir,PREVIEW_HOST:String(process.pid),PREVIEW_HWND:handle,
      PREVIEW_TEST:test?'1':'',SDL_VIDEO_WINDOW_POS:'-16000,-16000'}});
  const job=session={dir,child,ready:false,closing:false};
  emit('loading');
  for(const stream of [child.stdout,child.stderr])stream.on('data',buf=>log(String(buf).slice(-1400)));
  child.on('error',e=>log(e.message));
  child.on('close',code=>{
    if(session!==job)return;
    clearInterval(job.watch);clearTimeout(job.force);clearTimeout(job.timeout);session=null;
    emit(job.failed||(!job.closing&&(!job.ready||code!==0))?'error':'library');
    if(win&&!win.isDestroyed())win.webContents.focus();
    if(!test){
      // Only the two preview asset copies, never project files.
      for(const name of ['zh.otf','art.jpg']) fs.unlink(path.join(game,name),()=>{});
    }
    if(test){
      const passed=job.ready&&job.resized&&code===0&&!job.failed;
      if(!passed){log('smoke FAIL '+code);app.exit(1);return}
      setTimeout(async()=>{
        const state=await win.webContents.executeJavaScript('document.body.dataset.state');
        log('returned '+state);
        if(state!=='library'){app.exit(1);return}
        if(serial===1)await win.webContents.executeJavaScript('document.querySelectorAll(".meta button")[1].click()');
        else{log('smoke PASS');app.exit(0)}
      },300)
    }
  });
  job.timeout=setTimeout(()=>{if(!job.ready){job.failed=true;end()}},18000);
  job.watch=setInterval(()=>{
    if(job.closing)return;
    let status;try{status=fs.readFileSync(path.join(dir,'status'),'utf8')}catch{return}
    if(status===job.last)return;
    log(status);job.last=status;
    if(!status.startsWith('ready ')){job.failed=true;end();return}
    if(!job.ready){
      job.ready=true;emit('reading');
      if(test){setTimeout(()=>win.setSize(serial===1?1080:1280,serial===1?720:800),250);setTimeout(()=>win.webContents.executeJavaScript('document.querySelector("#back").click()'),2000)}
    }else job.resized=true;
  },80);
  return true;
}
app.whenReady().then(async()=>{
  win=new BrowserWindow({width:1280,height:800,minWidth:800,minHeight:600,show:!test,autoHideMenuBar:true,
    title:'墨境 · 宽银幕体验',backgroundColor:'#f8f7f2',titleBarStyle:'hidden',
    titleBarOverlay:{color:'#00000000',symbolColor:'#243630',height:56},
    webPreferences:{preload:path.join(__dirname,'bridge.cjs'),contextIsolation:true,sandbox:true,nodeIntegration:false,backgroundThrottling:false}});
  win.removeMenu();win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('will-navigate',e=>e.preventDefault());
  win.on('closed',()=>{if(session)session.child.kill();app.quit()});
  ipcMain.on('demo:theme',(e,dark)=>{if(e.sender===win.webContents)win.setTitleBarOverlay({color:'#00000000',symbolColor:dark?'#fffaf2':'#243630',height:dark?46:56})});
  ipcMain.handle('demo:start',(e,id)=>e.sender===win.webContents&&start(id));
  ipcMain.handle('demo:close',e=>{if(e.sender===win.webContents)end()});
  if(test){setTimeout(()=>{if(session)session.child.kill();app.exit(2)},26000)}
  log('window');
  if(test){
    win.webContents.on('console-message',(_,d)=>log(String(d.message).slice(0,120)));
  }
  await win.loadFile(path.join(__dirname,'index.html'));
  if(test){
    log('tiles '+await win.webContents.executeJavaScript('document.querySelectorAll(".tile").length'));
    await new Promise(resolve=>setTimeout(resolve,800));
    log("capture");fs.writeFileSync(path.join(base,'library.png'),(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());
    await win.webContents.executeJavaScript('document.querySelector(".tile").click()');
    await win.webContents.executeJavaScript('document.getAnimations().forEach(a=>a.finish())');
    await new Promise(resolve=>setTimeout(resolve,550));
    fs.writeFileSync(path.join(base,'detail.png'),(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());
    await win.webContents.executeJavaScript('document.querySelector("#play").click()');
  }
}).catch(e=>{log(String(e));app.exit(3)});
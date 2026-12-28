import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { setImmediate as yieldToWorker } from 'node:timers/promises';

const root=process.cwd();
const launcher=fs.readFileSync(path.join(root,'启动2VN.cmd'));
const source=launcher.toString('utf8');
const candidates=[
  {key:'standard',parts:['release','win-unpacked']},
  {key:'analysis-fix',parts:['release','analysis-fix','win-unpacked']},
  {key:'visual-workflow',parts:['release','visual-workflow','win-unpacked']},
  {key:'reading-first',parts:['release','reading-first','win-unpacked']},
  {key:'analysis-format',parts:['release','analysis-format','win-unpacked']},
  {key:'scene-range',parts:['release','scene-range','win-unpacked']},
  {key:'background-only',parts:['release','background-only','win-unpacked']},
  {key:'layout-fix',parts:['release','layout-fix','win-unpacked']},
  {key:'metadata-patch',parts:['release','metadata-patch','win-unpacked']},
  {key:'portrait-cutout',parts:['release','portrait-cutout','win-unpacked']},
  {key:'prompt-clean',parts:['release','prompt-clean','win-unpacked']},
  {key:'renpy',parts:['release','renpy','win-unpacked']},
  {key:'renpy-bundled',parts:['release','renpy-bundled','win-unpacked']},
  {key:'renpy-live',parts:['release','renpy-live','win-unpacked']},
  {key:'scene-reuse',parts:['release','scene-reuse','win-unpacked']},
  {key:'presentation',parts:['release','presentation','win-unpacked']},
  {key:'image-purity',parts:['release','image-purity','win-unpacked']},
  {key:'portrait-live-sync',parts:['release','portrait-live-sync','win-unpacked']},
  {key:'background-continuity',parts:['release','background-continuity','win-unpacked']},
  {key:'dialogue-anchors',parts:['release','dialogue-anchors','win-unpacked']},
  {key:'scene-relevance',parts:['release','scene-relevance','win-unpacked']},
  {key:'visual-shots',parts:['release','visual-shots','win-unpacked']},
  {key:'prompt-preflight',parts:['release','prompt-preflight','win-unpacked']},
  {key:'layered-ai',parts:['release','layered-ai','win-unpacked']},
  {key:'bg-fix',parts:['release','bg-fix','win-unpacked']},
  {key:'layered',parts:['release','layered','win-unpacked']},
  {key:'visuals',parts:['release','visuals','win-unpacked']},
  {key:'locfix',parts:['release','locfix','win-unpacked']},
  {key:'batch',parts:['release','batch','win-unpacked']},
  {key:'book',parts:['release','book','win-unpacked']},
  {key:'speaker-portrait',parts:['release','speaker-portrait','win-unpacked']},
  {key:'reading-progress',parts:['release','reading-progress','win-unpacked']},
  {key:'full-import',parts:['release','full-import','win-unpacked']},
  {key:'auto-retry',parts:['release','auto-retry','win-unpacked']},
  {key:'readiness',parts:['release','readiness','win-unpacked']},
  {key:'identity-fix',parts:['release','identity-fix','win-unpacked']},
  {key:'portrait-paragraph',parts:['release','portrait-paragraph','win-unpacked']},
  {key:'background-playback',parts:['release','background-playback','win-unpacked']},
  {key:'auto-closeup',parts:['release','auto-closeup','win-unpacked']},
  {key:'background-runway',parts:['release','background-runway','win-unpacked']},
  {key:'scene-dedupe',parts:['release','scene-dedupe','win-unpacked']},
  {key:'dialogue-script',parts:['release','dialogue-script','win-unpacked']},
  {key:'scene-retry',parts:['release','scene-retry','win-unpacked']},
  {key:'blank-narration',parts:['release','blank-narration','win-unpacked']},
  {key:'frame-backgrounds',parts:['release','frame-backgrounds','win-unpacked']},
  {key:'reading-reanalysis',parts:['release','reading-reanalysis','win-unpacked']},
  {key:'mention-scope',parts:['release','mention-scope','win-unpacked']},
  {key:'frame-context',parts:['release','frame-context','win-unpacked']},
  {key:'background-prefetch',parts:['release','background-prefetch','win-unpacked']},
  {key:'backdrop-continuity',parts:['release','backdrop-continuity','win-unpacked']},
  {key:'character-prompt-retry',parts:['release','character-prompt-retry','win-unpacked']},
  {key:'deferred-portraits',parts:['release','deferred-portraits','win-unpacked']},
  {key:'renpy-font-fallback',parts:['release','renpy-font-fallback','win-unpacked']},
  {key:'character-aliases',parts:['release','character-aliases','win-unpacked']},
  {key:'expressions-paused',parts:['release','expressions-paused','win-unpacked']},
  {key:'workbench-ui',parts:['release','workbench-ui','win-unpacked']},
  {key:'bookshelf-illustration',parts:['release','bookshelf-illustration','win-unpacked']},
  {key:'quality-evaluation',parts:['release','quality-evaluation','win-unpacked']},
  {key:'worldbible',parts:['release','worldbible','win-unpacked']},
  {key:'no-thinking',parts:['release','no-thinking','win-unpacked']},
  {key:'background-switch',parts:['release','background-switch','win-unpacked']}
] as const;

const taskRoot=path.resolve(root,'.task');
const fixturePrefix='启动回归 with spaces-';
const launchLine=()=>{
  const starts=source.match(/^\s*start\s+""[^\r\n]*$/gmi)||[];
  expect(starts).toHaveLength(1);
  return starts[0];
};

function makeFixture(){
  fs.mkdirSync(taskRoot,{recursive:true});
  return fs.mkdtempSync(path.join(taskRoot,fixturePrefix));
}

function cleanupFixture(fixture:string){
  const resolved=path.resolve(fixture);
  if(!resolved.startsWith(taskRoot+path.sep)||!path.basename(resolved).startsWith(fixturePrefix))throw new Error('Unexpected fixture cleanup path');
  fs.rmSync(resolved,{recursive:true,force:true});
}

function writeCandidates(fixture:string,times:Record<string,Date>={}){
  for(const candidate of candidates){
    const appDir=path.join(fixture,...candidate.parts);
    const resourcesDir=path.join(appDir,'resources');
    fs.mkdirSync(resourcesDir,{recursive:true});
    fs.writeFileSync(path.join(appDir,'2VN.exe'),'fixture only; never executed');
    const asar=path.join(resourcesDir,'app.asar');
    fs.writeFileSync(asar,candidate.key);
    const time=times[candidate.key];
    if(time)fs.utimesSync(asar,time,time);
  }
}

function writeStandardApp(fixture:string){
  const appDir=path.join(fixture,'release','win-unpacked');
  fs.mkdirSync(path.join(appDir,'resources'),{recursive:true});
  fs.writeFileSync(path.join(appDir,'2VN.exe'),'fixture only; never executed');
  fs.writeFileSync(path.join(appDir,'resources','app.asar'),'standard');
}

function writeLauncher(fixture:string,marker='LAUNCH_BRANCH_OK'){
  // Replace only process creation. The real >> "%INKSCENE_LOG%" 2>&1 redirection
  // stays on the start line, so a failed redirection cannot be hidden by the test.
  const patched=source.replace(launchLine(),`  start "" /b /wait cmd /d /c "echo ${marker}: %INKSCENE_EXE%" >> "%INKSCENE_LOG%" 2>&1`);
  fs.writeFileSync(path.join(fixture,'启动2VN.cmd'),patched,'utf8');
}

function runLauncher(fixture:string){
  return spawnSync(process.env.ComSpec||'cmd.exe',['/d','/c',`call "${path.join(fixture,'启动2VN.cmd')}"`],{
    cwd:taskRoot,windowsHide:true,windowsVerbatimArguments:true,input:'\r\n',encoding:'utf8',timeout:25000
  });
}

function launchLogs(fixture:string){
  const dir=path.join(fixture,'logs');
  if(!fs.existsSync(dir))return [];
  return fs.readdirSync(dir).filter(name=>/^startup-.*\.log$/i.test(name)).map(name=>path.join(dir,name));
}

async function waitFor(condition:()=>boolean,timeoutMs=5000,label='condition'){
  const start=Date.now();
  while(Date.now()-start<timeoutMs){
    if(condition())return;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function killAndWait(child:ReturnType<typeof spawn>){
  return new Promise<void>(resolve=>{
    if(child.exitCode!==null){resolve();return;}
    const timer=setTimeout(resolve,3000);
    child.once('exit',()=>{clearTimeout(timer);resolve();});
    try{child.kill();}catch{resolve();}
  });
}

describe('Windows double-click launcher',()=>{
  it('retains Windows CRLF without a UTF-8 BOM',()=>{
    expect(launcher.subarray(0,3).toString('hex')).not.toBe('efbbbf');
    expect(source).toContain('\r\n');
    expect(source).not.toMatch(/(?<!\r)\n/);
  });

  it('uses one PowerShell process for all versions',()=>{
    expect(source.match(/powershell\.exe/gi)).toHaveLength(1);
    expect(source).not.toContain('call :select_patch');
  });

  it.runIf(process.platform==='win32')('discovers new packages and ignores newer incomplete directories',()=>{
    const fixture=makeFixture();
    try{
      writeStandardApp(fixture);
      for(const name of ['新版 build','missing-asar','missing-exe']){
        const app=path.join(fixture,'release',name,'win-unpacked');
        fs.mkdirSync(path.join(app,'resources'),{recursive:true});
        if(name!=='missing-exe')fs.writeFileSync(path.join(app,'2VN.exe'),'fixture');
        if(name!=='missing-asar'){
          const asar=path.join(app,'resources','app.asar');
          fs.writeFileSync(asar,'fixture');
          const time=new Date(Date.now()+(name==='missing-exe'?200000:100000));
          fs.utimesSync(asar,time,time);
        }
      }
      writeLauncher(fixture);
      const result=runLauncher(fixture);
      expect(result.status,result.stdout+result.stderr).toBe(0);
      expect(fs.readFileSync(launchLogs(fixture)[0],'utf8')).toContain(path.join('新版 build','win-unpacked','2VN.exe'));
    } finally { cleanupFixture(fixture); }
  });

  it('keeps the real redirection on the asynchronous packaged launch line',()=>{
    const line=launchLine();
    expect(line).toContain('start "" "%INKSCENE_EXE%"');
    expect(line).toContain('>> "%INKSCENE_LOG%" 2>&1');
  });

  it.runIf(process.platform==='win32')('fails visibly with a nonzero exit when START cannot create the packaged process while the real redirection is preserved',()=>{
    const fixture=makeFixture();
    try{
      writeStandardApp(fixture);
      // writeStandardApp creates the fixture .exe as a regular text file: the
      // outer if exist gate passes, but START cannot create a process from it.
      // The real source, including >> "%INKSCENE_LOG%" 2>&1, is used unchanged.
      fs.writeFileSync(path.join(fixture,'启动2VN.cmd'),source,'utf8');
      const result=runLauncher(fixture);
      expect(result.error).toBeUndefined();
      expect(result.status,(result.stdout||'')+(result.stderr||'')).toBe(1);
      expect(result.stdout).toContain('2VN 启动失败');
      expect(result.stdout).toContain('本次启动日志');
      const logs=launchLogs(fixture);
      expect(logs).toHaveLength(1);
      const text=fs.readFileSync(logs[0],'utf8');
      expect(text).toContain('选择运行包');
      expect(text).toContain('启动步骤：启动打包程序');
      expect(text).toContain('失败：启动打包程序失败');
      expect(text).not.toContain('LAUNCH_BRANCH_OK');
      expect(fs.existsSync(path.join(fixture,'logs','startup.log'))).toBe(false);
    }finally{
      cleanupFixture(fixture);
    }
  });

  it.runIf(process.platform==='win32').each(candidates.map(candidate=>candidate.key))('cmd selects the newest packaged app when %s is newest',async mode=>{
    await yieldToWorker();
    const fixture=makeFixture();
    try{
      const older=new Date('2026-01-01T00:00:00Z');
      const middle=new Date('2026-01-15T00:00:00Z');
      const newest=new Date('2026-02-01T00:00:00Z');
      const times=Object.fromEntries(candidates.map(candidate=>[
        candidate.key,candidate.key===mode?newest:candidate.key==='standard'?middle:older
      ]));
      writeCandidates(fixture,times);
      writeLauncher(fixture);
      const result=runLauncher(fixture);
      expect(result.error).toBeUndefined();
      expect(result.status,(result.stdout||'')+(result.stderr||'')).toBe(0);
      const logs=launchLogs(fixture);
      expect(logs).toHaveLength(1);
      const text=fs.readFileSync(logs[0],'utf8');
      expect(text).toContain('LAUNCH_BRANCH_OK');
      const target=candidates.find(candidate=>candidate.key===mode)!;
      const expectedDir=path.join(fixture,...target.parts);
      expect(text).toContain(path.join(expectedDir,'2VN.exe'));
      expect(text).toContain('启动步骤：启动打包程序');
    }finally{
      cleanupFixture(fixture);
    }
  }, 30000);

  it.runIf(process.platform==='win32')('launches twice with distinct fresh logs while the old fixed startup.log is exclusively locked',{timeout:30000},async()=>{
    const fixture=makeFixture();
    let holder:ReturnType<typeof spawn>|null=null;
    try{
      writeStandardApp(fixture);
      const logsDir=path.join(fixture,'logs');
      fs.mkdirSync(logsDir,{recursive:true});
      const fixedLog=path.join(logsDir,'startup.log');
      fs.writeFileSync(fixedLog,'');
      const holderScript=path.join(fixture,'hold-lock.ps1');
      fs.writeFileSync(holderScript,`param([string]$Path,[int]$Seconds=45)
$resolved=[IO.Path]::GetFullPath($Path)
$stream=[IO.File]::Open($resolved,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
try{
  Write-Output 'LOCKED'
  [Console]::Out.Flush()
  Start-Sleep -Seconds $Seconds
}finally{
  $stream.Close()
}
`,'utf8');
      holder=spawn('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',holderScript,'-Path',fixedLog,'-Seconds','45'],{
        windowsHide:true,stdio:['ignore','pipe','pipe']
      });
      let holderOut='';
      let holderErr='';
      holder.stdout?.on('data',chunk=>{holderOut+=chunk;});
      holder.stderr?.on('data',chunk=>{holderErr+=chunk;});
      holder.on('error',error=>{holderErr+=String(error);});
      await waitFor(()=>holderOut.includes('LOCKED'),8000,`exclusive lock (${holderErr})`);
      expect(holder.exitCode).toBeNull();
      let openedWhileLocked=false;
      try{
        const fd=fs.openSync(fixedLog,'r+');
        fs.closeSync(fd);
        openedWhileLocked=true;
      }catch{}
      expect(openedWhileLocked,`fixed startup.log must be no-write-share locked: ${holderErr}`).toBe(false);

      writeLauncher(fixture);
      const first=runLauncher(fixture);
      expect(first.error).toBeUndefined();
      expect(first.status,(first.stdout||'')+(first.stderr||'')).toBe(0);
      await waitFor(()=>launchLogs(fixture).length===1,5000,'first per-launch log');
      const firstLogs=launchLogs(fixture);
      expect(firstLogs).toHaveLength(1);

      const second=runLauncher(fixture);
      expect(second.error).toBeUndefined();
      expect(second.status,(second.stdout||'')+(second.stderr||'')).toBe(0);
      await waitFor(()=>launchLogs(fixture).length===2,5000,'second per-launch log');
      const secondLogs=launchLogs(fixture);
      expect(secondLogs).toHaveLength(2);
      expect(new Set(secondLogs).size).toBe(2);
      expect(secondLogs).not.toContain(fixedLog);

      const readLaunchLogs=()=>secondLogs.map(file=>{
        try{return fs.readFileSync(file,'utf8');}catch{return '';}
      });
      await waitFor(()=>readLaunchLogs().every(text=>text.includes('LAUNCH_BRANCH_OK')&&text.includes(path.join(fixture,'release','win-unpacked','2VN.exe'))),5000,'launch branch output');
      for(const file of secondLogs){
        const text=fs.readFileSync(file,'utf8');
        expect(text).toContain('启动器开始');
        expect(text).toContain('选择运行包');
        expect(text).toContain('启动步骤：启动打包程序');
      }
      expect(holder.exitCode,holderErr).toBeNull();
    }finally{
      if(holder)await killAndWait(holder);
      cleanupFixture(fixture);
    }
  });

  it.runIf(process.platform==='win32')('fails explicitly with a visible message when the logs location cannot hold the new log file',()=>{
    const fixture=makeFixture();
    try{
      writeStandardApp(fixture);
      const blockedLogs=path.join(fixture,'logs');
      fs.writeFileSync(blockedLogs,'this is a file, not a directory');
      writeLauncher(fixture,'UNEXPECTED_LAUNCH_RAN');
      const result=runLauncher(fixture);
      expect(result.error).toBeUndefined();
      expect(result.status,(result.stdout||'')+(result.stderr||'')).toBe(1);
      expect(result.stdout).toContain('无法创建本次启动日志');
      expect(result.stdout).toContain('startup-');
      expect(fs.statSync(blockedLogs).isFile()).toBe(true);
      expect(fs.readFileSync(blockedLogs,'utf8')).toBe('this is a file, not a directory');
    }finally{
      cleanupFixture(fixture);
    }
  });

  it.runIf(process.platform==='win32')('fails explicitly when the packaged exe is missing and source fallback dependencies are absent',()=>{
    const fixture=makeFixture();
    try{
      writeLauncher(fixture,'UNEXPECTED_LAUNCH_RAN');
      const result=runLauncher(fixture);
      expect(result.error).toBeUndefined();
      expect(result.status,(result.stdout||'')+(result.stderr||'')).toBe(1);
      expect(result.stdout).toContain('未找到运行依赖');
      expect(result.stdout).toContain('本次启动日志');
      const logs=launchLogs(fixture);
      expect(logs).toHaveLength(1);
      const text=fs.readFileSync(logs[0],'utf8');
      expect(text).toContain('失败：未找到运行依赖');
      expect(text).toContain('选择运行包');
      expect(text).not.toContain('UNEXPECTED_LAUNCH_RAN');
    }finally{
      cleanupFixture(fixture);
    }
  });
});

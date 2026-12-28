const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {expect} = require('@playwright/test');

// Chromium automation bypasses Electron's native caption/drag handling.
module.exports = async function clickTitlebar(dir, app, page, button) {
  if (process.platform !== 'win32') return button.click();
  const native=Array.isArray(button);
  if(!native) await expect(button).toBeVisible();
  const [handle,pid]=await app.evaluate(({BrowserWindow})=>{
    const win=BrowserWindow.getAllWindows()[0];
    win.setAlwaysOnTop(true,'screen-saver');win.focus();
    return [win.getNativeWindowHandle().readBigUInt64LE().toString(),process.pid];
  });
  const [x,y]=native ? await page.evaluate(([x,y])=>{
    const scale=Math.min(innerWidth/1280,innerHeight/720);
    return [(x<0?innerWidth:0)+x*scale,y*scale].map(n=>Math.round(n*devicePixelRatio));
  },button) : await button.evaluate(el=>{
    const box=el.getBoundingClientRect();
    return [box.x+box.width/2, box.y+box.height/2].map(n=>Math.round(n*devicePixelRatio));
  });
  let target=pid;
  if(native){
    const runtime=path.join(dir,'runtime-reader');
    const last=JSON.parse(fs.readFileSync(path.join(runtime,'last-reader.json'),'utf8'));
    const file=path.join(runtime,last.projectKey,last.scriptVersion+'-'+last.source,'inkscene-reader-heartbeat.json');
    target=JSON.parse(fs.readFileSync(file,'utf8')).pid;
    assert.notEqual(pid,target);
  }
  const result=require('node:child_process').execFileSync('powershell.exe',[
    '-NoProfile','-NonInteractive','-File',path.join(__dirname,'test-titlebar-click.ps1'),handle,String(target),String(x),String(y),String(pid)
  ],{windowsHide:true,timeout:10000,encoding:'utf8'});
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setAlwaysOnTop(false));
  console.log('Native titlebar click',x,y,result.trim());
};

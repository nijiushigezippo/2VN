// A mounted event and the correct child bounds do not imply the user sees the frame.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');

async function checkVisibleFrame(app, page, dir, label) {
  if (process.platform !== 'win32') return;
  const runtime=path.join(dir,'runtime-reader');
  const last=JSON.parse(fs.readFileSync(path.join(runtime,'last-reader.json'),'utf8'));
  const game=path.join(runtime,last.projectKey,last.scriptVersion+'-'+last.source);
  const {pid}=JSON.parse(fs.readFileSync(path.join(game,'inkscene-reader-heartbeat.json'),'utf8'));
  const handle=await app.evaluate(({BrowserWindow})=>{
    const win=BrowserWindow.getAllWindows()[0];
    if(win.isMinimized()) win.restore();
    win.show();
    win.setAlwaysOnTop(true,'screen-saver');
    win.moveTop();
    win.focus();
    return win.getNativeWindowHandle().readBigUInt64LE().toString();
  });
  try {
    await page.waitForTimeout(600);
    const bright=Number(execFileSync('powershell.exe',[
      '-NoProfile','-NonInteractive','-File',path.join(__dirname,'test-embedded-frame.ps1'),handle,String(pid),...(process.env.INKSCENE_READER_QA ? [path.join(dir,label+".png")] : [])
    ],{windowsHide:true,timeout:15000,encoding:'utf8'}).trim());
    assert.ok(bright>20, label+' reader frame is blank ('+bright+' bright pixels)');
    console.log('PASS displayed frame',label,bright);
  } finally {
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setAlwaysOnTop(false));
  }
}

module.exports = checkVisibleFrame;

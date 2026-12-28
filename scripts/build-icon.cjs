// Compile the 2VN vector mark into PNG and a Windows multi-resolution ICO.
// Run with npm run build:icon only when the vector artwork changes.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const folder = path.join(__dirname, '..', 'resources', 'brand');
app.setPath('userData', path.join(__dirname, '..', '.task', 'icon-compiler'));
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const view = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  await view.loadURL('about:blank');
  const svg = fs.readFileSync(path.join(folder,'2vn.svg')).toString('base64');
  const png = Buffer.from(await view.webContents.executeJavaScript(`(async () => {
    const img = new Image();
    img.src = "data:image/svg+xml;base64,${svg}";
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1024;
    canvas.getContext('2d').drawImage(img,0,0,1024,1024);
    return canvas.toDataURL('image/png').split(',')[1];
  })()`),'base64');
  view.destroy();
  const icon = require('electron').nativeImage.createFromBuffer(png);
  const sizes = [16,20,24,32,40,48,64,96,128,256];
  const header = Buffer.alloc(6 + 16*sizes.length);
  header.writeUInt16LE(1,2);
  header.writeUInt16LE(sizes.length,4);
  let pos = header.length;
  const frames = sizes.map((size,i) => {
    const data = icon.resize({width:size,height:size,quality:'best'}).toPNG();
    const offset = 6 + 16*i;
    header[offset] = header[offset+1] = size % 256;
    header.writeUInt16LE(1,offset+4);
    header.writeUInt16LE(32,offset+6);
    header.writeUInt32LE(data.length,offset+8);
    header.writeUInt32LE(pos,offset+12);
    pos += data.length;
    return data;
  });
  fs.writeFileSync(path.join(folder,'2vn.png'),frames.at(-1));
  fs.writeFileSync(path.join(folder,'2vn.ico'),Buffer.concat([header,...frames]));
  app.quit();
}).catch(e => {console.error(e); app.exit(1);});

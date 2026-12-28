const {contextBridge, ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('preview',{
  theme: dark=>ipcRenderer.send('demo:theme',dark===true),
  start: id=>ipcRenderer.invoke('demo:start',id),
  close: ()=>ipcRenderer.invoke('demo:close'),
  onStatus: fn=>ipcRenderer.on('demo:status',(_,state)=>fn(state))
});
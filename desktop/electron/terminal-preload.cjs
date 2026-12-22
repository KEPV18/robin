const {contextBridge,ipcRenderer:ipc}=require('electron');
contextBridge.exposeInMainWorld('robinTerminal',{lines:fn=>ipc.on('terminalLines',(_,html)=>fn(String(html||'')))});

// The page asks for its key under this name, as it does inside the iPhone app.
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('robinKey',ipcRenderer.sendSync('key'));

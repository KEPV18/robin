const {contextBridge,ipcRenderer:ipc}=require('electron');

contextBridge.exposeInMainWorld('robinDive',{
  init:()=>ipc.invoke('diveInit'),
  input:text=>ipc.invoke('diveInput',text),
  stop:()=>ipc.invoke('diveStop'),
  takeover:()=>ipc.invoke('diveTakeover'),
  pause:()=>ipc.invoke('divePause'),
  resume:()=>ipc.invoke('diveResume'),
  drag:(phase,x,y)=>ipc.invoke('diveDrag',{phase,x,y}),
  resize:height=>ipc.invoke('diveResize',height),
  permissionDecision:(id,allow,choice,always)=>ipc.invoke('divePermissionDecision',id,allow,choice,always===true),
  approvalDecision:(id,allow,always)=>ipc.invoke('diveApprovalDecision',id,allow===true,always===true),
  event:fn=>{if(typeof fn==='function')ipc.on('diveEvent',(_,value)=>fn(value));},
});

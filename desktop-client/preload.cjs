'use strict';
const {contextBridge,ipcRenderer,webUtils}=require('electron');
// Each operation has its own fixed channel. Never expose ipcRenderer or Node APIs.
if(process.isMainFrame){
 let bootstrap={};
 try{bootstrap=ipcRenderer.sendSync('hamster:desktop-bootstrap')||{};if(bootstrap.settings?.restoreWorkspace&&bootstrap.workspace?.tabs)sessionStorage.setItem('hamster.files.tabs.v1.local',JSON.stringify(bootstrap.workspace.tabs))}catch{}
 const call=(action,value)=>ipcRenderer.invoke('hamster:desktop',action,value);
 contextBridge.exposeInMainWorld('hamsterDesktop',{
  initialWorkspace:bootstrap.workspace||{},
  workspaceWindow:bootstrap.workspaceWindow===true,
  showToolbox:()=>call('show-toolbox'),
  mediaSettings:()=>ipcRenderer.invoke('hamster:media','settings'),saveMediaSettings:value=>ipcRenderer.invoke('hamster:media','settings-save',value),
  openMedia:value=>ipcRenderer.invoke('hamster:media','open',value),pinMedia:value=>ipcRenderer.invoke('hamster:media','pin',value),
  mediaReady:()=>ipcRenderer.invoke('hamster:media','ready'),
  getMediaHistory:value=>ipcRenderer.invoke('hamster:media','history-get',value),setMediaHistory:value=>ipcRenderer.invoke('hamster:media','history-set',value),clearMediaHistory:()=>ipcRenderer.invoke('hamster:media','history-clear'),focusMedia:()=>ipcRenderer.invoke('hamster:media','focus'),
  settings:()=>call('settings'),saveSettings:value=>call('settings-save',value),
  captionTheme:dark=>call('caption-theme',dark===true),
  installUpdate:()=>call('install-update'),
  terminalFocus:value=>call('terminal-focus',value),
  openTerminalWindow:id=>call('terminal-window',id),pinTerminalWindow:value=>call('terminal-pin',value),
  readTerminalClipboard:()=>call('terminal-clipboard-read'),writeTerminalClipboard:value=>call('terminal-clipboard-write',value),
  zoom:value=>call('zoom',value),find:(text,forward=true,revision=0)=>call('find',{text,forward,revision}),stopFind:()=>call('find-stop'),
  droppedPaths:files=>call('drop-paths',Array.from(files).map(file=>webUtils.getPathForFile(file)).filter(Boolean)),
  ...(process.platform==='win32'&&{startFileDrag:items=>call('file-drag',items)}),
  workspace:state=>call('workspace',state),restoreWorkspace:()=>call('workspace-get'),
  onChange:callback=>{const listener=(_event,state)=>callback(state);ipcRenderer.on('hamster:desktop-state',listener);return()=>ipcRenderer.removeListener('hamster:desktop-state',listener)},
  onCommand:callback=>{const listener=(_event,command)=>callback(command);ipcRenderer.on('hamster:desktop-command',listener);return()=>ipcRenderer.removeListener('hamster:desktop-command',listener)}
 });
}

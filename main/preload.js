const { contextBridge, ipcRenderer } = require('electron');

const prefix = '--nimos-ui-origin=';
const originArgument = process.argv.find(argument => argument.startsWith(prefix));
const appOrigin = originArgument?.slice(prefix.length);
if (process.isMainFrame && appOrigin && location.origin === appOrigin && location.pathname === '/settings') {
  contextBridge.exposeInMainWorld('nimosSettings', {
    read: () => ipcRenderer.invoke('nimos:settings:read'),
    speakers: () => ipcRenderer.invoke('nimos:settings:speakers'),
    audioDevices: () => ipcRenderer.invoke('nimos:settings:audio-devices'),
    save: settings => ipcRenderer.invoke('nimos:settings:save', settings),
  });
}

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('zteamDesktop', {
  // Tells the website this build can capture the screen (older installers don't have this flag).
  screenShare: true,
  notify: (payload) => ipcRenderer.send('notify', payload),
  closeNotification: (tag) => ipcRenderer.send('close-notification', tag),
  flash: () => ipcRenderer.send('flash-taskbar'),
  clearFlash: () => ipcRenderer.send('clear-flash'),
});

// electron/preload.ts
var import_electron = require("electron");
import_electron.contextBridge.exposeInMainWorld("popStudioDesktop", {
  isDesktop: true,
  platform: process.platform,
  openConfigFolder: () => import_electron.ipcRenderer.invoke("pop-studio:open-config-folder")
});

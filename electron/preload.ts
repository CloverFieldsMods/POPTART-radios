import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("popStudioDesktop", {
  isDesktop: true,
  platform: process.platform,
  openConfigFolder: (): Promise<string> =>
    ipcRenderer.invoke("pop-studio:open-config-folder"),
});

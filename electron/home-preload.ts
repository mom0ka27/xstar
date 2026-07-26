import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("xstarHome", {
  getOAuthStatus: () => ipcRenderer.invoke("oauth:status"),
  login: () => ipcRenderer.invoke("oauth:login"),
  logout: () => ipcRenderer.invoke("oauth:logout"),
  openLearning: () => ipcRenderer.invoke("learning:open")
});

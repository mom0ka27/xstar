import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("xstarUserScripts", {
  fetchText: (scriptId: string, url: string, options?: { method?: string; headers?: Record<string, string>; body?: string; responseType?: string }) => ipcRenderer.invoke("userscript:fetch-text", scriptId, url, options),
  requestAi: (scriptId: string, body: string) => ipcRenderer.invoke("userscript:request-ai", scriptId, body)
});

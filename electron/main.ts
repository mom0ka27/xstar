import { app, BrowserWindow, ipcMain, Menu } from "electron";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { isUrlMatched, UserScript } from "./shared";
import { getOAuthStatus, logoutOAuth, startOAuthLogin } from "./oauth";
import { readOAuthSession } from "./oauth-store";
import { oauthConfig } from "./config";
import { learningUrl } from "./config";

let homeWindow: BrowserWindow | undefined;
const learningWindows = new Set<BrowserWindow>();

const forceCloseWindow = (window: BrowserWindow): void => {
  if (window.isDestroyed()) return;
  window.destroy();
};

const trackWindow = (window: BrowserWindow, onClosed: () => void): void => {
  window.on("close", () => {
    if (!window.isDestroyed()) window.destroy();
  });
  window.once("closed", onClosed);
};

const enableClipboardMenu = (window: BrowserWindow): void => {
  window.webContents.on("context-menu", (_event, params) => {
    const items: Electron.MenuItemConstructorOptions[] = [];
    if (params.selectionText) items.push({ role: "copy", label: "复制" });
    if (params.isEditable) {
      items.push({ role: "cut", label: "剪切" }, { role: "paste", label: "粘贴" });
    }
    if (items.length > 0) Menu.buildFromTemplate(items).popup({ window });
  });
};

const parseUserScript = (source: string): Omit<UserScript, "id" | "values"> => {
  const header = source.match(/\/\/\s*==UserScript==([\s\S]*?)\/\/\s*==\/UserScript==/);
  if (!header) throw new Error("未找到有效的 UserScript 元数据头");
  const entries = [...header[1].matchAll(/^\s*\/\/\s*@([\w-]+)\s+(.+?)\s*$/gm)];
  const values = (name: string): string[] => entries.filter((entry) => entry[1] === name).map((entry) => entry[2].trim());
  const matches = values("match");
  if (matches.length === 0) throw new Error("用户脚本必须声明至少一个 @match 规则");
  return { name: values("name")[0] ?? "未命名用户脚本", source, matches, requires: values("require"), resources: Object.fromEntries(values("resource").map((value) => value.split(/\s+/, 2)).filter(([name, url]) => name && url)), connects: values("connect") };
};

const readBuiltInScripts = async (): Promise<UserScript[]> => {
  const filePath = path.join(app.getAppPath(), "assets/userscripts/monkey.js");
  try {
    const source = await readFile(filePath, "utf8");
    return [{ ...parseUserScript(source), id: "builtin-chaoxing-helper", values: {} }];
  } catch {
    return [];
  }
};

const createInjection = (script: UserScript): string => `(() => {
  const definition = ${JSON.stringify(script)};
  const resourceTexts = new Map();
  const loadText = async (url) => { if (url.startsWith("data:")) { const separator = url.indexOf(","); if (separator < 0) throw new Error("无效的 data: 依赖"); const metadata = url.slice(0, separator); const data = url.slice(separator + 1); return metadata.includes(";base64") ? decodeURIComponent(escape(atob(data))) : decodeURIComponent(data); } const response = await window.xstarUserScripts.fetchText(definition.id, url); if (response.status < 200 || response.status >= 300) throw new Error("加载依赖失败: " + response.status); return response.text; };
  const loadDependencies = async () => { for (const url of definition.requires) (0, eval)(await loadText(url)); for (const [name, url] of Object.entries(definition.resources)) resourceTexts.set(name, await loadText(url)); return definition.requires.some((url) => /(?:^|[/.])jquery(?:[/.@-]|$)/i.test(url)) && window.jQuery?.noConflict ? window.jQuery.noConflict(true) : undefined; };
  const isConnected = (url) => { const hostname = new URL(url, location.href).hostname.toLowerCase(); return definition.connects.includes("*") || definition.connects.some((rule) => hostname === rule || hostname.endsWith("." + rule)); };
  const gm = {
    GM_addStyle: (css) => { const style = document.createElement("style"); style.textContent = String(css); document.head.append(style); return style; },
    GM_getResourceText: (name) => resourceTexts.get(name) ?? "",
    GM_getValue: (key, fallback) => { const value = localStorage.getItem("xstar-userscript:${script.id}:" + key); return value === null ? fallback : JSON.parse(value); },
    GM_setValue: (key, value) => localStorage.setItem("xstar-userscript:${script.id}:" + key, JSON.stringify(value)),
    GM_info: { script: { name: definition.name, matches: definition.matches }, scriptHandler: "XStar Desktop" },
    GM_xmlhttpRequest: async (details) => { if (!details?.url || !isConnected(details.url)) throw new Error("请求域名未在 @connect 中声明"); const response = await window.xstarUserScripts.fetchText(definition.id, details.url, { method: details.method, headers: details.headers, body: details.data, responseType: details.responseType }); const result = { status: response.status, statusText: response.statusText, responseText: response.text, response: response.text, responseHeaders: response.responseHeaders || "", finalUrl: response.url }; details.onload?.(result); return result; },
    GM_xstarAIRequest: async (body) => window.xstarUserScripts.requestAi(definition.id, JSON.stringify(body)),
    unsafeWindow: window
  };
  loadDependencies().then((privateJQuery) => Function(...Object.keys(gm), "jQuery", "$", definition.source)(...Object.values(gm), privateJQuery, privateJQuery)).catch((error) => console.error("用户脚本加载失败: " + definition.name, error));
})()`;

const injectMatchingScripts = (page: BrowserWindow, scripts: UserScript[]): void => {
  page.webContents.on("did-finish-load", () => {
    const currentUrl = page.webContents.getURL();
    for (const script of scripts.filter((item) => item.matches.some((pattern) => isUrlMatched(pattern, currentUrl)))) {
      void page.webContents.executeJavaScript(createInjection(script), false);
    }
  });
};

const openLinkInApp = async (url: string, scripts: UserScript[] = []): Promise<void> => {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return;
  }
  if (target.protocol !== "https:" && target.protocol !== "http:") return;
  const page = new BrowserWindow({ width: 1280, height: 860, minWidth: 980, minHeight: 680, title: "浏览页面", webPreferences: { preload: path.join(__dirname, "learning-preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true } });
  learningWindows.add(page);
  trackWindow(page, () => learningWindows.delete(page));
  enableClipboardMenu(page);
  page.webContents.setWindowOpenHandler(({ url: nextUrl }) => {
    void openLinkInApp(nextUrl, scripts);
    return { action: "deny" };
  });
  injectMatchingScripts(page, scripts);
  await page.loadURL(target.href);
};

const openHomePage = async (): Promise<void> => {
  if (homeWindow && !homeWindow.isDestroyed()) {
    homeWindow.focus();
    return;
  }
  homeWindow = new BrowserWindow({ width: 900, height: 700, minWidth: 640, minHeight: 520, title: "XStar Desktop", webPreferences: { preload: path.join(__dirname, "home-preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true } });
  trackWindow(homeWindow, () => { homeWindow = undefined; });
  await homeWindow.loadFile(path.join(__dirname, "../../src/home/index.html"));
};

const openLearningPage = async (): Promise<void> => {
  const auth = await getOAuthStatus();
  if (!auth.loggedIn) throw new Error("请先完成 OAuth2 登录");
  const builtInScripts = await readBuiltInScripts();
  const scripts = builtInScripts;
  const page = new BrowserWindow({ width: 1280, height: 860, minWidth: 980, minHeight: 680, title: "学习平台", webPreferences: { preload: path.join(__dirname, "learning-preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true } });
  learningWindows.add(page);
  trackWindow(page, () => learningWindows.delete(page));
  enableClipboardMenu(page);
  page.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    void openLinkInApp(targetUrl, scripts);
    return { action: "deny" };
  });
  injectMatchingScripts(page, scripts);
  await page.loadURL(learningUrl);
};

app.whenReady().then(async () => {
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: "应用", submenu: [{ role: "quit", label: "退出" }] }, { label: "编辑", submenu: [{ role: "undo", label: "撤销" }, { role: "redo", label: "重做" }, { type: "separator" }, { role: "cut", label: "剪切" }, { role: "copy", label: "复制" }, { role: "paste", label: "粘贴" }, { role: "selectAll", label: "全选" }] }, { label: "窗口", submenu: [{ role: "reload", label: "重新加载" }, { role: "toggleDevTools", label: "开发者工具" }] }]));
  ipcMain.handle("userscript:fetch-text", async (event, scriptId: string, url: string, options?: { method?: string; headers?: Record<string, string>; body?: string; responseType?: string }) => {
    const script = (await readBuiltInScripts()).find((item) => item.id === scriptId);
    if (!script) throw new Error("用户脚本不存在");
    const target = new URL(url);
    const isDependency = [...script.requires, ...Object.values(script.resources)].includes(target.href);
    const isConnected = script.connects.includes("*") || script.connects.some((rule) => target.hostname === rule || target.hostname.endsWith(`.${rule}`));
    if (!isDependency && !isConnected) throw new Error("请求地址未在用户脚本元数据中声明");
    const method = options?.method?.toUpperCase() ?? "GET";
    if (!["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].includes(method)) throw new Error("不支持的请求方法");
    const response = await event.sender.session.fetch(target.href, { method, headers: options?.headers, body: options?.body });
    if (options?.responseType === "arraybuffer") {
      const bytes = new Uint8Array(await response.arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return { status: response.status, statusText: response.statusText, text: Buffer.from(binary, "binary").toString("base64"), responseHeaders: response.headers.get("content-type") || "", url: response.url };
    }
    return { status: response.status, statusText: response.statusText, text: await response.text(), url: response.url };
  });
  ipcMain.handle("userscript:request-ai", async (_event, scriptId: string, body: string) => {
    const script = (await readBuiltInScripts()).find((item) => item.id === scriptId);
    if (!script) throw new Error("用户脚本不存在");
    const session = await readOAuthSession();
    if (!session) throw new Error("请先完成 OAuth2 登录");
    let requestBody: unknown;
    try {
      requestBody = JSON.parse(body);
    } catch {
      throw new Error("AI 请求格式无效");
    }
    if (!requestBody || typeof requestBody !== "object" || !Array.isArray((requestBody as { input?: unknown }).input)) throw new Error("AI 请求内容无效");
    const response = await fetch(`${oauthConfig.origin}/api/oauth/v1/responses`, { method: "POST", headers: { "content-type": "application/json", Authorization: `${session.tokenType} ${session.accessToken}` }, body: JSON.stringify(requestBody) });
    return { status: response.status, statusText: response.statusText, text: await response.text() };
  });
  ipcMain.handle("oauth:login", () => startOAuthLogin().then((session) => ({ loggedIn: true, expiresAt: session.expiresAt, scope: session.scope, user: session.user })));
  ipcMain.handle("oauth:status", () => getOAuthStatus());
  ipcMain.handle("oauth:logout", async () => { await logoutOAuth(); for (const window of [...learningWindows]) forceCloseWindow(window); });
  ipcMain.handle("learning:open", () => openLearningPage());
  await openHomePage();
  app.on("activate", () => { void openHomePage(); });
});

app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });

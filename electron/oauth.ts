import { shell } from "electron";
import { createHash, randomBytes } from "node:crypto";
import { createServer, Server } from "node:http";
import { clearOAuthSession, OAuthSession, OAuthUser, readOAuthSession, writeOAuthSession } from "./oauth-store";
import { oauthConfig } from "./config";

type PendingLogin = {
  server: Server;
  state: string;
  codeVerifier: string;
  redirectUri: string;
  timer: NodeJS.Timeout;
};

let pendingLogin: PendingLogin | undefined;

const baseUrl = (path: string): string => new URL(path, oauthConfig.origin).toString();

const ensureOrigin = (): void => {
  const url = new URL(oauthConfig.origin);
  if (url.protocol !== "https:") throw new Error("CPU-web 地址必须使用 HTTPS");
};

const responsePage = (message: string): string => `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>XStar Desktop</title><body><p>${message}</p><script>window.close()</script></body></html>`;

const finishPending = (pending: PendingLogin): void => {
  clearTimeout(pending.timer);
  pending.server.close();
  if (pendingLogin === pending) pendingLogin = undefined;
};

const fetchJson = async <T>(url: string, init: RequestInit): Promise<T> => {
  const response = await fetch(url, init);
  const payload = await response.json().catch(() => null) as { error?: string } | null;
  if (!response.ok) throw new Error(payload?.error || "OAuth 请求失败");
  return payload as T;
};

const asRecord = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {};

const firstValue = (records: Record<string, unknown>[], keys: string[]): unknown => {
  for (const record of records) {
    for (const key of keys) if (record[key] !== undefined && record[key] !== null && record[key] !== "") return record[key];
  }
  return undefined;
};

const normalizeUser = (payload: unknown): OAuthUser | undefined => {
  const root = asRecord(payload);
  const nested = [root.data, root.user, root.profile].map(asRecord);
  const records = [...nested, root];
  const userObject = records.map((record) => asRecord(record.user)).find((record) => Object.keys(record).length > 0);
  const user = firstValue(records, ["username", "preferred_username", "name", "nickname", "login"])
    ?? firstValue(userObject ? [userObject] : [], ["username", "preferred_username", "name", "nickname", "login"]);
  const sub = firstValue(records, ["sub", "id", "userId"]);
  if (user === undefined && sub === undefined) return undefined;
  return {
    sub: sub === undefined ? undefined : String(sub),
    user: typeof user === "object" ? undefined : String(user),
    nickname: typeof userObject?.nickname === "string" ? userObject.nickname : undefined,
    name: typeof userObject?.name === "string" ? userObject.name : undefined,
    username: typeof userObject?.username === "string" ? userObject.username : undefined,
    level: String(firstValue(records, ["level"]) ?? "") || undefined,
    levelName: String(firstValue(records, ["levelName", "level_name"]) ?? "") || undefined,
    aiBalance: Number(firstValue(records, ["aiBalance", "ai_balance"])) || undefined,
    dailyQuota: Number(firstValue(records, ["dailyQuota", "daily_quota"])) || undefined,
    usedToday: Number(firstValue(records, ["usedToday", "used_today"])) || undefined
  };
};

const getUser = async (session: OAuthSession): Promise<OAuthUser | undefined> => {
  const payload = await fetchJson<unknown>(baseUrl("/api/oauth/userinfo"), { headers: { Authorization: `${session.tokenType} ${session.accessToken}` } });
  return normalizeUser(payload);
};

const exchangeCode = async (pending: PendingLogin, code: string): Promise<OAuthSession> => {
  const token = await fetchJson<{ access_token: string; token_type?: string; expires_in: number; scope?: string }>(baseUrl("/api/oauth/token"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ grant_type: "authorization_code", code, redirect_uri: pending.redirectUri, client_id: oauthConfig.clientId, code_verifier: pending.codeVerifier })
  });
  if (!token.access_token || !Number.isFinite(token.expires_in)) throw new Error("OAuth 返回的登录凭据无效");
  const session: OAuthSession = { accessToken: token.access_token, tokenType: token.token_type || "Bearer", expiresAt: Date.now() + token.expires_in * 1000, scope: token.scope || oauthConfig.scope };
  session.user = await getUser(session);
  if (!session.user) throw new Error("未能获取 CPU-web 用户信息");
  await writeOAuthSession(session);
  return session;
};

const stopPending = (): void => {
  if (!pendingLogin) return;
  finishPending(pendingLogin);
};

export const startOAuthLogin = async (): Promise<OAuthSession> => {
  ensureOrigin();
  stopPending();
  const state = randomBytes(32).toString("base64url");
  const codeVerifier = randomBytes(48).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  let resolveLogin: (session: OAuthSession) => void = () => undefined;
  let rejectLogin: (error: Error) => void = () => undefined;
  const result = new Promise<OAuthSession>((resolve, reject) => { resolveLogin = resolve; rejectLogin = reject; });
  const server = createServer((request, response) => {
    const requestUrl = new URL(request.url || "/", "http://127.0.0.1");
    if (request.method !== "GET" || requestUrl.pathname !== oauthConfig.callbackPath) {
      response.writeHead(404).end();
      return;
    }
    const pending = pendingLogin;
    if (!pending || requestUrl.searchParams.get("state") !== pending.state) {
      response.writeHead(400, { "content-type": "text/html; charset=utf-8" }).end(responsePage("登录回调无效，请返回 XStar Desktop 重试。"));
      return;
    }
    const error = requestUrl.searchParams.get("error");
    const code = requestUrl.searchParams.get("code");
    response.writeHead(error || !code ? 400 : 200, { "content-type": "text/html; charset=utf-8" }).end(responsePage(error || !code ? "登录未完成，请返回 XStar Desktop。" : "登录已完成，请返回 XStar Desktop。"));
    finishPending(pending);
    if (error || !code) rejectLogin(new Error(error || "未收到授权码"));
    else void exchangeCode(pending, code).then(resolveLogin).catch(rejectLogin);
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("无法创建 OAuth 回调服务");
  const redirectUri = `http://${oauthConfig.callbackHost}:${address.port}${oauthConfig.callbackPath}`;
  const pending: PendingLogin = { server, state, codeVerifier, redirectUri, timer: setTimeout(() => { finishPending(pending); rejectLogin(new Error("登录等待超时")); }, oauthConfig.loginTimeoutMs) };
  pendingLogin = pending;
  const authorizeUrl = new URL(baseUrl("/api/oauth/authorize"));
  authorizeUrl.search = new URLSearchParams({ response_type: "code", client_id: oauthConfig.clientId, redirect_uri: redirectUri, scope: oauthConfig.scope, state, code_challenge: codeChallenge, code_challenge_method: "S256" }).toString();
  try {
    await shell.openExternal(authorizeUrl.toString());
  } catch (error) {
    finishPending(pending);
    rejectLogin(error instanceof Error ? error : new Error("无法打开 Chrome"));
  }
  return result;
};

export const getOAuthStatus = async (): Promise<{ loggedIn: boolean; expiresAt?: number; scope?: string; user?: OAuthUser }> => {
  const session = await readOAuthSession();
  if (!session) return { loggedIn: false };
  if (!session.user) {
    try {
      session.user = await getUser(session);
      if (session.user) await writeOAuthSession(session);
    } catch {
      await clearOAuthSession();
      return { loggedIn: false };
    }
  }
  return { loggedIn: true, expiresAt: session.expiresAt, scope: session.scope, user: session.user };
};

export const logoutOAuth = async (): Promise<void> => {
  stopPending();
  await clearOAuthSession();
};

export const oauthConfig = {
  origin: "https://cpu.lizmt.cn",
  clientId: "cpu-electron",
  scope: "openid profile ai",
  callbackPath: "/oauth/callback",
  callbackHost: "localhost",
  loginTimeoutMs: 300000
} as const;

export const learningUrl = "https://i.chaoxing.com/";

const loading = document.querySelector("#loading");
const login = document.querySelector("#login");
const account = document.querySelector("#account");
const loginButton = document.querySelector("#login-button");
const logoutButton = document.querySelector("#logout-button");
const openLearning = document.querySelector("#open-learning");
const status = document.querySelector("#status");
const userName = document.querySelector("#user-name");
const userLevel = document.querySelector("#user-level");
const userId = document.querySelector("#user-id");
const aiBalance = document.querySelector("#ai-balance");
const dailyUsage = document.querySelector("#daily-usage");

const setStatus = (message, error = false) => {
  status.textContent = message;
  status.dataset.error = String(error);
};

const showLogin = () => {
  loading.hidden = true;
  login.hidden = false;
  account.hidden = true;
};

const showAccount = (session) => {
  const user = session.user || {};
  loading.hidden = true;
  login.hidden = true;
  account.hidden = false;
  userName.textContent = user.user || user.nickname || user.name || user.username || session.user?.sub || "已登录用户";
  const levelNumber = user.level ?? "";
  const levelName = user.levelName || "";
  userLevel.textContent = levelNumber !== "" ? `Lv.${levelNumber}${levelName ? ` ${levelName}` : ""}` : levelName;
  userId.textContent = user.sub || "—";
  aiBalance.textContent = typeof user.aiBalance === "number" ? String(user.aiBalance) : "—";
  dailyUsage.textContent = typeof user.dailyQuota === "number" ? `${user.usedToday || 0} / ${user.dailyQuota}` : "—";
};

const refresh = async () => {
  try {
    const session = await window.xstarHome.getOAuthStatus();
    if (session.loggedIn) showAccount(session);
    else showLogin();
  } catch (error) {
    showLogin();
    setStatus(error instanceof Error ? error.message : "无法检查登录状态。", true);
  }
};

loginButton.addEventListener("click", async () => {
  loginButton.disabled = true;
  setStatus("正在打开默认浏览器，请完成 OAuth2 登录授权。");
  try {
    showAccount(await window.xstarHome.login());
    setStatus("登录成功。");
  } catch (error) {
    showLogin();
    setStatus(error instanceof Error ? error.message : "登录失败。", true);
  } finally {
    loginButton.disabled = false;
  }
});

openLearning.addEventListener("click", async () => {
  openLearning.disabled = true;
  try {
    await window.xstarHome.openLearning();
    setStatus("学习网站已打开。");
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "无法打开学习网站。", true);
  } finally {
    openLearning.disabled = false;
  }
});

logoutButton.addEventListener("click", async () => {
  try {
    await window.xstarHome.logout();
    showLogin();
    setStatus("已退出登录。");
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "退出登录失败。", true);
  }
});

void refresh();

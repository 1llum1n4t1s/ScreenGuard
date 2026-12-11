// Chrome は Service Worker なので importScripts で読み込む。
// Firefox は manifest の background.scripts が同じ順で先に読み込むため importScripts は存在しない。
if (typeof importScripts === "function") {
  importScripts("/src/shared/ui-localizer.js");
  importScripts("/src/lib/actions.js");
}

const INJECTABLE_PROTOCOLS = Object.freeze(["http:", "https:", "file:"]);

// イミュータブルなステート管理（SW 再起動で揮発するキャッシュ）
let state = Object.freeze({
  theme: Themes.LIGHT,
  glassBlur: BlurConfig.DEFAULT,
});

// popup から指示された最後の tabId をキャッシュ（forwardToActiveTab の tabs.query 往復を削減）
let cachedTabId = null;

// タブ切替・閉鎖時はキャッシュを無効化
chrome.tabs.onActivated.addListener((info) => {
  cachedTabId = info.tabId;
});
chrome.tabs.onRemoved.addListener((tabId) => {
  if (cachedTabId === tabId) cachedTabId = null;
});

// ツールバーのツールチップ。manifest の default_title はブラウザ言語固定なので、
// 選択言語が分かった時点・変更時に上書きする。
function applyActionTitle() {
  chrome.action.setTitle({ title: Localizer.t("defaultTitle", undefined, "Screen Curtain") }).catch(() => {});
}
Localizer.ready.then(applyActionTitle);
Localizer.onChange(applyActionTitle);
chrome.runtime.onInstalled.addListener(async () => {
  await Localizer.ready;
  await Localizer.ensureFresh(); // 拡張更新後に保存済み辞書を作り直す
  applyActionTitle();
});

// ---------- Message Handler ----------
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  // 同一拡張以外（外部ページ・別拡張）からのメッセージは拒否
  if (sender.id !== chrome.runtime.id) return;

  if (request.action === Actions.SHOW_OVERLAY) {
    handleShowOverlay(request)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => {
        console.error("[ScreenGuard] handleShowOverlay failed:", err);
        sendResponse({ ok: false, error: err?.message ?? String(err) });
      });
    return true; // 非同期 sendResponse のため
  }

  if (request.action === Actions.UPDATE_BLUR) {
    // ステートも更新して SHOW_OVERLAY 次回呼び出し時の整合を取る
    state = Object.freeze({ ...state, glassBlur: clampBlur(request.data?.glassBlur) });
    forwardToActiveTab(request);
    return;
  }

  if (request.action === Actions.RESET_PREFS) {
    forwardToActiveTab(request);
    return;
  }
});

async function resolveTabId(request) {
  // popup 側で決定した tabId を優先（アクティブタブ曖昧性を回避）
  if (typeof request?.tabId === "number") return request.tabId;
  if (typeof cachedTabId === "number") return cachedTabId;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab?.id ?? null;
}

async function handleShowOverlay(request) {
  // 選択言語の辞書が読み込まれる前にエラー文言を引かないよう待つ
  await Localizer.ready;
  state = Object.freeze({
    theme: sanitizeTheme(request.data?.theme),
    glassBlur: clampBlur(request.data?.glassBlur),
  });

  const tabId = await resolveTabId(request);
  // 以降の失敗は必ず throw する。早期 return すると listener が ok:true を返してしまい、
  // popup 側は「成功した」と解釈して黙って閉じるため、ユーザーには無反応にしか見えない。
  if (typeof tabId !== "number") {
    throw new Error(Localizer.t("errorNoTargetTab", undefined, "Could not identify the target tab."));
  }
  cachedTabId = tabId;

  // タブ URL のプロトコル検証（chrome://, edge://, about: 等の拡張注入不可領域を除外）
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab?.url || !isInjectableUrl(tab.url)) {
    throw new Error(Localizer.t("errorPageUnavailable", undefined, "This page is not supported."));
  }

  await ensureInjected(tabId);

  const message = {
    action: Actions.SHOW_OVERLAY_CS,
    data: { theme: state.theme, glassBlur: state.glassBlur },
  };

  // content script へオーバーレイ表示指示
  try {
    await chrome.tabs.sendMessage(tabId, message);
  } catch (err) {
    // 拡張の更新・再読み込み後は、ページ側に __screenShadeRunning が残ったまま
    // 旧 content script の受信だけが死ぬことがある。この場合 ensureInjected は
    // 「注入済み」と判断して素通りするため、リロードするまで永久に無反応になる。
    // フラグを落として強制的に注入し直し、1 度だけ再送する。
    console.warn("[ScreenGuard] sendMessage failed, re-injecting:", err);
    await forceReinject(tabId);
    await chrome.tabs.sendMessage(tabId, message);
  }
}

function isInjectableUrl(url) {
  try {
    return INJECTABLE_PROTOCOLS.includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

/** 未注入なら content script 群を注入する */
async function ensureInjected(tabId) {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => window.__screenShadeRunning === true,
  });
  if (result?.result) return;
  await injectContentScripts(tabId);
}

/** 死んだ content script からの復帰用。フラグと残骸を消してから注入し直す */
async function forceReinject(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      // 旧 script が残した host を先に除去する。放置すると閉じるボタンが効かない
      // 孤児オーバーレイがページに残り続ける。
      document.querySelectorAll("#screenShadeHost").forEach((host) => host.remove());
      window.__screenShadeRunning = false;
    },
  });
  await injectContentScripts(tabId);
}

// CSS は shadow root 内で適用するため insertCSS は不要
// actions.js → content-styles.js → content.js の順で window グローバルを揃える
function injectContentScripts(tabId) {
  return chrome.scripting.executeScript({
    target: { tabId },
    files: [
      "src/shared/ui-localizer.js",
      "src/lib/actions.js",
      "src/content/content-styles.js",
      "src/content/content.js",
    ],
  });
}

async function forwardToActiveTab(message) {
  const tabId = await resolveTabId(message);
  if (typeof tabId !== "number") return;
  // content script 未注入タブへの sendMessage は握りつぶし（意図的な silent fail）
  chrome.tabs.sendMessage(tabId, message).catch(() => {});
}

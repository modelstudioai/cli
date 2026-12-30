import { randomBytes } from "node:crypto";
import { type Language, type LocalizedText } from "bailian-cli-core";
import {
  cliBestPracticesDocPage,
  cliOverviewDocPage,
  CLI_LOGIN_VISUAL_VIDEO,
} from "bailian-cli-runtime";
import {
  LOGIN_BRAND_LOGO,
  LOGIN_BRAND_LOGO_EN,
  LOGIN_CASE_THUMBNAIL,
  LOGIN_DOC_THUMBNAIL,
  LOGIN_FLUID_BACKGROUND,
} from "./login-page-assets.ts";

type Localize = (text: LocalizedText) => string;

export type LoginSite = "domestic" | "international";

export type LoginIdentity = {
  /** Main-account UID that owns the session; also the telemetry binding. */
  accountUid?: string;
  /** UID actually signed in — differs from accountUid for a RAM identity. */
  userId?: string;
  /** Whether the gateway returned a valid parentUid, making the account relation verifiable. */
  parentUidVerified?: boolean;
  region?: string;
  workspaceId?: string;
  profileName: string;
  site?: LoginSite;
};

export type LoginPageRequest = {
  kind: "oauth" | "console";
  status: "success" | "processing" | "unavailable";
  identity: LoginIdentity;
  /** Already-scrubbed terminal message, shown only for the unavailable state. */
  detail?: string;
  /** Console origin of the other site, offered as a switch target. */
  switchHref?: string;
};

export type LoginHttpResponse = {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
};

// The visual entry URL answers with a 302 to a short-lived signed link on this CDN host, so
// media-src carries both origins and cannot rely on the entry URL alone.
const VISUAL_CDN_ORIGIN = "https://tbexpand.alicdn.com";
const VISUAL_MEDIA_SRC = `media-src ${new URL(CLI_LOGIN_VISUAL_VIDEO).origin} ${VISUAL_CDN_ORIGIN}`;

// The copy button needs one inline script; a per-response nonce keeps CSP closed to everything else,
// so the page still executes no author-uncontrolled JavaScript.
const pageHeaders = (scriptNonce: string): Record<string, string> => ({
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    `default-src 'none'; script-src 'nonce-${scriptNonce}'; style-src 'unsafe-inline'; ` +
    `img-src data:; ${VISUAL_MEDIA_SRC}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
});

const escapeHtml = (value: unknown) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

/** The command only receives a translator, so the resolved locale is read back through it. */
function pageLanguage(localize: Localize): Language {
  return localize({ "en-US": "en-US", "zh-CN": "zh-CN" }) === "zh-CN" ? "zh-CN" : "en-US";
}

/** OAuth pages follow the site: international opens in English, domestic stays Chinese. */
function defaultPageLanguage(request: LoginPageRequest, localize: Localize): Language {
  if (request.kind === "oauth") {
    return request.identity.site === "international" ? "en-US" : "zh-CN";
  }
  return pageLanguage(localize);
}

/** Display masking keeps an account or workspace identifiable without printing the full ID. */
function maskId(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return trimmed.length > 8
    ? `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`
    : `${trimmed.slice(0, 1)}****`;
}

function resolveText(text: LocalizedText, language: Language): string {
  return typeof text === "string" ? text : (text[language] ?? text["en-US"]);
}

/** Render both locales; CSS hides the inactive one so the client can switch without a reload. */
function bilingual(text: LocalizedText): string {
  if (typeof text === "string") return escapeHtml(text);
  return (
    `<span class="i18n" data-lang="zh-CN">${escapeHtml(text["zh-CN"])}</span>` +
    `<span class="i18n" data-lang="en-US">${escapeHtml(text["en-US"])}</span>`
  );
}

function bilingualHtml(zhHtml: string, enHtml: string): string {
  return (
    `<span class="i18n" data-lang="zh-CN">${zhHtml}</span>` +
    `<span class="i18n" data-lang="en-US">${enHtml}</span>`
  );
}

type PageRow = { label: LocalizedText; value: LocalizedText; tag?: LocalizedText };

const UNKNOWN: LocalizedText = { "en-US": "Unknown", "zh-CN": "未知" };

const TIP_PROMPT: LocalizedText = {
  "en-US": "List the capabilities of the Model Studio CLI and explain what this version can do",
  "zh-CN": "帮我拉出百炼cli的能力清单，并介绍这个版本能做什么",
};
const TIP_COPY: LocalizedText = { "en-US": "Copy", "zh-CN": "复制" };
const TIP_COPIED: LocalizedText = { "en-US": "Copied", "zh-CN": "已复制" };
const TIP_COPY_FAILED: LocalizedText = { "en-US": "Copy failed", "zh-CN": "复制失败" };

/* 结果页唯一的交互脚本：语言下拉 + 复制按钮；每页独立 CSP nonce 白名单。 */
const INTERACTION_SCRIPT = `
(function () {
  var root = document.documentElement;
  var languageMenu = document.getElementById("language-menu");
  var languageTrigger = document.getElementById("language-trigger");
  var languageOptions = document.getElementById("language-options");
  var languageOptionButtons = languageMenu
    ? languageMenu.querySelectorAll(".language-option[data-language]")
    : [];
  function isZh() { return root.lang === "zh-CN"; }
  function languageKey() { return isZh() ? "zh" : "en"; }
  function setLanguageMenuOpen(open) {
    if (!languageTrigger || !languageOptions) return;
    languageOptions.hidden = !open;
    languageTrigger.setAttribute("aria-expanded", open ? "true" : "false");
  }
  function syncTitle() {
    document.title = root.getAttribute(isZh() ? "data-title-zh" : "data-title-en") || document.title;
  }
  function syncLinks() {
    var links = document.querySelectorAll("a.link[data-href-zh]");
    for (var index = 0; index < links.length; index += 1) {
      var link = links[index];
      link.href = link.getAttribute(isZh() ? "data-href-zh" : "data-href-en") || link.href;
    }
  }
  function syncCodeTitle() {
    var code = document.querySelector(".tip-text");
    if (!code) return;
    code.title = code.getAttribute(isZh() ? "data-title-zh" : "data-title-en") || "";
  }
  function syncLanguageOptions() {
    for (var index = 0; index < languageOptionButtons.length; index += 1) {
      var option = languageOptionButtons[index];
      option.setAttribute(
        "aria-selected",
        option.getAttribute("data-language") === root.lang ? "true" : "false",
      );
    }
  }
  function syncAll() {
    syncTitle();
    syncLinks();
    syncCodeTitle();
    syncLanguageOptions();
  }
  function applyLanguage(language) {
    if (language !== "zh-CN" && language !== "en-US") return;
    root.lang = language;
    syncAll();
  }
  function focusSelectedLanguageOption() {
    for (var index = 0; index < languageOptionButtons.length; index += 1) {
      var option = languageOptionButtons[index];
      if (option.getAttribute("data-language") === root.lang) {
        option.focus();
        return;
      }
    }
    if (languageOptionButtons.length) languageOptionButtons[0].focus();
  }
  function focusLanguageOption(direction) {
    if (!languageOptionButtons.length) return;
    var active = document.activeElement;
    var currentIndex = -1;
    for (var index = 0; index < languageOptionButtons.length; index += 1) {
      if (languageOptionButtons[index] === active) currentIndex = index;
    }
    var nextIndex = currentIndex < 0 ? 0 : currentIndex + direction;
    if (nextIndex < 0) nextIndex = languageOptionButtons.length - 1;
    if (nextIndex >= languageOptionButtons.length) nextIndex = 0;
    languageOptionButtons[nextIndex].focus();
  }
  syncAll();
  document.addEventListener("click", function (event) {
    var target = event.target;
    if (!target || !target.closest) return;
    if (target.closest("#language-trigger")) {
      var willOpen = languageOptions && languageOptions.hidden;
      setLanguageMenuOpen(!!willOpen);
      if (willOpen) focusSelectedLanguageOption();
      return;
    }
    var languageOption = target.closest(".language-option[data-language]");
    if (languageOption) {
      applyLanguage(languageOption.getAttribute("data-language") || "");
      setLanguageMenuOpen(false);
      if (languageTrigger) languageTrigger.focus();
      return;
    }
    if (languageMenu && !languageMenu.contains(target)) setLanguageMenuOpen(false);
    var button = target.closest(".copy-btn");
    if (!button) return;
    function attribute(name) {
      return button.getAttribute("data-" + name + "-" + languageKey()) || "";
    }
    var label = button.querySelector(".copy-label");
    function setLabel(kind) {
      if (!label) return;
      var spans = label.querySelectorAll("[data-lang]");
      for (var index = 0; index < spans.length; index += 1) {
        var span = spans[index];
        var spanLanguage = span.getAttribute("data-lang") === "zh-CN" ? "zh" : "en";
        span.textContent = button.getAttribute("data-" + kind + "-" + spanLanguage) || "";
      }
    }
    function flash() {
      setLabel("done");
      window.setTimeout(function () { setLabel("label"); }, 2000);
    }
    function fail() {
      var code = document.querySelector(".tip-text");
      if (code && window.getSelection) {
        var selection = window.getSelection();
        if (selection) {
          var range = document.createRange();
          range.selectNodeContents(code);
          selection.removeAllRanges();
          selection.addRange(range);
        }
      }
      setLabel("fail");
      window.setTimeout(function () { setLabel("label"); }, 4000);
    }
    function fallback() {
      var area = document.createElement("textarea");
      area.value = attribute("tip");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      var copied = false;
      try { copied = document.execCommand("copy"); } catch (error) { copied = false; }
      document.body.removeChild(area);
      if (copied) flash();
      else fail();
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(attribute("tip")).then(flash, fallback);
    } else {
      fallback();
    }
  });
  document.addEventListener("keydown", function (event) {
    if (!languageMenu || !languageTrigger || !languageOptions) return;
    if (event.key === "Escape" && !languageOptions.hidden) {
      setLanguageMenuOpen(false);
      languageTrigger.focus();
      return;
    }
    if (languageOptions.hidden) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      focusLanguageOption(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      focusLanguageOption(-1);
    } else if (event.key === "Home") {
      event.preventDefault();
      if (languageOptionButtons.length) languageOptionButtons[0].focus();
    } else if (event.key === "End") {
      event.preventDefault();
      if (languageOptionButtons.length) {
        languageOptionButtons[languageOptionButtons.length - 1].focus();
      }
    }
  });
  if (languageMenu) {
    languageMenu.addEventListener("focusout", function (event) {
      if (!languageMenu.contains(event.relatedTarget)) setLanguageMenuOpen(false);
    });
  }
})();
`;

function identityType(identity: LoginIdentity): LocalizedText {
  const { userId, accountUid, parentUidVerified } = identity;
  if (!userId || !accountUid || !parentUidVerified) return UNKNOWN;
  return userId === accountUid
    ? { "en-US": "Alibaba Cloud account", "zh-CN": "主账号" }
    : { "en-US": "RAM user", "zh-CN": "RAM 用户" };
}

function siteName(site: LoginSite | undefined): LocalizedText {
  return site === "international"
    ? { "en-US": "Global site", "zh-CN": "国际站" }
    : { "en-US": "China site", "zh-CN": "中国站" };
}

const DEFAULT_WORKSPACE_TAG: LocalizedText = {
  "en-US": "Default workspace",
  "zh-CN": "默认业务空间",
};

function pageRows(request: LoginPageRequest): PageRow[] {
  const { identity } = request;
  const account = maskId(identity.accountUid);
  const workspace = maskId(identity.workspaceId);
  const accountRow: PageRow = {
    label: { "en-US": "Account", "zh-CN": "脱敏账号" },
    value: account ?? UNKNOWN,
  };
  const profileRow: PageRow = {
    label: { "en-US": "Profile", "zh-CN": "profile 名" },
    value: `profile ${identity.profileName}`,
  };
  if (request.kind === "oauth")
    return [
      accountRow,
      { label: { "en-US": "Identity type", "zh-CN": "身份类型" }, value: identityType(identity) },
      {
        label: { "en-US": "Region and workspace", "zh-CN": "地域与业务空间" },
        value: [identity.region, workspace].filter(Boolean).join(" / ") || "—",
        tag: workspace ? undefined : DEFAULT_WORKSPACE_TAG,
      },
      profileRow,
    ];
  return [
    accountRow,
    {
      label: { "en-US": "Workspace", "zh-CN": "业务空间" },
      value: workspace ?? "—",
      tag: workspace ? undefined : DEFAULT_WORKSPACE_TAG,
    },
    profileRow,
    { label: { "en-US": "Site", "zh-CN": "站点" }, value: siteName(identity.site) },
  ];
}

const INFO_ICON =
  '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
  '<circle cx="8" cy="8" r="6.5" stroke="currentColor" stroke-width="1.2"/>' +
  '<path d="M8 7.3v3.2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>' +
  '<circle cx="8" cy="5.1" r="0.95" fill="currentColor"/></svg>';

const CSS = `
:root{
  --ink:#14151c;--muted:#14151c99;--soft:#14151ccc;--line:#e9e9ed;
  --primary:#2564f8;--primary-bg:#f0f7ff;--primary-line:#cee1ff;
  --tag-bg:#14151c0a;--tag-ink:#14151c99;--danger:#b42318;
  --grad:linear-gradient(106deg,#4a7dff 10%,#41ffd3 97%);
  --font:"Inter","PingFang SC","Microsoft YaHei",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
  /* One unit is one pixel of the 1440x900 design frame, bounded by both axes so the composition fills the width and the type still scales down on short screens. */
  --u:min(0.069444vw,0.111111vh);
  --pad-l:clamp(16px,2.083vw,120px);
  --pad-r:clamp(24px,7.639vw,420px);
  --pad-y:clamp(16px,min(2.083vw,3.333vh),120px);
  --gap:clamp(24px,7.639vw,420px);
}
*{box-sizing:border-box}
html[lang="zh-CN"] .i18n[data-lang="en-US"],html[lang="en-US"] .i18n[data-lang="zh-CN"]{display:none}
body{margin:0;background:#fff;color:var(--ink);font-family:var(--font);-webkit-font-smoothing:antialiased}
.page{position:relative;--topbar-pad-top:clamp(12px,calc(20 * var(--u)),40px);--topbar-pad-x:clamp(16px,3.333vw,64px);--topbar-btn:clamp(30px,calc(34 * var(--u)),64px);min-height:100vh;min-height:100dvh;display:flex;flex-direction:column}
/* The navigation overlays the page like the design; it must not push the content or shrink the visual card. */
.topbar{position:absolute;z-index:2;top:0;left:0;right:0;display:flex;justify-content:flex-end;align-items:center;gap:clamp(6px,calc(8 * var(--u)),16px);padding:var(--topbar-pad-top) var(--topbar-pad-x) 0;font-size:clamp(14px,calc(14 * var(--u)),24px);line-height:1.2;color:var(--muted)}
.topbar>a{display:inline-flex;align-items:center;height:var(--topbar-btn);padding:0 clamp(12px,calc(16 * var(--u)),28px);border:0;border-radius:100px;background:#000;color:#fff;font-family:inherit;font-size:inherit;line-height:1;text-decoration:none;cursor:pointer}
.language-menu{position:relative;display:inline-flex;align-items:center;font-size:clamp(14px,calc(14 * var(--u)),24px);line-height:clamp(20px,calc(22 * var(--u)),40px)}
.language-trigger{display:inline-flex;align-items:center;justify-content:center;gap:clamp(4px,calc(6 * var(--u)),12px);height:clamp(32px,calc(36 * var(--u)),72px);padding:0 clamp(12px,calc(15 * var(--u)),30px);border:0;border-radius:clamp(12px,calc(14 * var(--u)),28px);background:transparent;color:rgba(20,21,28,.8);font-family:inherit;font-size:inherit;font-weight:400;line-height:inherit;cursor:pointer}
.language-trigger:hover{background:rgba(20,21,28,.04)}
.language-trigger:focus-visible{outline:2px solid var(--primary);outline-offset:2px}
.language-trigger svg{display:block;flex:0 0 auto;width:clamp(14px,calc(16 * var(--u)),32px);height:clamp(14px,calc(16 * var(--u)),32px);color:rgba(20,21,28,.6)}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.language-options{position:absolute;z-index:10;top:calc(100% + clamp(3px,calc(4 * var(--u)),8px));right:0;width:clamp(160px,calc(200 * var(--u)),400px);display:flex;flex-direction:column;padding:clamp(3px,calc(4 * var(--u)),8px);border-radius:clamp(12px,calc(16 * var(--u)),32px);background:rgba(255,255,255,.93);box-shadow:0 6px 10px rgba(0,0,0,.05);outline:1px solid #f2f2f4;outline-offset:-1px;-webkit-backdrop-filter:blur(50px);backdrop-filter:blur(50px)}
.language-options[hidden]{display:none}
.language-option{display:flex;align-items:center;width:100%;height:clamp(30px,calc(32 * var(--u)),64px);padding:clamp(4px,calc(5 * var(--u)),10px) clamp(10px,calc(12 * var(--u)),24px);border:0;border-radius:clamp(10px,calc(12 * var(--u)),24px);background:transparent;color:rgba(20,21,28,.8);font-family:inherit;font-size:clamp(12px,calc(13 * var(--u)),26px);font-weight:400;line-height:clamp(18px,calc(20 * var(--u)),40px);text-align:left;cursor:pointer}
.language-option:hover,.language-option[aria-selected="true"]{background:rgba(20,21,28,.04)}
.language-option:focus-visible{outline:2px solid var(--primary);outline-offset:-2px}
/* Columns follow the design frame (left padding + 660:gap 110:panel 530 + right padding 110);
   the right column takes whatever a wider viewport adds, and the block stays vertically safe. */
.shell{--card-w:min(45.833vw,calc((100vh - 2 * var(--pad-y)) * 0.7857));flex:1;display:grid;grid-template-columns:var(--card-w) minmax(0,1fr);gap:var(--gap);padding:var(--pad-y) var(--pad-r) var(--pad-y) var(--pad-l);align-items:start;align-content:start}
/* The card keeps its portrait ratio and is capped by the viewport height instead of a pixel width. */
.visual{position:relative;width:100%;aspect-ratio:660/840;border-radius:clamp(24px,calc(44 * var(--u)),80px);overflow:hidden;background:#e8f0ff}
.visual-bg{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.band{position:absolute;width:140.1%;height:30.2%;background:#fff;border-radius:50%;transform:rotate(18.12deg)}
.band-1{left:-18.6%;top:75.2%;filter:blur(40px)}
.band-2{left:-6%;top:-5.7%;filter:blur(50px)}
.visual-brand{position:absolute;left:clamp(16px,calc(32 * var(--u)),64px);top:clamp(16px,calc(32 * var(--u)),64px);display:flex;align-items:center;gap:clamp(3px,calc(4 * var(--u)),8px)}
.visual-brand img{display:block;width:clamp(88px,calc(129.375 * var(--u)),240px);height:auto}
/* The official English lockup stacks a two-line wordmark, so its glyphs are only 29% of the lockup
   height; rendering it at the Chinese 24px row would leave 7px text, hence the taller row. */
.visual-brand .visual-brand-en{width:auto;height:clamp(22px,calc(36 * var(--u)),66px)}
.visual-brand span{font-size:clamp(13px,calc(16 * var(--u)),28px);line-height:1.5;color:#000}
.visual-headline{position:absolute;left:clamp(16px,calc(32 * var(--u)),64px);right:clamp(16px,calc(32 * var(--u)),64px);bottom:clamp(10px,calc(39.84 * var(--u)),72px);margin:0;font-size:clamp(16px,calc(32 * var(--u)),60px);line-height:1.4;font-weight:500;letter-spacing:-0.5px;color:var(--ink)}
/* The design frame anchors the column at y=140 (= pad-y 30 + 110); centering drifts on taller viewports. */
.panel{display:flex;flex-direction:column;gap:clamp(24px,calc(48 * var(--u)),96px);margin-top:calc(110 * var(--u))}
.head{display:flex;flex-direction:column;gap:clamp(8px,calc(12 * var(--u)),24px)}
/* The brand lives in the visual card, so the stacked layout states it in text instead. */
.brandline{display:none;margin:0;font-size:clamp(13px,calc(14 * var(--u)),22px);line-height:1.5;color:var(--muted)}
.title{margin:0;display:flex;align-items:baseline;gap:clamp(5px,calc(8 * var(--u)),16px);font-size:clamp(28px,calc(44 * var(--u)),88px);line-height:1.45;font-weight:600;letter-spacing:-1px}
.title .brand{background:var(--grad);-webkit-background-clip:text;background-clip:text;color:transparent}
.title .state{color:#171717}
.sub{margin:0;font-size:clamp(14px,calc(16 * var(--u)),32px);line-height:1.5;color:var(--muted)}
.detail{display:flex;flex-direction:column;gap:clamp(12px,calc(16 * var(--u)),32px)}
.notice{margin:0;display:flex;align-items:center;gap:clamp(6px,calc(8 * var(--u)),16px);padding:clamp(8px,calc(10 * var(--u)),20px);border-radius:clamp(16px,calc(20 * var(--u)),36px);background:var(--primary-bg);font-size:clamp(12px,calc(12 * var(--u)),24px);line-height:1.667;color:var(--soft)}
.notice .ic{display:flex;align-items:center;justify-content:center;flex:0 0 clamp(18px,calc(24 * var(--u)),44px);height:clamp(16px,calc(20 * var(--u)),36px);color:var(--primary)}
.notice.is-danger{background:#fef3f2;color:#b42318cc}
.notice.is-danger .ic{color:var(--danger)}
.card{display:flex;flex-direction:column;gap:clamp(12px,calc(16 * var(--u)),32px);padding:clamp(12px,calc(16 * var(--u)),32px);border:1px solid var(--line);border-radius:clamp(16px,calc(20 * var(--u)),36px)}
.row{display:flex;align-items:center;min-height:clamp(22px,calc(24 * var(--u)),48px)}
.row .k{flex:0 0 clamp(110px,calc(140 * var(--u)),240px);font-size:clamp(13px,calc(14 * var(--u)),28px);line-height:1.571;color:var(--muted)}
.row .v{display:flex;align-items:center;gap:clamp(6px,calc(8 * var(--u)),16px);font-size:clamp(13px,calc(14 * var(--u)),28px);line-height:1.571;color:var(--ink);min-width:0;overflow-wrap:anywhere}
.tag{display:inline-flex;align-items:center;flex:0 0 auto;height:clamp(22px,calc(24 * var(--u)),44px);padding:0 clamp(6px,calc(8 * var(--u)),16px);border:1px solid var(--primary-line);border-radius:clamp(7px,calc(8 * var(--u)),14px);background:var(--primary-bg);font-size:clamp(11px,calc(12 * var(--u)),24px);color:var(--primary);white-space:nowrap}
/* Agent 提示语卡：普通描边外框 + 灰底单行提示词盒 + 黑胶囊复制按钮 */
.tip{display:flex;flex-direction:column;gap:clamp(12px,calc(16 * var(--u)),32px);padding:clamp(12px,calc(16 * var(--u)),32px);border:1px solid var(--line);border-radius:clamp(16px,calc(20 * var(--u)),36px)}
.tip-label{margin:0;font-size:clamp(13px,calc(14 * var(--u)),28px);line-height:1.571;color:var(--muted)}
.tip-box{display:flex;align-items:center;gap:clamp(8px,calc(12 * var(--u)),24px);padding:clamp(10px,calc(16 * var(--u)),32px);border-radius:clamp(12px,calc(20 * var(--u)),40px);background:#f2f2f4}
.tip-text{flex:1;min-width:0;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:clamp(11px,calc(13 * var(--u)),24px);line-height:1.5;color:#373b44;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.copy-btn{flex:0 0 auto;display:inline-flex;align-items:center;gap:clamp(4px,calc(6 * var(--u)),12px);justify-content:center;padding:clamp(4px,calc(6 * var(--u)),14px) clamp(10px,calc(16 * var(--u)),28px);border:none;border-radius:100px;background:#16171c;color:#fff;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:clamp(12px,calc(14 * var(--u)),24px);line-height:1.4;cursor:pointer}
.copy-btn svg{width:1.15em;height:1.15em;display:block}
.copy-btn:hover{opacity:.85}
.error{margin:0;padding:clamp(10px,calc(12 * var(--u)),24px) clamp(12px,calc(16 * var(--u)),32px);border:1px solid #fcdcd9;border-radius:clamp(16px,calc(20 * var(--u)),36px);background:#fef3f2;font-size:clamp(13px,calc(14 * var(--u)),28px);line-height:1.571;color:var(--danger);overflow-wrap:anywhere}
/* Always reserve two columns: a lone international card stays half-width instead of growing across the panel. */
.cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:clamp(10px,calc(12 * var(--u)),24px)}
.link{display:flex;align-items:center;gap:clamp(6px,calc(8 * var(--u)),16px);padding:clamp(6px,calc(8 * var(--u)),16px) clamp(12px,calc(16 * var(--u)),32px) clamp(6px,calc(8 * var(--u)),16px) clamp(6px,calc(8 * var(--u)),16px);border:1px solid var(--line);border-radius:clamp(12px,calc(16 * var(--u)),30px);background:#fff;color:inherit;text-decoration:none;min-width:0}
.link:hover{border-color:var(--primary-line);background:#fbfcff}
.thumb{position:relative;flex:0 0 clamp(72px,calc(100 * var(--u)),180px);width:clamp(72px,calc(100 * var(--u)),180px);height:clamp(44px,calc(60 * var(--u)),108px);border-radius:clamp(10px,calc(12 * var(--u)),24px);overflow:hidden;background:#fff}
.thumb img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.thumb-case img{inset:auto;left:-7.34%;top:-26.95%;width:107.34%;height:auto}
.thumb-doc img{inset:auto;left:-238.34%;top:-272.9%;width:338.34%;height:auto}
.thumb span{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-family:Arial,"Helvetica Neue",sans-serif;font-size:clamp(13px,calc(16 * var(--u)),28px);font-weight:700;line-height:1;text-transform:uppercase;color:#fff}
.meta{display:flex;flex-direction:column;gap:clamp(3px,calc(4 * var(--u)),8px);min-width:0}
.name{font-family:Arial,"Helvetica Neue",sans-serif;font-size:clamp(13px,calc(13 * var(--u)),26px);line-height:1.385;letter-spacing:-0.147px;color:#000;overflow-wrap:anywhere}
.chips{display:flex;flex-wrap:wrap;gap:clamp(2px,calc(2 * var(--u)),4px)}
.chip{display:inline-flex;align-items:center;height:clamp(15px,calc(16 * var(--u)),30px);padding:0 clamp(4px,calc(5 * var(--u)),10px);border:1px solid var(--line);border-radius:clamp(4px,calc(5 * var(--u)),10px);background:var(--tag-bg);font-size:clamp(8px,calc(8 * var(--u)),16px);line-height:1;color:var(--tag-ink);white-space:nowrap}
/* Below this the portrait card costs more than it gives: stack and lead with the result. */
@media (max-width:900px),(max-height:560px){
  .shell{grid-template-columns:minmax(0,1fr);gap:28px;padding:20px}
  .visual{display:none}
  .brandline{display:block}
  .panel{gap:28px;max-width:680px;margin-top:0}
  .topbar{position:relative;padding:14px 20px 0}
  .tip-box{align-items:flex-start}
  .tip-text{white-space:normal;overflow:visible;text-overflow:clip}
}
@media (max-width:600px){
  .shell{padding:16px}
  .cards{grid-template-columns:minmax(0,1fr)}
  .title{letter-spacing:-0.5px}
  .row{flex-direction:column;align-items:flex-start;gap:2px}
  .row .k{flex:0 0 auto}
}
@media (prefers-reduced-motion:reduce){
  /* CSS cannot pause a video, so the still underneath becomes the visual and the loop is dropped. */
  .visual-motion{display:none}
  .link:hover{background:none}
}
`;

function renderRows(rows: PageRow[]): string {
  return rows
    .map(
      (row) =>
        `<div class="row"><span class="k">${bilingual(row.label)}</span>` +
        `<span class="v">${bilingual(row.value)}` +
        (row.tag ? `<span class="tag">${bilingual(row.tag)}</span>` : "") +
        `</span></div>`,
    )
    .join("");
}

function renderLinkCard(
  thumbnail: string,
  thumbnailKind: "case" | "doc",
  badge: string,
  name: LocalizedText,
  chips: LocalizedText[],
  hrefs: Record<Language, string>,
  language: Language,
): string {
  return (
    `<a class="link" href="${escapeHtml(hrefs[language])}" data-href-zh="${escapeHtml(hrefs["zh-CN"])}" data-href-en="${escapeHtml(hrefs["en-US"])}" target="_blank" rel="noopener noreferrer">` +
    `<span class="thumb thumb-${thumbnailKind}"><img src="${thumbnail}" alt=""><span>${escapeHtml(badge)}</span></span>` +
    `<span class="meta"><span class="name">${bilingual(name)}</span>` +
    `<span class="chips">${chips
      .map((chip) => `<span class="chip">${bilingual(chip)}</span>`)
      .join("")}</span></span></a>`
  );
}

export function renderLoginPage(request: LoginPageRequest, localize: Localize): LoginHttpResponse {
  const processing = request.status === "processing";
  const failed = request.status === "unavailable";
  const language = defaultPageLanguage(request, localize);
  const docsSite = request.identity.site === "international" ? "international" : "domestic";
  const scriptNonce = randomBytes(12).toString("base64url");
  const title: LocalizedText = processing
    ? { "en-US": "Model Studio CLI sign-in in progress", "zh-CN": "百炼 CLI 正在登录" }
    : failed
      ? { "en-US": "Model Studio CLI sign-in incomplete", "zh-CN": "百炼 CLI 登录未完成" }
      : { "en-US": "Model Studio CLI sign-in success", "zh-CN": "百炼 CLI 登录成功" };
  const headline: LocalizedText = processing
    ? { "en-US": "Finishing sign-in", "zh-CN": "正在完成登录" }
    : failed
      ? { "en-US": "Sign-in incomplete", "zh-CN": "登录未完成" }
      : { "en-US": "Signed in", "zh-CN": "登录成功" };
  const subline: LocalizedText = processing
    ? {
        "en-US":
          "Authorization was received. The CLI is finishing sign-in; keep this page open and return to the terminal for the result.",
        "zh-CN": "已收到授权，CLI 正在完成登录，请保持页面打开并返回终端查看结果。",
      }
    : failed
      ? {
          "en-US": "This browser authorization did not complete. No credentials were saved.",
          "zh-CN": "本次浏览器授权未完成，凭证未保存。",
        }
      : request.kind === "oauth"
        ? {
            "en-US": "You connected Alibaba Cloud Model Studio to the CLI through Aliyun OAuth.",
            "zh-CN": "您已通过 CLI 使用阿里云 OAuth 接入阿里云百炼。",
          }
        : {
            "en-US": "You connected Alibaba Cloud Model Studio to the CLI from the Console.",
            "zh-CN": "您已通过 CLI 从控制台接入阿里云百炼。",
          };
  const notice: LocalizedText = processing
    ? {
        "en-US": "Please wait. Do not refresh or submit the authorization again.",
        "zh-CN": "请稍候，不要刷新页面或重复提交授权。",
      }
    : failed
      ? {
          "en-US":
            "Return to the terminal for the error details, then run the login command again. This page can be closed.",
          "zh-CN": "返回终端查看错误详情后重新执行登录命令；此页面可以关闭。",
        }
      : {
          "en-US": "Return to the terminal to continue. This page can be closed.",
          "zh-CN": "返回终端继续操作；此页面可以关闭。",
        };
  const rows = request.status === "success" ? pageRows(request) : [];
  const otherSite = request.identity.site === "international" ? "domestic" : "international";
  const siteSwitchLabel = (targetLanguage: Language) =>
    `${resolveText({ "en-US": "Currently on the", "zh-CN": "当前在" }, targetLanguage)} ` +
    `${resolveText(siteName(request.identity.site), targetLanguage)}` +
    `${resolveText({ "en-US": ", switch to", "zh-CN": "，切换到" }, targetLanguage)}`;
  const siteSwitch =
    request.kind === "console" && request.switchHref
      ? `<span>${bilingualHtml(
          escapeHtml(siteSwitchLabel("zh-CN")),
          escapeHtml(siteSwitchLabel("en-US")),
        )}</span><a href="${escapeHtml(request.switchHref)}" target="_blank" rel="noopener noreferrer">${bilingual(
          siteName(otherSite),
        )}</a>`
      : "";
  const showLanguageSwitch =
    request.kind === "oauth" &&
    request.status === "success" &&
    request.identity.site === "international";
  const languageOption = (value: Language, label: string) =>
    `<button type="button" class="language-option" role="option" data-language="${value}" aria-selected="${
      language === value ? "true" : "false"
    }">${label}</button>`;
  const languageSwitch = showLanguageSwitch
    ? `<div class="language-menu" id="language-menu">` +
      `<button type="button" class="language-trigger" id="language-trigger" aria-haspopup="listbox" aria-expanded="false" aria-controls="language-options">` +
      `<svg class="language-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">` +
      `<path d="M3.2 3.6h6.4M6.4 2.2v1.4M3.8 3.6c.25 3.2 1.9 5.8 4.5 7.2M9.7 3.6C9.2 6.7 7.7 9.2 5 10.8M9.2 13.1 11.7 6.9l2.5 6.2M10 11.4h3.4" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/>` +
      `</svg>` +
      `<span class="sr-only">${bilingual({ "en-US": "Language", "zh-CN": "语言" })}</span>` +
      `<span class="language-current">${bilingual({ "en-US": "English", "zh-CN": "中文" })}</span>` +
      `<svg class="language-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/></svg>` +
      `</button>` +
      `<div class="language-options" id="language-options" role="listbox" aria-labelledby="language-trigger" hidden>` +
      languageOption("en-US", "English") +
      languageOption("zh-CN", "中文") +
      `</div></div>`
    : "";
  const topbar =
    siteSwitch || languageSwitch
      ? `<header class="topbar">${siteSwitch}${languageSwitch}</header>`
      : "";
  const headlineLine1: LocalizedText = {
    "en-US": "The command line entry for agents",
    "zh-CN": "面向 Agent 的命令行入口",
  };
  const headlineLine2: LocalizedText = {
    "en-US": "One command for all of Model Studio",
    "zh-CN": "一个命令调度阿里云百炼全栈能力",
  };
  const visualHeadline = (targetLanguage: Language) =>
    `${escapeHtml(resolveText(headlineLine1, targetLanguage))}<br>${escapeHtml(
      resolveText(headlineLine2, targetLanguage),
    )}`;
  const bestPracticesHrefs: Record<Language, string> = {
    "zh-CN": cliBestPracticesDocPage("zh-CN"),
    "en-US": cliBestPracticesDocPage("en-US"),
  };
  const overviewHrefs: Record<Language, string> = {
    "zh-CN": cliOverviewDocPage(docsSite, "zh-CN"),
    "en-US": cliOverviewDocPage(docsSite, "en-US"),
  };
  const localizedAttr = (name: string, text: LocalizedText) =>
    `data-${name}-zh="${escapeHtml(resolveText(text, "zh-CN"))}" data-${name}-en="${escapeHtml(
      resolveText(text, "en-US"),
    )}"`;
  const copyAttributes = `${localizedAttr("tip", TIP_PROMPT)} ${localizedAttr("label", TIP_COPY)} ${localizedAttr(
    "done",
    TIP_COPIED,
  )} ${localizedAttr("fail", TIP_COPY_FAILED)}`;
  const tipTitle = (targetLanguage: Language) =>
    escapeHtml(resolveText(TIP_PROMPT, targetLanguage));
  const includeScript = rows.length > 0 || showLanguageSwitch;

  const body =
    `<!doctype html><html lang="${language}" data-title-zh="${escapeHtml(
      resolveText(title, "zh-CN"),
    )}" data-title-en="${escapeHtml(resolveText(title, "en-US"))}"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="robots" content="noindex"><title>${escapeHtml(resolveText(title, language))}</title>` +
    `<style>${CSS}</style></head><body><div class="page">${topbar}<main class="shell">` +
    `<section class="visual" aria-hidden="true"><img class="visual-bg" src="${LOGIN_FLUID_BACKGROUND}" alt="">` +
    // Autoplay needs the muted content attribute, and the native PiP / remote-playback menus are
    // the only other way a control surface could appear on a control-less video.
    `<video class="visual-bg visual-motion" src="${CLI_LOGIN_VISUAL_VIDEO}" autoplay muted loop playsinline disablepictureinpicture disableremoteplayback preload="auto"></video>` +
    `<i class="band band-1"></i><i class="band band-2"></i>` +
    // The English lockup already carries "/ CLI", so the whole row is swapped rather than reused.
    `<div class="visual-brand">` +
    `<img class="i18n" data-lang="zh-CN" src="${LOGIN_BRAND_LOGO}" alt="">` +
    `<span class="i18n" data-lang="zh-CN">/ CLI</span>` +
    `<img class="i18n visual-brand-en" data-lang="en-US" src="${LOGIN_BRAND_LOGO_EN}" alt="">` +
    `</div>` +
    `<p class="visual-headline">${bilingualHtml(visualHeadline("zh-CN"), visualHeadline("en-US"))}</p></section>` +
    `<section class="panel"><div class="head"><p class="brandline">${bilingual({
      "en-US": "Alibaba Cloud Model Studio / CLI",
      "zh-CN": "阿里云百炼 / CLI",
    })}</p><h1 class="title"><span class="brand">CLI</span>` +
    `<span class="state">${bilingual(headline)}</span></h1>` +
    `<p class="sub">${bilingual(subline)}</p></div>` +
    `<div class="detail"><p class="notice${failed ? " is-danger" : ""}">` +
    `<span class="ic">${INFO_ICON}</span><span>${bilingual(notice)}</span></p>` +
    (rows.length
      ? `<div class="card">${renderRows(rows)}</div>` +
        `<div class="tip"><p class="tip-label">${bilingual({
          "en-US": "Want to see what the CLI can do? Copy the prompt below to your agent",
          "zh-CN": "想了解更多CLI 能力？把下面这段话复制给你的 Agent",
        })}</p><div class="tip-box"><code class="tip-text" title="${tipTitle(language)}" data-title-zh="${tipTitle(
          "zh-CN",
        )}" data-title-en="${tipTitle("en-US")}">${bilingual(TIP_PROMPT)}</code>` +
        `<button type="button" class="copy-btn" ${copyAttributes}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">` +
        `<rect x="3" y="8" width="13" height="13" rx="4"/><path d="M8 5V4a2 2 0 0 1 2-2h9a3 3 0 0 1 3 3v9a2 2 0 0 1-2 2h-1"/></svg>` +
        `<span class="copy-label">${bilingual(TIP_COPY)}</span></button></div></div>`
      : "") +
    (failed && request.detail ? `<p class="error">${escapeHtml(request.detail)}</p>` : "") +
    `</div><div class="cards">` +
    // The best-practice showcase is a China-site doc; international pages lead with the overview only.
    (docsSite === "international"
      ? ""
      : renderLinkCard(
          LOGIN_CASE_THUMBNAIL,
          "case",
          "CASE",
          { "en-US": "Use cases and best practices", "zh-CN": "场景案例与最佳实践" },
          [{ "en-US": "quick start", "zh-CN": "快速开始" }],
          bestPracticesHrefs,
          language,
        )) +
    renderLinkCard(
      LOGIN_DOC_THUMBNAIL,
      "doc",
      "DOC",
      { "en-US": "Model Studio CLI overview", "zh-CN": "百炼 CLI 概览" },
      [
        { "en-US": "install", "zh-CN": "安装" },
        { "en-US": "sign in", "zh-CN": "登录" },
        { "en-US": "commands", "zh-CN": "命令参考" },
      ],
      overviewHrefs,
      language,
    ) +
    `</div></section></main>` +
    (includeScript ? `<script nonce="${scriptNonce}">${INTERACTION_SCRIPT}</script>` : "") +
    `</div></body></html>`;

  return {
    statusCode: processing ? 202 : failed ? 500 : 200,
    headers: pageHeaders(scriptNonce),
    body,
  };
}

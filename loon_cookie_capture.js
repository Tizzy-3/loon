/*
 * Loon & Surge request/response script for capturing sign-in credentials.
 *
 * In Loon, toggle the plugin's native "获取 Cookie/Token" switch ([Argument] enable={capture_enable}).
 * In Surge, enable QX_SIGNIN_CAPTURE_ENABLED in BoxJS.
 * Stores cookies/tokens in $persistentStore with QX_SIGNIN_ keys for loon_signin.js / BoxJS.
 */

const PREFIX = "QX_SIGNIN_";
const NOTIFY_COOLDOWN_MS = 10 * 60 * 1000;

capture();

function capture() {
  try {
    // In Loon, the plugin's [Argument] switch (enable={capture_enable}) natively gates execution.
    // In Surge, keep checking the BoxJS QX_SIGNIN_CAPTURE_ENABLED switch.
    const isLoon = typeof $loon !== "undefined";
    if (!isLoon && !/^(true|1)$/i.test(String(pref(`${PREFIX}CAPTURE_ENABLED`) || "").trim())) {
      return finish();
    }
    const req = typeof $request !== "undefined" ? $request : null;
    if (!req || !req.url) {
      return finish("No request object");
    }

    const res = typeof $response !== "undefined" ? $response : null;
    const url = parseUrl(req.url);
    const host = (url.hostname || "").toLowerCase();
    const reqHeaders = normalizeHeaders(req.headers || {});
    const resHeaders = normalizeHeaders((res && res.headers) || {});
    const requestCookie = reqHeaders.cookie || "";
    const responseSetCookie = resHeaders["set-cookie"] || "";
    const mergedCookie = mergeCookies(requestCookie, responseSetCookie);
    const authorization = reqHeaders.authorization || reqHeaders.token || reqHeaders["x-token"] || reqHeaders["x-access-token"] || "";

    const saved = [];
    // Only save the session from the sign-in page, never from login or its redirect.
    if (/^https:\/\/www\.xiaohaios\.com\/aspx3\/mobile\/qiandao\.aspx(?:\?|$)/i.test(req.url) &&
        res && /^(?:HTTP\/[\d.]+\s+)?200(?:\s|$)/i.test(String(res.statusCode || res.status)) && mergedCookie) {
      const key = "HASHIQI_XIAOHAIOS_COOKIE";
      save(key, mergedCookie, saved);
      notifyIfSaved(saved, "哈士奇", "已获取签到页 Cookie，请关闭获取开关", key);
    }

    if (/(^|\.)(daka\.today|imyaigc\.com)$/i.test(host)) {
      const jwt = extractJwt(authorization, mergedCookie, res && res.body);
      if (jwt) {
        const prev = normalizeStoredValue("IMYAI_JWT", pref(`${PREFIX}IMYAI_JWT`));
        save("IMYAI_JWT", jwt, saved);
        const status = saved.includes("IMYAI_JWT") ? "saved" : (prev === jwt ? "unchanged" : "write_failed");
        captureLog(isLoon, `IMYAI ${res ? "res" : "req"} ${host}: jwt=found(${jwt.length}), status=${status}`);
        notifyIfSaved(saved, "IMYAI", "获取token成功", "IMYAI_JWT");
      } else {
        captureLog(isLoon, `IMYAI ${res ? "res" : "req"} ${host}: jwt=none, auth=${authorization ? "yes" : "no"}, cookie=${mergedCookie ? "yes" : "no"}, body=${res && res.body ? "yes" : "no"}`);
      }
    }

    if (host === "vip.kingdee.com" && mergedCookie) {
      save("KINGDEE_COOKIE", mergedCookie, saved);
      const csrf = reqHeaders["x-csrf-token"] ||
        reqHeaders["v-csrf-token"] ||
        resHeaders["x-csrf-token"] ||
        resHeaders["v-csrf-token"] ||
        extractCookieValue(mergedCookie, "V-CSRF-TOKEN");
      if (csrf) {
        save("KINGDEE_CSRF_TOKEN", csrf, saved);
      }
      const productLineId = reqHeaders.currentproductlineid || extractCookieValue(mergedCookie, "vip-club-product-line-id");
      if (productLineId) {
        save("KINGDEE_PRODUCT_LINE_ID", productLineId, saved);
      }
      notifyIfSaved(saved, "金蝶云社区", "获取cookies成功", "KINGDEE_COOKIE");
    }

    finish();
  } catch (error) {
    notify("签到凭证捕获失败", "", error.message || String(error));
    finish();
  }
}

function save(key, value, saved) {
  const prefKey = `${PREFIX}${key}`;
  const oldValue = normalizeStoredValue(key, pref(prefKey));
  const newValue = normalizeStoredValue(key, value);
  if (newValue && newValue !== oldValue && setPref(prefKey, newValue)) {
    saved.push(key);
  }
}

function notifyIfSaved(saved, title, subtitle, primaryKey) {
  if (saved.includes(primaryKey) && shouldNotify(primaryKey)) {
    notify(title, subtitle, "");
  }
}

function shouldNotify(key) {
  const now = Date.now();
  const notifyKey = `${PREFIX}${key}_LAST_NOTIFY_AT`;
  const last = Number(pref(notifyKey) || 0);
  if (last && now - last < NOTIFY_COOLDOWN_MS) {
    return false;
  }
  setPref(notifyKey, String(now));
  return true;
}

function normalizeStoredValue(key, value) {
  if (!value) {
    return "";
  }
  if (key.includes("COOKIE")) {
    return stableCookieString(value);
  }
  return String(value);
}

function stableCookieString(cookie) {
  const jar = {};
  parseCookieHeader(cookie).forEach(([key, value]) => {
    if (!volatileCookieName(key)) {
      jar[key] = value;
    }
  });
  return Object.keys(jar).sort().map((key) => `${key}=${jar[key]}`).join("; ");
}

function volatileCookieName(name) {
  return /^(_ga|_gid|_gat|Hm_|HMACCOUNT|sensors|acw_tc|aliyungf_tc|SERVERID|route|SESSION_REFRESH|csrf_refresh)/i.test(name);
}

function extractJwt(authorization, cookie, responseBody) {
  const bearer = /^Bearer\s+(.+)$/i.exec(String(authorization || "").trim());
  if (bearer && bearer[1]) {
    return bearer[1].trim();
  }
  const authJwt = matchJwt(authorization);
  if (authJwt) {
    return authJwt;
  }
  const fromCookie = safeDecodeURIComponent(
    extractCookieValue(cookie, "CROSS_DOMAIN_JWT") ||
    extractCookieValue(cookie, "jwt") ||
    extractCookieValue(cookie, "token")
  );
  if (fromCookie) {
    return fromCookie;
  }
  const rawJwt = matchJwt(responseBody);
  if (rawJwt) {
    return rawJwt;
  }
  try {
    const body = JSON.parse(responseBody || "{}");
    return findTokenValue(body) || "";
  } catch (error) {
    return "";
  }
}

function safeDecodeURIComponent(value) {
  const text = String(value || "").trim();
  if (!text) {
    return "";
  }
  try {
    return decodeURIComponent(text);
  } catch (error) {
    return text;
  }
}

function findTokenValue(value) {
  if (!value || typeof value !== "object") {
    return "";
  }
  const tokenKeys = /^(token|jwt|access[_-]?token|auth[_-]?token|cross_domain_jwt)$/i;
  for (const key of Object.keys(value)) {
    const item = value[key];
    if (tokenKeys.test(key) && typeof item === "string" && looksLikeToken(item)) {
      return item;
    }
  }
  for (const key of Object.keys(value)) {
    const item = value[key];
    if (item && typeof item === "object") {
      const found = findTokenValue(item);
      if (found) {
        return found;
      }
    }
  }
  return "";
}

function looksLikeToken(value) {
  const text = String(value || "").trim();
  return /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(text) || text.length > 80;
}

function matchJwt(text) {
  const found = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/.exec(String(text || ""));
  return found ? found[0] : "";
}

function extractCookieValue(cookie, name) {
  const parts = String(cookie || "").split(";");
  for (const part of parts) {
    const index = part.indexOf("=");
    if (index <= 0) {
      continue;
    }
    const key = part.slice(0, index).trim();
    if (key === name) {
      return part.slice(index + 1).trim();
    }
  }
  return "";
}

function normalizeHeaders(headers) {
  const output = {};
  Object.keys(headers || {}).forEach((key) => {
    output[key.toLowerCase()] = headers[key];
  });
  return output;
}

function mergeCookies(requestCookie, responseSetCookie) {
  const jar = {};
  parseCookieHeader(requestCookie).forEach(([key, value]) => {
    jar[key] = value;
  });
  parseSetCookieHeader(responseSetCookie).forEach(([key, value]) => {
    jar[key] = value;
  });
  return Object.keys(jar).map((key) => `${key}=${jar[key]}`).join("; ");
}

function parseCookieHeader(cookie) {
  return String(cookie || "")
    .split(";")
    .map((part) => cookiePair(part))
    .filter(Boolean);
}

function parseSetCookieHeader(setCookie) {
  const raw = Array.isArray(setCookie) ? setCookie : splitSetCookie(String(setCookie || ""));
  return raw
    .map((entry) => cookiePair(String(entry).split(";")[0]))
    .filter(Boolean);
}

function splitSetCookie(value) {
  if (!value) {
    return [];
  }
  return value.split(/,(?=\s*[^;,=\s]+=[^;,]+)/g).map((item) => item.trim()).filter(Boolean);
}

function cookiePair(part) {
  const index = String(part || "").indexOf("=");
  if (index <= 0) {
    return null;
  }
  const key = part.slice(0, index).trim();
  const value = part.slice(index + 1).trim();
  return key ? [key, value] : null;
}

function parseUrl(url) {
  const matched = /^https?:\/\/([^\/?#]+)([\/?#]|$)/i.exec(String(url || ""));
  return { hostname: matched ? matched[1].replace(/:\d+$/, "") : "" };
}

function pref(key) {
  try {
    if (typeof $persistentStore !== "undefined" && $persistentStore.read) {
      return $persistentStore.read(key) || "";
    }
  } catch (error) {
    return "";
  }
  return "";
}

function setPref(key, value) {
  try {
    if (typeof $persistentStore !== "undefined" && $persistentStore.write) {
      return $persistentStore.write(String(value), key);
    }
  } catch (error) {
    return false;
  }
  return false;
}

function notify(title, subtitle, body) {
  if (typeof $notification !== "undefined" && $notification.post) {
    $notification.post(title, subtitle || "", body || "");
  }
}

function captureLog(isLoon, message) {
  if ((isLoon || /^(1|true|yes|on)$/i.test(String(pref(`${PREFIX}DEBUG`) || ""))) && typeof console !== "undefined" && console.log) {
    const tag = isLoon ? "LOON_SIGNIN_CAPTURE" : "SURGE_SIGNIN_CAPTURE";
    console.log(`[${tag}] ${message}`);
  }
}

function debugLog(message) {
  captureLog(false, message);
}

function finish(message) {
  if (message) {
    console.log(message);
  }
  if (typeof $done !== "undefined") {
    // Capture only: preserve the original headers and body, even in header-only mode.
    $done({});
  }
}

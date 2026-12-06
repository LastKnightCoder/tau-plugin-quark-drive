export const QUARK_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/2.5.20 Chrome/100.0.4896.160 Electron/18.3.5.4-b478491100 Safari/537.36 Channel/pckk_other_ch";

export const QUARK_REFERER = "https://pan.quark.cn/";
export const QUARK_ORIGIN = "https://pan.quark.cn";

const COOKIE_ATTR_NAMES = new Set([
  "path",
  "domain",
  "expires",
  "max-age",
  "samesite",
  "secure",
  "httponly",
  "priority",
  "partitioned",
]);

/** 解析用户粘贴的 Cookie 文本或已有 Cookie 串，去掉首尾空白与 "Cookie:" 前缀。 */
export function parseCookieString(raw: string): Record<string, string> {
  const cleaned = raw.trim().replace(/^cookie\s*:\s*/i, "");
  const jar: Record<string, string> = {};
  for (const part of cleaned.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const name = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (!name || COOKIE_ATTR_NAMES.has(name.toLowerCase())) continue;
    jar[name] = value;
  }
  return jar;
}

export function serializeCookies(jar: Record<string, string>): string {
  return Object.entries(jar)
    .filter(([k, v]) => k && v !== undefined)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

export function normalizeCookieInput(raw: string): string {
  return serializeCookies(parseCookieString(raw));
}

/** 从响应头读取 Set-Cookie 列表（兼容 Node/Electron getSetCookie 与单头回退）。 */
export function readSetCookieHeaders(headers: Headers): string[] {
  const withHelper = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof withHelper.getSetCookie === "function") {
    return withHelper.getSetCookie();
  }
  const single = headers.get("set-cookie");
  return single ? [single] : [];
}

/** 将响应中的 Set-Cookie 合并进现有 Cookie 串，返回是否有实际变更（如 __puus 续期）。 */
export function mergeSetCookies(
  existingCookie: string,
  setCookieHeaders: readonly string[],
  requestCookie?: string
): { cookie: string; changed: boolean } {
  if (!setCookieHeaders.length) return { cookie: existingCookie, changed: false };
  const jar = parseCookieString(existingCookie);
  const baseline = requestCookie === undefined ? undefined : parseCookieString(requestCookie);
  let changed = false;
  for (const header of setCookieHeaders) {
    const [pair] = header.split(";");
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (!name || COOKIE_ATTR_NAMES.has(name.toLowerCase())) continue;
    if (baseline && jar[name] !== baseline[name]) continue;
    if (jar[name] !== value) {
      jar[name] = value;
      changed = true;
    }
  }
  return { cookie: serializeCookies(jar), changed };
}

export function createApiHeaders(cookie: string, json = false): Record<string, string> {
  const headers: Record<string, string> = {
    "User-Agent": QUARK_USER_AGENT,
    Referer: QUARK_REFERER,
    Origin: QUARK_ORIGIN,
    Accept: "application/json, text/plain, */*",
  };
  if (cookie) headers.Cookie = cookie;
  if (json) headers["Content-Type"] = "application/json;charset=UTF-8";
  return headers;
}

export function createStreamHeaders(cookie: string): Record<string, string> {
  return {
    "User-Agent": QUARK_USER_AGENT,
    Referer: QUARK_REFERER,
    ...(cookie ? { Cookie: cookie } : {}),
  };
}

const DEFAULT_EXPIRY_MS = 15 * 60 * 1000;

/** 从签名直链的 Expires / exp 参数提取到期时间戳（毫秒），提前 60 秒视为过期以便静默刷新。 */
export function extractUrlExpiresAt(url: string, now = Date.now()): number {
  try {
    const parsed = new URL(url);
    const raw =
      parsed.searchParams.get("Expires") ??
      parsed.searchParams.get("expires") ??
      parsed.searchParams.get("exp");
    if (raw && /^(?:\d{10}|\d{13})$/.test(raw)) {
      const num = Number(raw);
      const ms = raw.length === 10 ? num * 1000 : num;
      return ms - 60_000;
    }
  } catch {
    // 忽略非标准地址，回退默认续期窗口
  }
  return now + DEFAULT_EXPIRY_MS;
}

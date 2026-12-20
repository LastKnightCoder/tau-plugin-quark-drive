import {
  createApiHeaders,
  createStreamHeaders,
  extractUrlExpiresAt,
  mergeSetCookies,
  readSetCookieHeaders,
} from "./cookie";
import {
  QuarkApiError,
  type Fetch,
  type QuarkAccountProfile,
  type QuarkFileItem,
  type QuarkListResult,
  type QuarkMediaKind,
  type QuarkQuality,
  type QuarkSortBy,
} from "./types";

export const DRIVE_API = "https://drive-pc.quark.cn/1/clouddrive";
export const PAN_API = "https://pan.quark.cn";
const UOP_API = "https://uop.quark.cn/cas/ajax";
const CLIENT_ID = "532";

const VIDEO_EXTS = new Set([
  "mp4",
  "mkv",
  "mov",
  "webm",
  "m4v",
  "avi",
  "flv",
  "ts",
  "wmv",
  "mpg",
  "mpeg",
  "rmvb",
]);

const AUDIO_EXTS = new Set([
  "mp3",
  "m4a",
  "wav",
  "flac",
  "ogg",
  "opus",
  "aac",
  "wma",
  "ape",
  "alac",
  "aiff",
]);

const MIME_BY_EXT: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
  flac: "audio/flac",
  ogg: "audio/ogg",
  opus: "audio/opus",
};

const AUTH_ERROR_CODES = new Set([401, 31001, 31002, 31003, 41001]);
const RATE_LIMIT_CODES = new Set([429, 31019, 31020]);

export type CookieUpdateHandler = (nextCookie: string) => void;

export interface RequestOptions {
  method?: "GET" | "POST";
  body?: unknown;
  cookie?: string;
  signal?: AbortSignal;
  onCookieUpdate?: CookieUpdateHandler;
}

export function extOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function inferMimeType(name: string, formatType?: string): string | undefined {
  if (formatType && formatType.includes("/")) return formatType;
  return MIME_BY_EXT[extOf(name)];
}

export function detectMediaKind(
  name: string,
  category?: number,
  formatType?: string
): QuarkMediaKind | null {
  const fmt = (formatType ?? "").toLowerCase();
  const ext = extOf(name);
  if (fmt.startsWith("video/") || VIDEO_EXTS.has(ext) || category === 1) return "video";
  if (fmt.startsWith("audio/") || AUDIO_EXTS.has(ext) || category === 2) return "audio";
  return null;
}

export function normalizeFileItem(raw: Record<string, unknown>, pathHint?: string): QuarkFileItem {
  const name = typeof raw.file_name === "string" ? raw.file_name : String(raw.name ?? "");
  const isDir = Boolean(raw.dir) || (raw.file === false && raw.dir !== false);
  const category = typeof raw.category === "number" ? raw.category : undefined;
  const formatType = typeof raw.format_type === "string" ? raw.format_type : undefined;
  const riskType = typeof raw.risk_type === "number" ? raw.risk_type : 0;
  const status = typeof raw.status === "number" ? raw.status : 1;
  const banned = !isDir && (Boolean(raw.ban) || riskType === 3 || status === 0);
  const durationRaw =
    typeof raw.video_duration === "number"
      ? raw.video_duration
      : typeof raw.duration === "number"
        ? raw.duration
        : undefined;
  const durationSec =
    durationRaw && durationRaw > 0
      ? durationRaw > 86_400
        ? Math.round(durationRaw / 1000)
        : Math.round(durationRaw)
      : undefined;
  const thumb =
    typeof raw.preview_url === "string" && raw.preview_url
      ? raw.preview_url
      : typeof raw.big_thumbnail === "string" && raw.big_thumbnail
        ? raw.big_thumbnail
        : undefined;
  const updatedRaw =
    typeof raw.l_updated_at === "number"
      ? raw.l_updated_at
      : typeof raw.updated_at === "number"
        ? raw.updated_at
        : 0;
  return {
    fid: String(raw.fid ?? ""),
    pdirFid: String(raw.pdir_fid ?? "0"),
    name,
    isDir,
    mediaKind: isDir ? null : detectMediaKind(name, category, formatType),
    size: typeof raw.size === "number" ? raw.size : 0,
    updatedAt: updatedRaw,
    ...(durationSec ? { durationSec } : {}),
    ...(thumb ? { thumbnail: thumb } : {}),
    banned,
    ...(banned ? { bannedReason: "文件暂不可用（夸克侧限制播放）" } : {}),
    ...(typeof raw.share_fid_token === "string" && raw.share_fid_token
      ? { shareFidToken: raw.share_fid_token }
      : {}),
    ...(pathHint ? { pathHint } : {}),
  };
}

export async function quarkRequest<T>(
  fetcher: Fetch,
  url: string,
  options: RequestOptions = {}
): Promise<{ data: T; metadata?: Record<string, unknown>; cookie: string }> {
  const cookie = options.cookie ?? "";
  let response: Response;
  try {
    response = await fetcher(url, {
      method: options.method ?? "GET",
      headers: createApiHeaders(cookie, options.body !== undefined),
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal?.aborted || (error instanceof Error && error.name === "AbortError"))
      throw error;
    throw new QuarkApiError("连接夸克网盘失败，请检查网络连接后重试", "network");
  }

  const merged = mergeSetCookies(cookie, readSetCookieHeaders(response.headers));
  if (merged.changed && merged.cookie) {
    options.onCookieUpdate?.(merged.cookie);
  }

  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel();
    throw new QuarkApiError("夸克网盘登录已过期，请重新登录", "auth", {
      status: response.status,
    });
  }
  if (response.status === 429) {
    await response.body?.cancel();
    throw new QuarkApiError("请求过于频繁，请稍后再试", "rate_limit", { status: 429 });
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new QuarkApiError(`夸克网盘请求失败（HTTP ${response.status}）`, "api", {
      status: response.status,
    });
  }

  const payload = (await response.json()) as {
    status?: number;
    code?: number;
    message?: string;
    data?: T;
    metadata?: Record<string, unknown>;
  };

  const code = typeof payload.code === "number" ? payload.code : 0;
  const status = typeof payload.status === "number" ? payload.status : 200;
  const message = typeof payload.message === "string" ? payload.message : "";

  if (status === 401 || AUTH_ERROR_CODES.has(code)) {
    throw new QuarkApiError("夸克网盘登录已过期，请重新登录", "auth", { code, status });
  }
  if (status === 429 || RATE_LIMIT_CODES.has(code) || /频繁|限流/.test(message)) {
    throw new QuarkApiError("请求过于频繁，请稍后再试", "rate_limit", { code, status });
  }
  if (code !== 0 && status !== 200) {
    throw new QuarkApiError(message || `夸克网盘接口异常（${code}）`, "api", { code, status });
  }
  if (code !== 0) {
    throw new QuarkApiError(message || `夸克网盘接口异常（${code}）`, "api", { code, status });
  }

  return { data: payload.data as T, metadata: payload.metadata, cookie: merged.cookie };
}

/* ==================== 扫码登录 ==================== */

export interface QrLoginSession {
  token: string;
  requestId: string;
  qrUrl: string;
}

export type QrPollResult =
  | { state: "waiting" }
  | { state: "expired" }
  | { state: "confirmed"; serviceTicket: string };

function createRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export async function createQrLogin(fetcher: Fetch, signal?: AbortSignal): Promise<QrLoginSession> {
  const requestId = createRequestId();
  const url = `${UOP_API}/getTokenForQrcodeLogin?client_id=${CLIENT_ID}&v=1.2&request_id=${encodeURIComponent(requestId)}`;
  let response: Response;
  try {
    response = await fetcher(url, { headers: createApiHeaders(""), signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new QuarkApiError("获取登录二维码失败，请检查网络后重试", "network");
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new QuarkApiError(`获取登录二维码失败（HTTP ${response.status}）`, "api");
  }
  const body = (await response.json()) as {
    status?: number;
    message?: string;
    data?: { members?: { token?: string } };
  };
  const token = body.data?.members?.token;
  if (body.status !== 2000000 || !token) {
    throw new QuarkApiError(body.message || "未能获取登录二维码，请稍后重试", "api");
  }
  const qrUrl =
    `https://su.quark.cn/4_eMHBJ?token=${encodeURIComponent(token)}` +
    `&client_id=${CLIENT_ID}&ssb=weblogin&uc_param_str=` +
    `&uc_biz_str=S%3Acustom%7COPT%3ASAREA%400%7COPT%3AIMMERSIVE%401%7COPT%3ABACK_BTN_STYLE%400`;
  return { token, requestId, qrUrl };
}

export async function pollQrLogin(
  fetcher: Fetch,
  session: Pick<QrLoginSession, "token" | "requestId">,
  signal?: AbortSignal
): Promise<QrPollResult> {
  const url =
    `${UOP_API}/getServiceTicketByQrcodeToken?client_id=${CLIENT_ID}&v=1.2` +
    `&token=${encodeURIComponent(session.token)}&request_id=${encodeURIComponent(session.requestId)}`;
  const response = await fetcher(url, { headers: createApiHeaders(""), signal });
  if (!response.ok) {
    await response.body?.cancel();
    throw new QuarkApiError(`扫码状态查询失败（HTTP ${response.status}）`, "api");
  }
  const body = (await response.json()) as {
    status?: number;
    message?: string;
    data?: { members?: { service_ticket?: string } };
  };
  const ticket = body.data?.members?.service_ticket;
  if (body.status === 2000000 && ticket) {
    return { state: "confirmed", serviceTicket: ticket };
  }
  if (body.status === 50004002) return { state: "expired" };
  if (body.status === 50004001) return { state: "waiting" };
  throw new QuarkApiError("扫码登录未完成，请刷新二维码后重试", "api", { code: body.status });
}

/** 用扫码换得的 service_ticket 获取 pan.quark.cn 与 drive-pc.quark.cn 会话 Cookie。 */
export async function exchangeServiceTicket(
  fetcher: Fetch,
  serviceTicket: string,
  signal?: AbortSignal
): Promise<string> {
  const infoUrl = `${PAN_API}/account/info?st=${encodeURIComponent(serviceTicket)}&lw=scan`;
  const first = await fetcher(infoUrl, { headers: createApiHeaders(""), signal });
  const firstMerged = mergeSetCookies("", readSetCookieHeaders(first.headers));
  await first.body?.cancel();
  if (!firstMerged.cookie) {
    throw new QuarkApiError("未能获取登录凭证，请重新扫码", "auth");
  }
  // 访问 drive-pc 配置接口以换取网盘域名的 __puus Cookie
  const configUrl = `${DRIVE_API}/config?pr=ucpro&fr=pc&uc_param_str=`;
  const second = await fetcher(configUrl, {
    headers: createApiHeaders(firstMerged.cookie),
    signal,
  });
  const finalMerged = mergeSetCookies(firstMerged.cookie, readSetCookieHeaders(second.headers));
  await second.body?.cancel();
  return finalMerged.cookie;
}

/* ==================== 账号与容量 ==================== */

export async function fetchAccountProfile(
  fetcher: Fetch,
  cookie: string,
  signal?: AbortSignal,
  onCookieUpdate?: CookieUpdateHandler
): Promise<QuarkAccountProfile> {
  if (!cookie.trim()) {
    throw new QuarkApiError("请先登录夸克网盘账号", "auth");
  }
  const infoResp = await fetcher(`${PAN_API}/account/info?fr=pc&platform=pc`, {
    headers: createApiHeaders(cookie),
    signal,
  });
  let currentCookie = cookie;
  const infoMerged = mergeSetCookies(currentCookie, readSetCookieHeaders(infoResp.headers));
  if (infoMerged.changed) {
    currentCookie = infoMerged.cookie;
    onCookieUpdate?.(currentCookie);
  }
  if (infoResp.status === 401 || infoResp.status === 403) {
    await infoResp.body?.cancel();
    throw new QuarkApiError("夸克网盘登录已过期，请重新登录", "auth");
  }
  const infoJson = (await infoResp.json()) as {
    success?: boolean;
    data?: { nickname?: string; avatarUri?: string };
  };
  if (!infoJson.success || !infoJson.data?.nickname) {
    throw new QuarkApiError("夸克网盘登录已失效，请重新登录", "auth");
  }

  let memberType = "NORMAL";
  let useCapacity = 0;
  let totalCapacity = 0;
  try {
    const memberRes = await quarkRequest<{
      member_type?: string;
      use_capacity?: number;
      total_capacity?: number;
    }>(fetcher, `${DRIVE_API}/member?pr=ucpro&fr=pc&uc_param_str=&fetch_subscribe=true&_ch=home`, {
      cookie: currentCookie,
      signal,
      onCookieUpdate,
    });
    memberType = memberRes.data?.member_type ?? memberType;
    useCapacity = Number(memberRes.data?.use_capacity ?? 0);
    totalCapacity = Number(memberRes.data?.total_capacity ?? 0);
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof QuarkApiError && error.kind === "auth") throw error;
    // 会员容量信息偶发超时不阻断账号连接确认
  }

  return {
    nickname: infoJson.data.nickname,
    ...(infoJson.data.avatarUri ? { avatarUri: infoJson.data.avatarUri } : {}),
    memberType,
    useCapacity,
    totalCapacity,
    verifiedAt: Date.now(),
  };
}

/* ==================== 目录浏览与搜索 ==================== */

function sortQueryParam(sortBy: QuarkSortBy): string {
  if (sortBy === "name") return "file_type:asc,file_name:asc";
  if (sortBy === "size") return "file_type:asc,size:desc";
  return "file_type:asc,updated_at:desc";
}

export async function listFolder(
  fetcher: Fetch,
  cookie: string,
  params: {
    pdirFid: string;
    page?: number;
    size?: number;
    sortBy?: QuarkSortBy;
    mediaType: QuarkMediaKind;
  },
  signal?: AbortSignal,
  onCookieUpdate?: CookieUpdateHandler
): Promise<QuarkListResult> {
  const page = params.page ?? 1;
  const size = params.size ?? 50;
  const sort = sortQueryParam(params.sortBy ?? "updated");
  const url =
    `${DRIVE_API}/file/sort?pr=ucpro&fr=pc&uc_param_str=` +
    `&pdir_fid=${encodeURIComponent(params.pdirFid)}` +
    `&_page=${page}&_size=${size}&_fetch_total=1&_fetch_sub_dirs=0&_sort=${encodeURIComponent(sort)}`;

  const res = await quarkRequest<{ list?: Record<string, unknown>[] }>(fetcher, url, {
    cookie,
    signal,
    onCookieUpdate,
  });
  const rawList = Array.isArray(res.data?.list) ? res.data.list : [];
  const total = Number(res.metadata?._total ?? rawList.length);
  const allItems = rawList.map(item => normalizeFileItem(item));
  const visible = allItems.filter(item => item.isDir || item.mediaKind === params.mediaType);
  const otherFileCount = allItems.filter(
    item => !item.isDir && item.mediaKind !== params.mediaType
  ).length;
  return {
    items: visible,
    total,
    page,
    hasMore: page * size < total,
    otherFileCount,
  };
}

export async function searchFiles(
  fetcher: Fetch,
  cookie: string,
  params: {
    query: string;
    page?: number;
    size?: number;
    sortBy?: QuarkSortBy;
    mediaType: QuarkMediaKind;
  },
  signal?: AbortSignal,
  onCookieUpdate?: CookieUpdateHandler
): Promise<QuarkListResult> {
  const page = params.page ?? 1;
  const size = params.size ?? 50;
  const sort = sortQueryParam(params.sortBy ?? "updated");
  const url =
    `${DRIVE_API}/file/search?pr=ucpro&fr=pc&uc_param_str=` +
    `&q=${encodeURIComponent(params.query)}` +
    `&_page=${page}&_size=${size}&_fetch_total=1&_sort=${encodeURIComponent(sort)}&_is_hl=0`;

  const res = await quarkRequest<{ list?: Record<string, unknown>[] }>(fetcher, url, {
    cookie,
    signal,
    onCookieUpdate,
  });
  const rawList = Array.isArray(res.data?.list) ? res.data.list : [];
  const total = Number(res.metadata?._total ?? rawList.length);
  const items = rawList
    .map(item => normalizeFileItem(item))
    .filter(item => !item.isDir && item.mediaKind === params.mediaType);
  return {
    items,
    total,
    page,
    hasMore: page * size < total,
    otherFileCount: 0,
  };
}

/* ==================== 播放地址解析 ==================== */

const QUALITY_PRIORITY: Record<QuarkQuality, readonly string[]> = {
  "1080p": ["super", "high", "low", "normal", "2k", "4k"],
  "720p": ["high", "low", "normal", "super", "2k", "4k"],
  "480p": ["low", "normal", "high", "super", "2k", "4k"],
  auto: ["4k", "2k", "super", "high", "low", "normal"],
};

interface PlayStreamCandidate {
  resolution?: string;
  video_info?: {
    url?: string;
    format?: string;
    duration?: number;
  };
}

export function pickTranscodeCandidate(
  list: readonly PlayStreamCandidate[],
  preferred: QuarkQuality
): PlayStreamCandidate | null {
  const playable = list.filter(
    item => typeof item.video_info?.url === "string" && item.video_info.url.length > 0
  );
  if (!playable.length) return null;
  const order = QUALITY_PRIORITY[preferred] ?? QUALITY_PRIORITY["1080p"];
  for (const res of order) {
    const matched = playable.find(item => (item.resolution ?? "").toLowerCase() === res);
    if (matched) return matched;
  }
  return playable[0];
}

export async function getVideoTranscodes(
  fetcher: Fetch,
  cookie: string,
  fid: string,
  signal?: AbortSignal,
  onCookieUpdate?: CookieUpdateHandler
) {
  const res = await quarkRequest<{ video_list?: PlayStreamCandidate[] }>(
    fetcher,
    `${DRIVE_API}/file/v2/play?pr=ucpro&fr=pc&uc_param_str=`,
    {
      method: "POST",
      body: {
        fid,
        resolutions: "normal,low,high,super,2k,4k",
        supports: "fmp4,m3u8",
      },
      cookie,
      signal,
      onCookieUpdate,
    }
  );
  return {
    cookie: res.cookie,
    list: (res.data?.video_list ?? []).filter(item =>
      /^https?:\/\//i.test(item.video_info?.url ?? "")
    ),
  };
}

export async function getVideoTranscodePlayback(
  fetcher: Fetch,
  cookie: string,
  fid: string,
  quality: QuarkQuality,
  signal?: AbortSignal,
  onCookieUpdate?: CookieUpdateHandler,
  resolution?: string
): Promise<{
  kind: "hls" | "stream";
  url: string;
  headers: Record<string, string>;
  mimeType?: string;
  expiresAt: number;
} | null> {
  const res = await getVideoTranscodes(fetcher, cookie, fid, signal, onCookieUpdate);
  const chosen = resolution
    ? res.list.find(item => item.resolution?.toLowerCase() === resolution)
    : pickTranscodeCandidate(res.list, quality);
  const url = chosen?.video_info?.url;
  if (!url) return null;
  const isHls =
    /\.m3u8(\?|$)/i.test(url) || (chosen?.video_info?.format ?? "").toLowerCase() === "hls";
  return {
    kind: isHls ? "hls" : "stream",
    url,
    headers: createStreamHeaders(res.cookie),
    ...(isHls ? {} : { mimeType: "video/mp4" }),
    expiresAt: extractUrlExpiresAt(url),
  };
}

export async function getDownloadPlayback(
  fetcher: Fetch,
  cookie: string,
  fid: string,
  fileName: string,
  signal?: AbortSignal,
  onCookieUpdate?: CookieUpdateHandler
): Promise<{
  url: string;
  headers: Record<string, string>;
  mimeType?: string;
  expiresAt: number;
}> {
  const res = await quarkRequest<
    Array<{ download_url?: string; format_type?: string; file_name?: string }>
  >(fetcher, `${DRIVE_API}/file/download?pr=ucpro&fr=pc&uc_param_str=`, {
    method: "POST",
    body: { fids: [fid] },
    cookie,
    signal,
    onCookieUpdate,
  });
  const first = Array.isArray(res.data) ? res.data[0] : undefined;
  const url = first?.download_url;
  if (!url) {
    throw new QuarkApiError("无法获取该文件的播放地址，请确认文件未被删除或限制", "api");
  }
  const mimeType = inferMimeType(first?.file_name || fileName, first?.format_type);
  return {
    url,
    headers: createStreamHeaders(res.cookie),
    ...(mimeType ? { mimeType } : {}),
    expiresAt: extractUrlExpiresAt(url),
  };
}

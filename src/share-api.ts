import { waitAbortable } from "./abort";
import { DRIVE_API, normalizeFileItem, quarkRequest, type CookieUpdateHandler } from "./api";
import {
  QuarkApiError,
  type Fetch,
  type QuarkFileItem,
  type QuarkListResult,
  type QuarkMediaKind,
  type QuarkShareInfo,
} from "./types";

export interface ParsedShareInput {
  pwdId: string;
  passcode: string;
}

const SHARE_URL_RE = /pan\.quark\.cn\/s\/([a-zA-Z0-9]+)/i;
const PASSCODE_PARAM_RE = /[?&]pwd=([a-zA-Z0-9]{4})/i;
const PASSCODE_TEXT_RE = /(?:提取码|密码|口令)\s*[：:\s]\s*([a-zA-Z0-9]{4})/i;

/** 从用户粘贴的链接或整段分享文本中提取分享 ID 与可选 4 位提取码。 */
export function parseShareInput(raw: string): ParsedShareInput | null {
  const text = raw.trim();
  if (!text) return null;
  const match = text.match(SHARE_URL_RE);
  if (!match) return null;
  const pwdId = match[1];
  const paramMatch = text.match(PASSCODE_PARAM_RE);
  const textMatch = text.match(PASSCODE_TEXT_RE);
  const passcode = (paramMatch?.[1] ?? textMatch?.[1] ?? "").trim();
  return { pwdId, passcode };
}

export async function resolveShareToken(
  fetcher: Fetch,
  cookie: string,
  pwdId: string,
  passcode: string,
  signal?: AbortSignal,
  onCookieUpdate?: CookieUpdateHandler
): Promise<QuarkShareInfo> {
  try {
    const res = await quarkRequest<{
      stoken?: string;
      title?: string;
      author?: { nick_name?: string };
      share_type?: number;
    }>(fetcher, `${DRIVE_API}/share/sharepage/token?pr=ucpro&fr=pc&uc_param_str=`, {
      method: "POST",
      body: { pwd_id: pwdId, passcode },
      cookie,
      signal,
      onCookieUpdate,
    });
    const stoken = res.data?.stoken;
    if (!stoken) {
      throw new QuarkApiError("未能解析该分享链接，可能已取消分享或过期", "share_invalid");
    }
    return {
      pwdId,
      stoken,
      title: res.data?.title || "夸克分享内容",
      ...(res.data?.author?.nick_name ? { author: res.data.author.nick_name } : {}),
      rootFid: "0",
    };
  } catch (error) {
    if (error instanceof QuarkApiError) {
      // 41008 / 41009 / 41010 等常见夸克提取码或链接失效业务码
      if (error.code === 41008 || /提取码|密码/.test(error.message)) {
        throw new QuarkApiError(
          passcode ? "提取码不正确，请核对后重试" : "该分享需要输入提取码",
          passcode ? "passcode_invalid" : "passcode_required",
          { code: error.code }
        );
      }
      if (error.code === 41004 || error.code === 41011 || /失效|取消|不存在/.test(error.message)) {
        throw new QuarkApiError("该分享链接已失效或已取消分享", "share_invalid", {
          code: error.code,
        });
      }
    }
    throw error;
  }
}

export async function listShareFiles(
  fetcher: Fetch,
  cookie: string,
  params: {
    pwdId: string;
    stoken: string;
    pdirFid?: string;
    page?: number;
    size?: number;
    mediaType: QuarkMediaKind;
  },
  signal?: AbortSignal,
  onCookieUpdate?: CookieUpdateHandler
): Promise<QuarkListResult> {
  const page = params.page ?? 1;
  const size = params.size ?? 50;
  const pdirFid = params.pdirFid ?? "0";
  const url =
    `${DRIVE_API}/share/sharepage/detail?pr=ucpro&fr=pc&uc_param_str=` +
    `&pwd_id=${encodeURIComponent(params.pwdId)}` +
    `&stoken=${encodeURIComponent(params.stoken)}` +
    `&pdir_fid=${encodeURIComponent(pdirFid)}` +
    `&force=0&_page=${page}&_size=${size}&_fetch_banner=0&_fetch_share=0&_fetch_total=1` +
    `&_sort=${encodeURIComponent("file_type:asc,file_name:asc")}`;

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

/** 按路径段（如 ["来自：分享"]）在用户网盘根目录下查找或创建目标转存目录。 */
export async function ensureSaveFolder(
  fetcher: Fetch,
  cookie: string,
  destLabel: string,
  signal?: AbortSignal,
  onCookieUpdate?: CookieUpdateHandler
): Promise<string> {
  const segments = destLabel
    .split("/")
    .map(part => part.trim())
    .filter(part => part && part !== "全部文件" && part !== "全部文件（根目录）");

  let parentFid = "0";
  for (const name of segments) {
    let existingFid: string | undefined;
    for (let page = 1; ; page += 1) {
      const listUrl =
        `${DRIVE_API}/file/sort?pr=ucpro&fr=pc&uc_param_str=` +
        `&pdir_fid=${encodeURIComponent(parentFid)}&_page=${page}&_size=100&_fetch_total=1&_sort=file_type:asc,file_name:asc`;
      const listRes = await quarkRequest<{
        list?: Array<{ fid?: string; file_name?: string; dir?: boolean }>;
      }>(fetcher, listUrl, { cookie, signal, onCookieUpdate });
      const list = listRes.data?.list ?? [];
      existingFid = list.find(item => item.dir && item.file_name === name)?.fid;
      const total = Number(listRes.metadata?._total);
      if (
        existingFid ||
        !list.length ||
        (Number.isFinite(total) ? page * 100 >= total : list.length < 100)
      )
        break;
    }
    if (existingFid) {
      parentFid = existingFid;
      continue;
    }
    const createRes = await quarkRequest<{ fid?: string }>(
      fetcher,
      `${DRIVE_API}/file?pr=ucpro&fr=pc&uc_param_str=`,
      {
        method: "POST",
        body: { pdir_fid: parentFid, file_name: name, dir_path: "", dir_init_lock: false },
        cookie,
        signal,
        onCookieUpdate,
      }
    );
    if (!createRes.data?.fid) {
      throw new QuarkApiError(`创建转存目录「${name}」失败`, "api");
    }
    parentFid = createRes.data.fid;
  }
  return parentFid;
}

export interface SavedShareFile {
  originalFid: string;
  savedFid: string;
  name: string;
  thumbnail?: string;
}

/** 将选中的分享文件转存到用户网盘并轮询异步任务直到拿到目标 fid。 */
export async function saveShareFilesToDrive(
  fetcher: Fetch,
  cookie: string,
  params: {
    pwdId: string;
    stoken: string;
    pdirFid: string;
    items: readonly QuarkFileItem[];
    toPdirFid: string;
    onProgress?: (text: string) => void;
  },
  signal?: AbortSignal,
  onCookieUpdate?: CookieUpdateHandler
): Promise<readonly SavedShareFile[]> {
  if (!params.items.length) return [];
  const fidList = params.items.map(item => item.fid);
  const fidTokenList = params.items.map(item => item.shareFidToken ?? "");

  params.onProgress?.(`正在提交转存任务（共 ${params.items.length} 项）…`);
  const saveRes = await quarkRequest<{
    task_id?: string;
    save_as?: { save_as_top_fids?: string[] };
  }>(fetcher, `${DRIVE_API}/share/sharepage/save?pr=ucpro&fr=pc&uc_param_str=`, {
    method: "POST",
    body: {
      fid_list: fidList,
      fid_token_list: fidTokenList,
      to_pdir_fid: params.toPdirFid,
      pwd_id: params.pwdId,
      stoken: params.stoken,
      pdir_fid: params.pdirFid,
      scene: "link",
    },
    cookie,
    signal,
    onCookieUpdate,
  });

  let savedFids = saveRes.data?.save_as?.save_as_top_fids ?? [];
  const taskId = saveRes.data?.task_id;
  if (!savedFids.length && taskId) {
    for (let retry = 0; retry < 30; retry += 1) {
      await waitAbortable(retry === 0 ? 500 : 800, signal);
      params.onProgress?.(`正在等待网盘完成转存（${params.items.length} 项）…`);
      const taskRes = await quarkRequest<{
        status?: number;
        message?: string;
        save_as?: { save_as_top_fids?: string[] };
      }>(
        fetcher,
        `${DRIVE_API}/task?pr=ucpro&fr=pc&uc_param_str=&task_id=${encodeURIComponent(taskId)}&retry_index=${retry}`,
        { cookie, signal, onCookieUpdate }
      );
      if (taskRes.data?.status === 2) {
        savedFids = taskRes.data.save_as?.save_as_top_fids ?? [];
        break;
      }
      if (taskRes.data?.status === 3) {
        throw new QuarkApiError(
          taskRes.data.message || "转存失败，请检查网盘剩余空间或文件状态",
          "api"
        );
      }
    }
  }

  if (savedFids.length !== params.items.length) {
    throw new QuarkApiError(
      "部分文件转存未完成，可能因网盘空间不足或文件受限，请调整勾选项后重试",
      "api"
    );
  }

  return params.items.map((item, idx) => ({
    originalFid: item.fid,
    savedFid: savedFids[idx],
    name: item.name,
    ...(item.thumbnail ? { thumbnail: item.thumbnail } : {}),
  }));
}

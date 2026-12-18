import { describe, expect, it, vi } from "vitest";
import type { PluginContext } from "@tau/plugins";
import {
  listFolder,
  normalizeFileItem,
  pickTranscodeCandidate,
  pollQrLogin,
  quarkRequest,
} from "../api";
import { extractUrlExpiresAt, mergeSetCookies, normalizeCookieInput } from "../cookie";
import { createQuarkAudioInstance, createQuarkVideoInstance } from "../provider";
import { ensureSaveFolder, parseShareInput, saveShareFilesToDrive } from "../share-api";
import { QuarkStore } from "../store";
import { QuarkApiError, type Fetch } from "../types";

function jsonResponse(body: unknown, init?: ResponseInit & { setCookies?: string[] }): Response {
  const headers = new Headers(init?.headers);
  headers.set("Content-Type", "application/json");
  if (init?.setCookies) {
    for (const cookie of init.setCookies) headers.append("Set-Cookie", cookie);
  }
  return new Response(JSON.stringify(body), { status: init?.status ?? 200, headers });
}

function createFakeContext(fetcher: Fetch, initialCookie = ""): PluginContext {
  const secrets = new Map<string, string>();
  if (initialCookie) secrets.set("quark.cookie", initialCookie);
  const storage = new Map<string, unknown>();
  const ac = new AbortController();
  return {
    pluginId: "quark-drive",
    signal: ac.signal,
    register: <T>(value: T) => value,
    fetch: fetcher,
    secrets: {
      get: async (key: string) => secrets.get(key),
      set: async (key: string, value: string) => void secrets.set(key, value),
      delete: async (key: string) => void secrets.delete(key),
    },
    storage: {
      get: async (key: string) => storage.get(key) as never,
      set: async (key: string, value: unknown) => void storage.set(key, value),
      delete: async (key: string) => void storage.delete(key),
    },
  } as unknown as PluginContext;
}

describe("cookie 解析与续期合并", () => {
  it("去除 Cookie: 前缀并过滤非凭据属性", () => {
    const normalized = normalizeCookieInput(
      "Cookie: b-user-id=u1; __pus=abc; Path=/; __puus=xyz; HttpOnly"
    );
    expect(normalized).toBe("b-user-id=u1; __pus=abc; __puus=xyz");
  });

  it("服务端下发新 __puus 时覆盖旧值并保留其他 Cookie", () => {
    const merged = mergeSetCookies("b-user-id=u1; __puus=old", [
      "__puus=fresh_token; Path=/; Domain=.quark.cn; HttpOnly",
    ]);
    expect(merged.changed).toBe(true);
    expect(merged.cookie).toBe("b-user-id=u1; __puus=fresh_token");
  });

  it("从签名直链提取到期时间并提前 60 秒续签", () => {
    const now = 1_700_000_000_000;
    const expiresSec = Math.floor((now + 600_000) / 1000);
    const ts = extractUrlExpiresAt(
      `https://cdn.quark.cn/video.mp4?Expires=${expiresSec}&Signature=abc`,
      now
    );
    expect(ts).toBe(expiresSec * 1000 - 60_000);
  });
});

describe("分享口令解析", () => {
  it("从整段分享口令自动提取链接 ID 与 4 位提取码", () => {
    expect(
      parseShareInput(
        "我用夸克网盘分享了「课程」链接：https://pan.quark.cn/s/8f3a92c1 提取码：q7k2"
      )
    ).toEqual({ pwdId: "8f3a92c1", passcode: "q7k2" });
  });

  it("支持 URL 查询参数 pwd 携带提取码以及无提取码公开链接", () => {
    expect(parseShareInput("https://pan.quark.cn/s/ab12cd34?pwd=m9n8")).toEqual({
      pwdId: "ab12cd34",
      passcode: "m9n8",
    });
    expect(parseShareInput("https://pan.quark.cn/s/4d1e70ab")).toEqual({
      pwdId: "4d1e70ab",
      passcode: "",
    });
    expect(parseShareInput("https://example.com/not-quark")).toBeNull();
  });
});

describe("文件分类、异常错误码与转码清晰度匹配", () => {
  it("准确区分目录、视频、音频、违规文件与无关文件计数", async () => {
    const fetcher: Fetch = async () =>
      jsonResponse({
        status: 200,
        code: 0,
        metadata: { _total: 5 },
        data: {
          list: [
            { fid: "d1", pdir_fid: "0", file_name: "课程", dir: true },
            { fid: "v1", pdir_fid: "0", file_name: "lec01.mp4", dir: false, size: 1024 },
            { fid: "v2", pdir_fid: "0", file_name: "blocked.mkv", dir: false, ban: true },
            { fid: "a1", pdir_fid: "0", file_name: "pod.m4a", dir: false, size: 512 },
            { fid: "doc1", pdir_fid: "0", file_name: "notes.pdf", dir: false, size: 256 },
          ],
        },
      });

    const videoList = await listFolder(fetcher, "k=v", { pdirFid: "0", mediaType: "video" });
    expect(videoList.items.map(i => i.fid)).toEqual(["d1", "v1", "v2"]);
    expect(videoList.items[2].banned).toBe(true);
    expect(videoList.otherFileCount).toBe(2);

    const audioList = await listFolder(fetcher, "k=v", { pdirFid: "0", mediaType: "audio" });
    expect(audioList.items.map(i => i.fid)).toEqual(["d1", "a1"]);
    expect(audioList.otherFileCount).toBe(3);
  });

  it("按用户偏好匹配转码清晰度并向下兼容", () => {
    const candidates = [
      { resolution: "low", video_info: { url: "https://cdn.example/480.m3u8" } },
      { resolution: "high", video_info: { url: "https://cdn.example/720.m3u8" } },
      { resolution: "super", video_info: { url: "https://cdn.example/1080.m3u8" } },
    ];
    expect(pickTranscodeCandidate(candidates, "1080p")?.resolution).toBe("super");
    expect(pickTranscodeCandidate(candidates, "720p")?.resolution).toBe("high");
    expect(pickTranscodeCandidate(candidates, "480p")?.resolution).toBe("low");
    expect(pickTranscodeCandidate(candidates, "auto")?.resolution).toBe("super");
  });

  it("401 与 429 分类为 auth / rate_limit 并在请求过程中捕获续期 Cookie", async () => {
    let rotated = "";
    const okFetcher: Fetch = async () =>
      jsonResponse(
        { code: 0, status: 200, data: { ok: true } },
        { setCookies: ["__puus=new1; Path=/"] }
      );
    await quarkRequest(okFetcher, "https://drive-pc.quark.cn/test", {
      cookie: "__puus=old",
      onCookieUpdate: next => {
        rotated = next;
      },
    });
    expect(rotated).toBe("__puus=new1");

    const authFetcher: Fetch = async () => jsonResponse({}, { status: 401 });
    await expect(quarkRequest(authFetcher, "https://drive-pc.quark.cn/test")).rejects.toMatchObject(
      {
        kind: "auth",
      } satisfies Partial<QuarkApiError>
    );

    const limitFetcher: Fetch = async () => jsonResponse({}, { status: 429 });
    await expect(
      quarkRequest(limitFetcher, "https://drive-pc.quark.cn/test")
    ).rejects.toMatchObject({
      kind: "rate_limit",
    } satisfies Partial<QuarkApiError>);
  });

  it("识别扫码状态码：等待、过期与确认成功", async () => {
    const mk =
      (body: unknown): Fetch =>
      async () =>
        jsonResponse(body);
    expect(await pollQrLogin(mk({ status: 50004001 }), { token: "t", requestId: "r" })).toEqual({
      state: "waiting",
    });
    expect(await pollQrLogin(mk({ status: 50004002 }), { token: "t", requestId: "r" })).toEqual({
      state: "expired",
    });
    expect(
      await pollQrLogin(mk({ status: 2000000, data: { members: { service_ticket: "st_ok" } } }), {
        token: "t",
        requestId: "r",
      })
    ).toEqual({ state: "confirmed", serviceTicket: "st_ok" });
  });
});

describe("转存任务轮询与视频/音频播放实例契约", () => {
  it("轮询分享转存异步任务并返回保存后的 fid 映射", async () => {
    vi.useFakeTimers();
    try {
      let pollCalls = 0;
      const fetcher: Fetch = async input => {
        const url = String(input);
        if (url.includes("/share/sharepage/save")) {
          return jsonResponse({ code: 0, status: 200, data: { task_id: "task-9" } });
        }
        pollCalls += 1;
        return jsonResponse({
          code: 0,
          status: 200,
          data:
            pollCalls === 1
              ? { status: 1 }
              : { status: 2, save_as: { save_as_top_fids: ["saved-fid-1"] } },
        });
      };

      const item = normalizeFileItem({
        fid: "orig-1",
        pdir_fid: "0",
        file_name: "demo.mp4",
        dir: false,
        share_fid_token: "tok-1",
      });
      const pending = saveShareFilesToDrive(fetcher, "__puus=ok", {
        pwdId: "8f3a92c1",
        stoken: "st",
        pdirFid: "0",
        items: [item],
        toPdirFid: "dest-1",
      });
      await vi.runAllTimersAsync();
      const saved = await pending;
      expect(saved).toEqual([{ originalFid: "orig-1", savedFid: "saved-fid-1", name: "demo.mp4" }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("视频转码为空时回退原画直链，音频返回带鉴权头的流播放源，401 自动标记登录失效", async () => {
    const fetcher: Fetch = async input => {
      const url = String(input);
      if (url.includes("/file/v2/play")) {
        return jsonResponse({ code: 0, status: 200, data: { video_list: [] } });
      }
      if (url.includes("/file/download")) {
        return jsonResponse({
          code: 0,
          status: 200,
          data: [
            { download_url: "https://dl.quark.cn/file.mp4?Expires=1893456000", file_name: "a.mp4" },
          ],
        });
      }
      return jsonResponse({}, { status: 404 });
    };

    const ctx = createFakeContext(fetcher, "__puus=valid_cookie");
    const store = new QuarkStore(ctx);
    const video = createQuarkVideoInstance(store, fetcher);
    const audio = createQuarkAudioInstance(store, fetcher);

    const videoPlay = await video.getPlayback(
      { fid: "f1", name: "a.mp4", playMode: "transcode", quality: "1080p" },
      ctx.signal
    );
    expect(videoPlay.kind).toBe("stream");
    if (videoPlay.kind === "stream") {
      expect(videoPlay.stream.headers?.Cookie).toBe("__puus=valid_cookie");
      expect(videoPlay.expiresAt).toBeGreaterThan(0);
    }

    const audioPlay = await audio.getPlayback({ fid: "f2", name: "pod.m4a" }, ctx.signal);
    expect(audioPlay.headers?.Cookie).toBe("__puus=valid_cookie");
    expect(audioPlay.expiresAt).toBeGreaterThan(0);

    // 401 时把共享 store 标记为 expired
    const expiredFetcher: Fetch = async () => jsonResponse({}, { status: 401 });
    const expiredAudio = createQuarkAudioInstance(store, expiredFetcher);
    await expect(
      expiredAudio.getPlayback({ fid: "f2", name: "pod.m4a" }, ctx.signal)
    ).rejects.toThrow(/登录已过期/);
    expect(store.getSnapshot().authStatus).toBe("expired");
  });
});

describe("协议解析边界回归", () => {
  it("低风险媒体保留可选，高风险和显式禁用仍不可选", () => {
    const base = { fid: "v", file_name: "v.mp4", dir: false };
    expect(normalizeFileItem({ ...base, risk_type: 1 }).banned).toBe(false);
    expect(normalizeFileItem({ ...base, risk_type: 3 }).banned).toBe(true);
    expect(normalizeFileItem({ ...base, ban: true }).banned).toBe(true);
    expect(normalizeFileItem({ ...base, status: 0 }).banned).toBe(true);
  });

  it.each([0, 15_000, -60_000])("已知过期或临期的签名不能被延长为默认有效期（%i）", offset => {
    const now = 1_700_000_000_000;
    const expiry = now + offset;
    expect(extractUrlExpiresAt(`https://cdn.example/a?Expires=${expiry}`, now)).toBe(
      expiry - 60_000
    );
    expect(extractUrlExpiresAt(`https://cdn.example/a?exp=${expiry / 1000}`, now)).toBe(
      expiry - 60_000
    );
  });

  it.each([50004003, 50004004, 50001, 2000000])(
    "无法确认正常等待或成功的扫码响应显式失败（%i）",
    async status => {
      await expect(
        pollQrLogin(async () => jsonResponse({ status }), { token: "t", requestId: "r" })
      ).rejects.toMatchObject({ kind: "api", code: status });
    }
  );

  it("转存目录存在于后续页时复用该目录，不创建同名项", async () => {
    const methods: string[] = [];
    const fid = await ensureSaveFolder(
      async (input, init) => {
        methods.push(init?.method ?? "GET");
        const page = new URL(String(input)).searchParams.get("_page");
        return jsonResponse({
          status: 200,
          code: 0,
          metadata: { _total: 101 },
          data: {
            list:
              page === "1"
                ? Array.from({ length: 100 }, (_, index) => ({
                    dir: true,
                    fid: String(index),
                    file_name: `folder-${index}`,
                  }))
                : [{ dir: true, fid: "existing", file_name: "destination" }],
          },
        });
      },
      "k=v",
      "全部文件 / destination"
    );
    expect(fid).toBe("existing");
    expect(methods).toEqual(["GET", "GET"]);
  });

  it("移动端禁用 HLS 时优先选择非 HLS 转码流，仅有 HLS 时自动回退原画直链", async () => {
    const mixed = [
      { resolution: "super", video_info: { url: "https://cdn.example/1080.m3u8", format: "hls" } },
      { resolution: "high", video_info: { url: "https://cdn.example/720.mp4", format: "mp4" } },
    ];
    expect(pickTranscodeCandidate(mixed, "1080p", { allowHls: false })?.resolution).toBe("high");
    expect(
      pickTranscodeCandidate([mixed[0]], "1080p", { allowHls: false })
    ).toBeNull();

    const supportsSeen: string[] = [];
    const fetcher: Fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("/file/v2/play")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { supports?: string };
        supportsSeen.push(body.supports ?? "");
        return jsonResponse({
          status: 200,
          code: 0,
          data: {
            video_list: [
              { resolution: "super", video_info: { url: "https://cdn.example/only.m3u8", format: "hls" } },
            ],
          },
        });
      }
      if (url.includes("/file/download")) {
        return jsonResponse({
          status: 200,
          code: 0,
          data: [{ download_url: "https://cdn.example/original.mp4", file_name: "demo.mp4" }],
        });
      }
      return jsonResponse({ status: 200, code: 0, data: {} });
    };
    const store = new QuarkStore(createFakeContext(fetcher, "__puus=valid"));
    const video = createQuarkVideoInstance(store, fetcher, { allowHls: false });
    const source = await video.getPlayback(
      { fid: "f1", name: "demo.mp4", playMode: "transcode" },
      new AbortController().signal
    );
    expect(supportsSeen).toEqual(["fmp4"]);
    expect(source.kind).toBe("stream");
    expect(source.kind === "stream" ? source.stream.url : "").toBe("https://cdn.example/original.mp4");
  });
});

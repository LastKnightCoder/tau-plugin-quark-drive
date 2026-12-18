import type {
  AudioInstance,
  AudioPlayback,
  AudioRef,
  VideoInstance,
  VideoPlaybackSource,
  VideoRef,
} from "@tau/plugins";
import { createStreamHeaders } from "./cookie";
import { getDownloadPlayback, getVideoTranscodePlayback } from "./api";
import type { QuarkStore } from "./store";
import { QuarkApiError, type Fetch, type QuarkPlayMode, type QuarkQuality } from "./types";

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

function readVideoRef(ref: VideoRef) {
  const fid = text(ref.fid);
  const name = text(ref.name);
  if (!fid) throw new Error("缺少夸克网盘文件标识，请重新添加视频");
  const playMode: QuarkPlayMode | undefined =
    ref.playMode === "original"
      ? "original"
      : ref.playMode === "transcode"
        ? "transcode"
        : undefined;
  const quality: QuarkQuality | undefined =
    ref.quality === "1080p" ||
    ref.quality === "720p" ||
    ref.quality === "480p" ||
    ref.quality === "auto"
      ? ref.quality
      : undefined;
  return { fid, name, playMode, quality };
}

function readAudioRef(ref: AudioRef) {
  const fid = text(ref.fid);
  const name = text(ref.name);
  if (!fid) throw new Error("缺少夸克网盘文件标识，请重新添加音频");
  return { fid, name };
}

export function createQuarkVideoInstance(
  store: QuarkStore,
  fetcher: Fetch,
  options?: { allowHls?: boolean }
): VideoInstance {
  const allowHls = options?.allowHls ?? true;
  return {
    cacheKey(ref) {
      const { fid, playMode, quality } = readVideoRef(ref);
      const snapshot = store.getSnapshot();
      const mode = playMode ?? snapshot.prefs.playMode;
      const q = mode === "original" ? "original" : (quality ?? snapshot.prefs.quality);
      return `quark-${fid}-${mode}-${q}`;
    },

    async getPlayback(ref, signal): Promise<VideoPlaybackSource> {
      const { fid, name, playMode, quality } = readVideoRef(ref);
      const snapshot = await store.ensureHydrated();
      if (!snapshot.cookie || snapshot.authStatus !== "signed-in") {
        throw new Error("请先在「设置 › 插件 › 夸克网盘」中登录夸克网盘账号");
      }
      const mode = playMode ?? snapshot.prefs.playMode;
      const targetQuality = quality ?? snapshot.prefs.quality;

      const session = store.createSession(signal, fetcher);
      try {
        if (mode === "transcode") {
          const transcoded = await getVideoTranscodePlayback(
            session.fetch,
            session.cookie,
            fid,
            targetQuality,
            session.signal,
            undefined,
            { allowHls }
          );
          session.assertActive();
          if (transcoded && (allowHls || transcoded.kind !== "hls")) {
            if (transcoded.kind === "hls") {
              return {
                kind: "hls",
                stream: { url: transcoded.url, headers: createStreamHeaders(session.cookie) },
                expiresAt: transcoded.expiresAt,
              };
            }
            return {
              kind: "stream",
              stream: { url: transcoded.url, headers: createStreamHeaders(session.cookie) },
              ...(transcoded.mimeType ? { mimeType: transcoded.mimeType } : {}),
              expiresAt: transcoded.expiresAt,
            };
          }
        }

        // 原画模式或刚上传尚无云端转码流时，自动回退到原画直链流式播放
        const direct = await getDownloadPlayback(
          session.fetch,
          session.cookie,
          fid,
          name,
          session.signal
        );
        session.assertActive();
        return {
          kind: "stream",
          stream: { url: direct.url, headers: createStreamHeaders(session.cookie) },
          ...(direct.mimeType ? { mimeType: direct.mimeType } : {}),
          expiresAt: direct.expiresAt,
        };
      } catch (error) {
        if (error instanceof QuarkApiError && error.kind === "auth") {
          await session.markExpired();
          throw new Error("夸克网盘登录已过期，请在「设置 › 插件 › 夸克网盘」重新登录后播放");
        }
        throw error;
      }
    },
  };
}

export function createQuarkAudioInstance(store: QuarkStore, fetcher: Fetch): AudioInstance {
  return {
    async getPlayback(ref, signal): Promise<AudioPlayback> {
      const { fid, name } = readAudioRef(ref);
      const snapshot = await store.ensureHydrated();
      if (!snapshot.cookie || snapshot.authStatus !== "signed-in") {
        throw new Error("请先在「设置 › 插件 › 夸克网盘」中登录夸克网盘账号");
      }
      const session = store.createSession(signal, fetcher);
      try {
        const direct = await getDownloadPlayback(
          session.fetch,
          session.cookie,
          fid,
          name,
          session.signal
        );
        session.assertActive();
        return {
          url: direct.url,
          headers: createStreamHeaders(session.cookie),
          ...(direct.mimeType ? { mimeType: direct.mimeType } : {}),
          expiresAt: direct.expiresAt,
        };
      } catch (error) {
        if (error instanceof QuarkApiError && error.kind === "auth") {
          await session.markExpired();
          throw new Error("夸克网盘登录已过期，请在「设置 › 插件 › 夸克网盘」重新登录后播放");
        }
        throw error;
      }
    },
  };
}

import type {
  AudioInstance,
  AudioPlayback,
  AudioRef,
  VideoInstance,
  VideoPlaybackSource,
  VideoQuality,
  VideoRef,
} from "@tau/plugins";
import { createStreamHeaders } from "./cookie";
import {
  getDownloadPlayback,
  getVideoTranscodes,
  pickTranscodeCandidate,
  getVideoTranscodePlayback,
} from "./api";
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
  return { fid, name, playMode, quality, resolution: text(ref.resolution) };
}

function readAudioRef(ref: AudioRef) {
  const fid = text(ref.fid);
  const name = text(ref.name);
  if (!fid) throw new Error("缺少夸克网盘文件标识，请重新添加音频");
  return { fid, name };
}

const labels: Record<string, string> = {
  "4k": "4K",
  "2k": "2K",
  super: "1080P",
  high: "720P",
  low: "480P",
  normal: "360P",
};

export function createQuarkVideoInstance(store: QuarkStore, fetcher: Fetch) {
  return {
    cacheKey(ref) {
      const { fid, playMode, quality, resolution } = readVideoRef(ref);
      const snapshot = store.getSnapshot();
      const mode = playMode ?? snapshot.prefs.playMode;
      const q = mode === "original" ? "original" : resolution || quality || snapshot.prefs.quality;
      return `quark-${snapshot.cacheScope ?? "signed-out"}-${fid}-${mode}-${q}`;
    },

    async getQualities(ref, signal) {
      const { fid, name, playMode, quality, resolution } = readVideoRef(ref);
      const snapshot = await store.ensureHydrated();
      if (snapshot.authStatus !== "signed-in") return [];
      const session = store.createSession(signal, fetcher);
      const { list } = await getVideoTranscodes(session.fetch, session.cookie, fid, session.signal);
      session.assertActive();
      const mode = playMode ?? snapshot.prefs.playMode;
      const selected =
        resolution ||
        pickTranscodeCandidate(list, quality ?? snapshot.prefs.quality)?.resolution?.toLowerCase();
      const options: VideoQuality[] = [];
      const original = mode === "original" || !list.length;
      if (
        original ||
        (await getDownloadPlayback(session.fetch, session.cookie, fid, name, session.signal).then(
          () => true,
          () => false
        ))
      ) {
        options.push({
          label: "原画",
          current: original,
          ref: { fid, name, playMode: "original" },
        });
      }
      session.assertActive();
      for (const [id, label] of Object.entries(labels)) {
        if (list.some(item => item.resolution?.toLowerCase() === id)) {
          options.push({
            label,
            current: !original && selected === id,
            ref: { fid, name, playMode: "transcode", resolution: id },
          });
        }
      }
      return options;
    },

    async getPlayback(ref, signal): Promise<VideoPlaybackSource> {
      const { fid, name, playMode, quality, resolution } = readVideoRef(ref);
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
            resolution
          );
          session.assertActive();
          if (!transcoded && resolution) throw new Error("所选画质暂不可用");
          if (transcoded) {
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
          canDownload: mode === "original",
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
  } satisfies VideoInstance;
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

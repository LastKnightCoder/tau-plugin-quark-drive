import { observePluginStorage } from "@tau/plugins/storage-observer";
import { useEffect, useSyncExternalStore } from "react";
import type { JsonValue, PluginContext } from "@tau/plugins";
import { fetchAccountProfile } from "./api";
import { mergeSetCookies, normalizeCookieInput, readSetCookieHeaders } from "./cookie";
import type { Fetch } from "./types";
import {
  DEFAULT_PREFERENCES,
  QuarkApiError,
  type QuarkAccountProfile,
  type QuarkPlayMode,
  type QuarkPreferences,
  type QuarkQuality,
} from "./types";

const SECRET_COOKIE_KEY = "quark.cookie";
const SECRET_SESSION_KEY = "quark.session";
const STORAGE_STATE_KEY = "quark.state";

export type QuarkAuthStatus = "signed-out" | "signed-in" | "expired";

export interface QuarkStoreSnapshot {
  hydrated: boolean;
  sessionVersion: number;
  cacheScope?: string;
  authStatus: QuarkAuthStatus;
  cookie: string;
  profile: QuarkAccountProfile | null;
  prefs: QuarkPreferences;
}

interface PersistedState {
  profile: QuarkAccountProfile | null;
  prefs: QuarkPreferences;
  expired?: boolean;
}

function readPlayMode(value: unknown): QuarkPlayMode {
  return value === "original" ? "original" : "transcode";
}

function readQuality(value: unknown): QuarkQuality {
  if (value === "720p" || value === "480p" || value === "auto") return value;
  return "1080p";
}

function readFolderPath(value: unknown): readonly { fid: string; name: string }[] {
  if (!Array.isArray(value) || !value.length) return DEFAULT_PREFERENCES.lastFolderPath;
  const parsed = value.flatMap(entry => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const rec = entry as Record<string, unknown>;
    if (typeof rec.fid === "string" && typeof rec.name === "string" && rec.fid && rec.name) {
      return [{ fid: rec.fid, name: rec.name }];
    }
    return [];
  });
  return parsed.length ? parsed : DEFAULT_PREFERENCES.lastFolderPath;
}

function parsePersistedState(raw: JsonValue | undefined): PersistedState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { profile: null, prefs: { ...DEFAULT_PREFERENCES }, expired: false };
  }
  const rec = raw as Record<string, unknown>;
  const rawPrefs =
    rec.prefs && typeof rec.prefs === "object" && !Array.isArray(rec.prefs)
      ? (rec.prefs as Record<string, unknown>)
      : {};
  const rawProfile =
    rec.profile && typeof rec.profile === "object" && !Array.isArray(rec.profile)
      ? (rec.profile as Record<string, unknown>)
      : null;

  const profile: QuarkAccountProfile | null =
    rawProfile && typeof rawProfile.nickname === "string" && rawProfile.nickname
      ? {
          nickname: rawProfile.nickname,
          ...(typeof rawProfile.avatarUri === "string" && rawProfile.avatarUri
            ? { avatarUri: rawProfile.avatarUri }
            : {}),
          memberType: typeof rawProfile.memberType === "string" ? rawProfile.memberType : "NORMAL",
          useCapacity: typeof rawProfile.useCapacity === "number" ? rawProfile.useCapacity : 0,
          totalCapacity:
            typeof rawProfile.totalCapacity === "number" ? rawProfile.totalCapacity : 0,
          verifiedAt: typeof rawProfile.verifiedAt === "number" ? rawProfile.verifiedAt : 0,
        }
      : null;

  const prefs: QuarkPreferences = {
    playMode: readPlayMode(rawPrefs.playMode),
    quality: readQuality(rawPrefs.quality),
    rememberDir:
      typeof rawPrefs.rememberDir === "boolean"
        ? rawPrefs.rememberDir
        : DEFAULT_PREFERENCES.rememberDir,
    lastFolderId:
      typeof rawPrefs.lastFolderId === "string" && rawPrefs.lastFolderId
        ? rawPrefs.lastFolderId
        : DEFAULT_PREFERENCES.lastFolderId,
    lastFolderPath: readFolderPath(rawPrefs.lastFolderPath),
    saveDest:
      typeof rawPrefs.saveDest === "string" && rawPrefs.saveDest.trim()
        ? rawPrefs.saveDest.trim()
        : DEFAULT_PREFERENCES.saveDest,
  };

  return { profile, prefs, expired: Boolean(rec.expired) };
}

export interface QuarkSession {
  version: number;
  cookie: string;
  signal: AbortSignal;
  fetch: Fetch;
  assertActive(): void;
  markExpired(): Promise<void>;
}

export class QuarkStore {
  private snapshot: QuarkStoreSnapshot = {
    hydrated: false,
    sessionVersion: 0,
    authStatus: "signed-out",
    cookie: "",
    profile: null,
    prefs: { ...DEFAULT_PREFERENCES },
  };
  private readonly listeners = new Set<() => void>();
  private hydratePromise: Promise<QuarkStoreSnapshot> | null = null;

  private sessionController = new AbortController();
  private loginAttempt = 0;
  private persistence: Promise<void> = Promise.resolve();

  constructor(private readonly context: PluginContext) {}

  private enqueueWrite(write: () => Promise<void>): Promise<void> {
    const pending = this.persistence.then(write);
    this.persistence = pending.catch(() => undefined);
    return pending;
  }

  private nextSession() {
    this.sessionController.abort();
    this.sessionController = new AbortController();
    return this.snapshot.sessionVersion + 1;
  }

  getSnapshot = (): QuarkStoreSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit(next: QuarkStoreSnapshot) {
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  }

  async ensureHydrated(): Promise<QuarkStoreSnapshot> {
    if (this.snapshot.hydrated) return this.snapshot;
    if (!this.hydratePromise) {
      this.hydratePromise = (async () => {
        const [rawCookie, rawState, rawSession] = await Promise.all([
          this.context.secrets.get(SECRET_COOKIE_KEY),
          this.context.storage.get(STORAGE_STATE_KEY),
          this.context.secrets.get(SECRET_SESSION_KEY),
        ]);
        const cookie = typeof rawCookie === "string" ? rawCookie.trim() : "";
        const shared = parsePersistedState(rawState);
        const session = rawSession === undefined ? {} : JSON.parse(rawSession);
        const persisted =
          rawSession === undefined
            ? shared
            : {
                ...parsePersistedState(session),
                prefs: shared.prefs,
              };
        const cacheScope = cookie ? session.cacheScope || crypto.randomUUID() : undefined;
        if (cookie && !session.cacheScope)
          await this.context.secrets.set(
            SECRET_SESSION_KEY,
            JSON.stringify({
              ...session,
              cacheScope,
              profile: persisted.profile,
              expired: persisted.expired,
            })
          );
        const authStatus: QuarkAuthStatus = !cookie
          ? "signed-out"
          : persisted.expired
            ? "expired"
            : "signed-in";
        const next: QuarkStoreSnapshot = {
          hydrated: true,
          cacheScope,
          sessionVersion: this.snapshot.sessionVersion,
          authStatus,
          cookie,
          profile: persisted.profile,
          prefs: persisted.prefs,
        };
        this.emit(next);
        this.observePreferences();
        return next;
      })().finally(() => {
        this.hydratePromise = null;
      });
    }
    return this.hydratePromise;
  }

  private observePreferences() {
    this.context.register(
      observePluginStorage(this.context, [STORAGE_STATE_KEY], () =>
        this.enqueueWrite(async () => {
          this.context.signal.throwIfAborted();
          const shared = parsePersistedState(await this.context.storage.get(STORAGE_STATE_KEY));
          this.context.signal.throwIfAborted();
          this.emit({ ...this.snapshot, prefs: shared.prefs });
        })
      )
    );
  }

  private async persistState(
    profile: QuarkAccountProfile | null,
    prefs: QuarkPreferences,
    expired: boolean,
    cacheScope = this.snapshot.cacheScope
  ) {
    const rawSession = await this.context.secrets.get(SECRET_SESSION_KEY);
    const retainedSession = rawSession === undefined ? {} : JSON.parse(rawSession);
    await this.context.secrets.set(
      SECRET_SESSION_KEY,
      JSON.stringify({ ...retainedSession, profile, expired, cacheScope })
    );
    const raw = await this.context.storage.get(STORAGE_STATE_KEY);
    const previous = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const { expired: _legacyExpiry, ...retained } = previous;
    const payload = {
      ...retained,
      profile,
      prefs: {
        ...(previous.prefs && typeof previous.prefs === "object" && !Array.isArray(previous.prefs)
          ? previous.prefs
          : {}),
        ...prefs,
      },
    };
    await this.context.storage.set(STORAGE_STATE_KEY, payload as unknown as JsonValue);
  }

  createSession(signal?: AbortSignal, fetcher: Fetch = this.context.fetch): QuarkSession {
    const version = this.snapshot.sessionVersion;
    const combined = AbortSignal.any([
      this.context.signal,
      this.sessionController.signal,
      ...(signal ? [signal] : []),
    ]);
    const assertActive = () => {
      combined.throwIfAborted();
      if (version !== this.snapshot.sessionVersion || !this.snapshot.cookie) {
        throw new DOMException("登录会话已结束", "AbortError");
      }
    };
    const getSnapshot = this.getSnapshot;
    return {
      version,
      get cookie() {
        return getSnapshot().cookie;
      },
      signal: combined,
      assertActive,
      markExpired: () => this.markExpired(version),
      fetch: async (input, init) => {
        assertActive();
        const requestCookie = this.snapshot.cookie;
        const headers = new Headers(init?.headers);
        headers.set("Cookie", requestCookie);
        const requestSignal = AbortSignal.any([combined, ...(init?.signal ? [init.signal] : [])]);
        requestSignal.throwIfAborted();
        const response = await fetcher(input, { ...init, headers, signal: requestSignal });
        if (requestSignal.aborted) {
          await response.body?.cancel();
          requestSignal.throwIfAborted();
        }
        assertActive();
        const merged = mergeSetCookies(
          this.snapshot.cookie,
          readSetCookieHeaders(response.headers),
          requestCookie
        );
        if (merged.changed) {
          this.emit({ ...this.snapshot, cookie: merged.cookie });
          void this.enqueueWrite(async () => {
            if (this.context.signal.aborted || version !== this.snapshot.sessionVersion) return;
            await this.context.secrets.set(SECRET_COOKIE_KEY, merged.cookie);
          }).catch(() => console.warn("夸克网盘登录凭据续期未能保存"));
        }
        return response;
      },
    };
  }

  async loginWithCookie(rawCookie: string, signal?: AbortSignal): Promise<QuarkAccountProfile> {
    await this.ensureHydrated();
    const attempt = ++this.loginAttempt;
    const assertAttempt = () => {
      this.context.signal.throwIfAborted();
      signal?.throwIfAborted();
      if (attempt !== this.loginAttempt) throw new DOMException("登录请求已取消", "AbortError");
    };
    assertAttempt();
    const normalized = normalizeCookieInput(rawCookie);
    if (!normalized || !normalized.includes("=")) {
      throw new QuarkApiError("Cookie 格式无效，请确认已复制完整的夸克网页端 Cookie。", "auth");
    }
    const cacheScope = crypto.randomUUID();
    let latestCookie = normalized;
    const profile = await fetchAccountProfile(
      this.context.fetch,
      normalized,
      AbortSignal.any([this.context.signal, ...(signal ? [signal] : [])]),
      updated => {
        latestCookie = updated;
      }
    );
    assertAttempt();
    await this.enqueueWrite(async () => {
      assertAttempt();
      try {
        await this.context.secrets.set(SECRET_COOKIE_KEY, latestCookie);
        assertAttempt();
        await this.persistState(profile, this.snapshot.prefs, false, cacheScope);
        assertAttempt();
      } catch (error) {
        if (!this.context.signal.aborted) {
          // 取消可能发生在异步凭据写入期间，恢复仍生效的会话后再交给下一次写入。
          if (this.snapshot.cookie)
            await this.context.secrets.set(SECRET_COOKIE_KEY, this.snapshot.cookie);
          else await this.context.secrets.delete(SECRET_COOKIE_KEY);
          await this.persistState(
            this.snapshot.profile,
            this.snapshot.prefs,
            this.snapshot.authStatus === "expired"
          );
        }
        throw error;
      }
      const sessionVersion = this.nextSession();
      this.emit({
        ...this.snapshot,
        sessionVersion,
        authStatus: "signed-in",
        cookie: latestCookie,
        cacheScope,
        profile,
      });
    });
    return profile;
  }

  async verifyCurrentAccount(signal?: AbortSignal): Promise<QuarkAccountProfile> {
    await this.ensureHydrated();
    if (!this.snapshot.cookie) throw new QuarkApiError("当前尚未登录夸克网盘", "auth");
    const session = this.createSession(signal);
    try {
      const profile = await fetchAccountProfile(session.fetch, session.cookie, session.signal);
      session.assertActive();
      await this.enqueueWrite(async () => {
        session.assertActive();
        await this.persistState(profile, this.snapshot.prefs, false);
        session.assertActive();
        this.emit({ ...this.snapshot, authStatus: "signed-in", profile });
      });
      return profile;
    } catch (error) {
      if (error instanceof QuarkApiError && error.kind === "auth") await session.markExpired();
      throw error;
    }
  }

  async markExpired(version = this.snapshot.sessionVersion): Promise<void> {
    await this.ensureHydrated();
    if (
      this.context.signal.aborted ||
      version !== this.snapshot.sessionVersion ||
      this.snapshot.authStatus === "signed-out"
    )
      return;
    this.emit({ ...this.snapshot, authStatus: "expired" });
    await this.enqueueWrite(async () => {
      if (this.context.signal.aborted || version !== this.snapshot.sessionVersion) return;
      await this.persistState(
        this.snapshot.profile,
        this.snapshot.prefs,
        this.snapshot.authStatus === "expired"
      );
    }).catch(() => console.warn("夸克网盘登录状态未能保存"));
  }

  async logout(): Promise<void> {
    await this.ensureHydrated();
    this.loginAttempt += 1;
    const sessionVersion = this.nextSession();
    this.emit({
      ...this.snapshot,
      sessionVersion,
      authStatus: "signed-out",
      cookie: "",
      cacheScope: undefined,
      profile: null,
    });
    await this.enqueueWrite(async () => {
      await this.context.secrets.delete(SECRET_COOKIE_KEY);
      await this.persistState(null, this.snapshot.prefs, false);
    });
  }

  async updatePrefs(patch: Partial<QuarkPreferences>): Promise<void> {
    await this.ensureHydrated();
    await this.enqueueWrite(async () => {
      this.context.signal.throwIfAborted();
      const next = { ...this.snapshot, prefs: { ...this.snapshot.prefs, ...patch } };
      await this.persistState(next.profile, next.prefs, next.authStatus === "expired");
      this.emit(next);
    });
  }

  rememberFolder(path: readonly { fid: string; name: string }[]) {
    if (!this.snapshot.prefs.rememberDir || !path.length) return;
    const last = path[path.length - 1];
    if (last.fid === this.snapshot.prefs.lastFolderId) return;
    void this.updatePrefs({ lastFolderId: last.fid, lastFolderPath: path }).catch(() => undefined);
  }
}

export function useQuarkStore(store: QuarkStore): QuarkStoreSnapshot {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  useEffect(() => {
    void store.ensureHydrated();
  }, [store]);
  return snapshot;
}

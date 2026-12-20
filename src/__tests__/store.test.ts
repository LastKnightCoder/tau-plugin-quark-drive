import { describe, expect, it, vi } from "vitest";
import { quarkRequest } from "../api";
import { parseCookieString } from "../cookie";
import { createQuarkAudioInstance, createQuarkVideoInstance } from "../provider";
import { QuarkStore } from "../store";
import { accountResponse, deferred, fakeContext, jsonResponse } from "./helpers";

describe("登录会话与凭据写入边界", () => {
  it("同一会话重启和复核账号后复用视频缓存，重新登录不复用上个账号的文件", async () => {
    const fake = fakeContext(accountResponse);
    const cacheKey = (store: QuarkStore) =>
      createQuarkVideoInstance(store, fake.context.fetch).cacheKey({
        fid: "same-id",
        playMode: "original",
      });
    const first = new QuarkStore(fake.context);
    await first.ensureHydrated();
    const key = cacheKey(first);
    const restarted = new QuarkStore(fake.context);
    await restarted.ensureHydrated();
    await restarted.verifyCurrentAccount();
    expect(cacheKey(restarted)).toBe(key);
    await restarted.loginWithCookie("__pus=account-b; __puus=new-account");
    expect(cacheKey(restarted)).not.toBe(key);
  });

  it.each(["logout", "login", "deactivate"] as const)(
    "%s 后的迟到响应不能恢复或覆盖凭据",
    async action => {
      const response = deferred<Response>();
      const fake = fakeContext(accountResponse);
      const store = new QuarkStore(fake.context);
      await store.ensureHydrated();
      const session = store.createSession(undefined, async () => response.promise);
      const request = quarkRequest(session.fetch, "https://drive-pc.quark.cn/test", {
        cookie: session.cookie,
      });
      const rejected = expect(request).rejects.toMatchObject({ name: "AbortError" });
      if (action === "logout") await store.logout();
      if (action === "login") await store.loginWithCookie("__pus=account-b; __puus=new-account");
      if (action === "deactivate") fake.controller.abort();
      const expected = fake.secrets.get("quark.cookie");
      response.resolve(
        jsonResponse({ code: 0, status: 200, data: {} }, { setCookies: ["__puus=late; Path=/"] })
      );
      await rejected;
      expect(fake.secrets.get("quark.cookie")).toBe(expected);
      if (action === "logout") {
        const restarted = new QuarkStore(fake.context);
        expect((await restarted.ensureHydrated()).authStatus).toBe("signed-out");
        await expect(
          createQuarkAudioInstance(store, fake.context.fetch).getPlayback(
            { fid: "file" },
            fake.context.signal
          )
        ).rejects.toThrow();
      }
    }
  );

  it("并发响应保留独立 Cookie 更新且不回滚已轮换的凭据", async () => {
    const replies = [deferred<Response>(), deferred<Response>()];
    let index = 0;
    const fake = fakeContext(async () => replies[index++].promise);
    const store = new QuarkStore(fake.context);
    await store.ensureHydrated();
    const session = store.createSession();
    const first = session.fetch("https://drive-pc.quark.cn/a");
    const second = session.fetch("https://drive-pc.quark.cn/b");
    replies[0].resolve(jsonResponse({}, { setCookies: ["__puus=fresh; Path=/"] }));
    await first;
    replies[1].resolve(
      jsonResponse({}, { setCookies: ["independent=value; Path=/", "__puus=stale; Path=/"] })
    );
    await second;
    // 验证最终持久结果，覆盖原先用整串旧 Cookie 覆盖新值的竞态。
    await store.updatePrefs({ quality: "720p" });
    expect(parseCookieString(fake.secrets.get("quark.cookie") ?? "")).toMatchObject({
      __puus: "fresh",
      independent: "value",
    });
  });

  it("登出排在已开始的续期写入之后，最终凭据仍被删除", async () => {
    const fake = fakeContext(async () =>
      jsonResponse({}, { setCookies: ["__puus=renewed; Path=/"] })
    );
    const writeStarted = deferred<void>();
    const releaseWrite = deferred<void>();
    fake.context.secrets.set = async (key, value) => {
      if (key !== "quark.cookie") {
        fake.secrets.set(key, value);
        return;
      }
      writeStarted.resolve();
      await releaseWrite.promise;
      fake.secrets.set(key, value);
    };
    const store = new QuarkStore(fake.context);
    await store.ensureHydrated();
    await store.createSession().fetch("https://drive-pc.quark.cn/a");
    await writeStarted.promise;
    const logout = store.logout();
    releaseWrite.resolve();
    await logout;
    expect(fake.secrets.has("quark.cookie")).toBe(false);
    expect(store.getSnapshot().cookie).toBe("");
  });

  it("旧会话的 401 不能使新登录失效", async () => {
    const response = deferred<Response>();
    const fake = fakeContext(accountResponse);
    const store = new QuarkStore(fake.context);
    await store.ensureHydrated();
    const player = createQuarkAudioInstance(store, async () => response.promise);
    const pending = player.getPlayback({ fid: "file" }, fake.context.signal);
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await store.loginWithCookie("__pus=account-b");
    response.resolve(jsonResponse({}, { status: 401 }));
    await rejected;
    expect(store.getSnapshot().authStatus).toBe("signed-in");
  });

  it("在登录验证或异步凭据写入期间取消会恢复原会话", async () => {
    const fake = fakeContext(accountResponse);
    const oldCookie = fake.secrets.get("quark.cookie");
    const started = deferred<void>();
    const release = deferred<void>();
    let first = true;
    fake.context.secrets.set = async (key, value) => {
      if (key !== "quark.cookie") {
        fake.secrets.set(key, value);
        return;
      }
      if (first) {
        first = false;
        started.resolve();
        await release.promise;
      }
      fake.secrets.set(key, value);
    };
    const store = new QuarkStore(fake.context);
    await store.ensureHydrated();
    const controller = new AbortController();
    const login = store.loginWithCookie("__pus=cancelled", controller.signal);
    const rejected = expect(login).rejects.toMatchObject({ name: "AbortError" });
    await started.promise;
    controller.abort();
    release.resolve();
    await rejected;
    expect(fake.secrets.get("quark.cookie")).toBe(oldCookie);
    expect(store.getSnapshot().cookie).toBe(oldCookie);
  });

  it("顺序请求使用最新 Cookie，非凭据存储不包含会话内容", async () => {
    const cookies: string[] = [];
    const fake = fakeContext(async (_input, init) => {
      cookies.push(new Headers(init?.headers).get("Cookie") ?? "");
      return jsonResponse({}, { setCookies: ["__puus=rotated; Path=/"] });
    });
    const store = new QuarkStore(fake.context);
    await store.ensureHydrated();
    const session = store.createSession();
    await session.fetch("https://drive-pc.quark.cn/a");
    await session.fetch("https://drive-pc.quark.cn/b");
    await store.updatePrefs({ quality: "720p" });
    expect(parseCookieString(cookies[1]).__puus).toBe("rotated");
    expect(JSON.stringify([...fake.storage.values()])).not.toContain("__puus");
  });

  it("会员信息请求被取消时不把验证中的账号提交为已登录", async () => {
    const member = deferred<Response>();
    const started = deferred<void>();
    const fake = fakeContext(async input => {
      if (String(input).includes("/member")) {
        started.resolve();
        return member.promise;
      }
      return accountResponse(input);
    }, "");
    const store = new QuarkStore(fake.context);
    const controller = new AbortController();
    const login = store.loginWithCookie("__pus=cancelled", controller.signal);
    const rejected = expect(login).rejects.toMatchObject({ name: "AbortError" });
    await started.promise;
    controller.abort();
    member.resolve(jsonResponse({ status: 200, code: 0, data: {} }));
    await rejected;
    expect(fake.secrets.has("quark.cookie")).toBe(false);
    expect(store.getSnapshot().authStatus).toBe("signed-out");
  });
});

it("远端偏好刷新保留本机 Cookie 和登录状态，重开不采纳远端过期标记", async () => {
  vi.useFakeTimers();
  try {
    const fake = fakeContext(accountResponse);
    const store = new QuarkStore(fake.context);
    await store.ensureHydrated();
    fake.storage.set("quark.state", { expired: true, prefs: { quality: "480p" } });
    await vi.advanceTimersByTimeAsync(2000);
    expect(store.getSnapshot()).toMatchObject({
      cookie: "__pus=account-a; __puus=old",
      authStatus: "signed-in",
      prefs: { quality: "480p" },
    });
    expect(await new QuarkStore(fake.context).ensureHydrated()).toMatchObject({
      authStatus: "signed-in",
    });
    fake.storage.set("quark.state", { future: { keep: true }, prefs: { future: "retained" } });
    fake.secrets.set("quark.session", JSON.stringify({ future: { keep: 7 }, expired: false }));
    await store.updatePrefs({ quality: "720p" });
    expect(fake.storage.get("quark.state")).toMatchObject({
      future: { keep: true },
      prefs: { future: "retained" },
    });
    expect(JSON.parse(fake.secrets.get("quark.session")!).future).toEqual({ keep: 7 });
    const original = fake.secrets.get("quark.cookie");
    vi.spyOn(fake.context.secrets, "get").mockRejectedValueOnce(new Error("locked"));
    await expect(new QuarkStore(fake.context).ensureHydrated()).rejects.toThrow("locked");
    expect(fake.secrets.get("quark.cookie")).toBe(original);
  } finally {
    vi.useRealTimers();
  }
});

it("远端续读在途时，本机偏好仍按队列合并并落盘", async () => {
  const fake = fakeContext(accountResponse);
  const started = deferred<void>();
  const release = deferred<void>();
  const read = fake.context.storage.get;
  let reads = 0;
  fake.context.storage.get = async key => {
    if (++reads === 3) {
      started.resolve();
      await release.promise;
    }
    return read(key);
  };
  const store = new QuarkStore(fake.context);
  await store.ensureHydrated();
  await started.promise;
  const pending = store.updatePrefs({ quality: "480p" });
  await Promise.resolve();
  release.resolve();
  await pending;
  expect(store.getSnapshot().prefs.quality).toBe("480p");
  expect(fake.storage.get("quark.state")).toMatchObject({ prefs: { quality: "480p" } });
});

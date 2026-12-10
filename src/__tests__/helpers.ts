import { afterEach } from "vitest";
import type { JsonValue, PluginContext } from "@tau/plugins";
import type { Fetch } from "../types";

const lifetimes: AbortController[] = [];
afterEach(() => {
  for (const lifetime of lifetimes.splice(0)) lifetime.abort();
});

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

export function jsonResponse(
  body: unknown,
  init?: ResponseInit & { setCookies?: string[] }
): Response {
  const headers = new Headers(init?.headers);
  headers.set("Content-Type", "application/json");
  for (const cookie of init?.setCookies ?? []) headers.append("Set-Cookie", cookie);
  return new Response(JSON.stringify(body), { status: init?.status ?? 200, headers });
}

export function fakeContext(fetcher: Fetch, initialCookie = "__pus=account-a; __puus=old") {
  const secrets = new Map<string, string>();
  if (initialCookie) secrets.set("quark.cookie", initialCookie);
  const storage = new Map<string, JsonValue>();
  const controller = new AbortController();
  lifetimes.push(controller);
  const context = {
    pluginId: "quark-drive",
    signal: controller.signal,
    register: <T>(value: T) => value,
    fetch: fetcher,
    secrets: {
      get: async (key: string) => secrets.get(key),
      set: async (key: string, value: string) => {
        secrets.set(key, value);
      },
      delete: async (key: string) => {
        secrets.delete(key);
      },
    },
    storage: {
      get: async (key: string) => storage.get(key),
      set: async (key: string, value: JsonValue) => {
        storage.set(key, value);
      },
      delete: async (key: string) => {
        storage.delete(key);
      },
    },
  } as PluginContext;
  return { context, secrets, storage, controller };
}

export const accountResponse: Fetch = async input =>
  String(input).includes("/account/info")
    ? jsonResponse({ success: true, data: { nickname: "connected account" } })
    : jsonResponse({ status: 200, code: 0, data: { member_type: "NORMAL" } });

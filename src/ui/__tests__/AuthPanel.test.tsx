// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { QuarkStore } from "../../store";
import { accountResponse, deferred, fakeContext, jsonResponse } from "../../__tests__/helpers";
import { AuthPanel } from "../AuthPanel";
import { button, click, mount } from "./helpers";

vi.mock("@tau/ui", () => import("./ui-host"));

const tokenResponse = () => jsonResponse({ status: 2000000, data: { members: { token: "qr" } } });
const confirmedResponse = () =>
  jsonResponse({ status: 2000000, data: { members: { service_ticket: "ticket" } } });

describe("扫码生命周期", () => {
  it("慢轮询不会重叠，卸载后迟到确认不能继续换票", async () => {
    vi.useFakeTimers();
    const poll = deferred<Response>();
    const requests: string[] = [];
    const fake = fakeContext(async input => {
      const url = String(input);
      requests.push(url);
      if (url.includes("getTokenForQrcodeLogin")) return tokenResponse();
      return poll.promise;
    }, "");
    const view = await mount(
      <AuthPanel context={fake.context} store={new QuarkStore(fake.context)} />
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(requests.filter(url => url.includes("getServiceTicket"))).toHaveLength(1);
    await view.unmount();
    await act(async () => {
      poll.resolve(confirmedResponse());
    });
    expect(requests.some(url => url.includes("/account/info?st="))).toBe(false);
    expect(fake.secrets.has("quark.cookie")).toBe(false);
  });

  it.each(["unmount", "tab"] as const)("%s 取消旧二维码的换票与登录提交", async action => {
    vi.useFakeTimers();
    const exchange = deferred<Response>();
    const requests: string[] = [];
    const fake = fakeContext(async input => {
      const url = String(input);
      requests.push(url);
      if (url.includes("getTokenForQrcodeLogin")) return tokenResponse();
      if (url.includes("getServiceTicket")) return confirmedResponse();
      if (url.includes("/account/info?st=")) return exchange.promise;
      return accountResponse(input);
    }, "");
    const view = await mount(
      <AuthPanel context={fake.context} store={new QuarkStore(fake.context)} />
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    if (action === "unmount") await view.unmount();
    else await click(button(view.element, "手动粘贴 Cookie"));
    await act(async () => {
      exchange.resolve(jsonResponse({}, { setCookies: ["__pus=cancelled; Path=/"] }));
    });
    expect(fake.secrets.has("quark.cookie")).toBe(false);
    expect(requests.some(url => url.includes("/account/info?fr="))).toBe(false);
  });

  it("连续刷新使旧轮询失效且只保留最新二维码会话", async () => {
    vi.useFakeTimers();
    const oldPoll = deferred<Response>();
    const signals: AbortSignal[] = [];
    const queriedTokens: string[] = [];
    let tokens = 0;
    let exchanges = 0;
    const fake = fakeContext(async (input, init) => {
      const url = String(input);
      if (url.includes("getTokenForQrcodeLogin")) {
        tokens += 1;
        return jsonResponse({ status: 2000000, data: { members: { token: `qr-${tokens}` } } });
      }
      if (url.includes("getServiceTicket")) {
        if (init?.signal) signals.push(init.signal);
        const token = new URL(url).searchParams.get("token") ?? "";
        queriedTokens.push(token);
        return token === "qr-1" ? oldPoll.promise : jsonResponse({ status: 50004001 });
      }
      exchanges += 1;
      return jsonResponse({});
    }, "");
    const view = await mount(
      <AuthPanel context={fake.context} store={new QuarkStore(fake.context)} />
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    await click(button(view.element, "刷新二维码"));
    await click(button(view.element, "刷新二维码"));
    expect(signals[0].aborted).toBe(true);
    await act(async () => {
      oldPoll.resolve(confirmedResponse());
    });
    expect(exchanges).toBe(0);
    expect(fake.secrets.has("quark.cookie")).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(queriedTokens).toEqual(["qr-1", "qr-3"]);
    expect(exchanges).toBe(0);
  });
});

// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type { VideoPickerProps, VideoPickerSelection } from "@tau/plugins";
import { QuarkStore } from "../../store";
import { accountResponse, deferred, fakeContext, jsonResponse } from "../../__tests__/helpers";
import type { Fetch } from "../../types";
import { createQuarkVideoPicker } from "../QuarkPicker";
import { button, click, input, mount } from "./helpers";

vi.mock("@tau/ui", () => import("./ui-host"));

function listResponse(list: object[], total = list.length) {
  return jsonResponse({ status: 200, code: 0, metadata: { _total: total }, data: { list } });
}
const video = (fid: string) => ({
  fid,
  file_name: `${fid}.mp4`,
  dir: false,
  share_fid_token: `token-${fid}`,
});

async function picker(fetcher: Fetch, props: Partial<VideoPickerProps> = {}) {
  const fake = fakeContext(fetcher);
  const store = new QuarkStore(fake.context);
  await store.ensureHydrated();
  const Component = createQuarkVideoPicker(store);
  const view = await mount(
    <Component
      context={fake.context}
      config={null}
      multiple
      openSettings={() => {}}
      onCancel={() => {}}
      onConfirm={() => {}}
      {...props}
    />
  );
  return { ...view, ...fake, store };
}

function row(element: HTMLElement, name: string) {
  const found = [
    ...element.querySelectorAll<HTMLElement>('[role="checkbox"], [role="radio"]'),
  ].find(item => item.textContent?.includes(`${name}.mp4`));
  if (!found) throw new Error(`找不到媒体 ${name}`);
  return found;
}

function shareFetcher(extra?: Fetch): Fetch {
  return async (input, init) => {
    const url = String(input);
    if (url.includes("/share/sharepage/token"))
      return jsonResponse({
        status: 200,
        code: 0,
        data: { stoken: "share-token", title: "share" },
      });
    if (url.includes("/share/sharepage/detail")) return listResponse([video("share-video")]);
    return extra ? extra(input, init) : listResponse([]);
  };
}

describe("选片状态与提交契约", () => {
  it.each(["drive", "share"] as const)("%s 的首屏被过滤为空时仍能读取后续页", async source => {
    const fetcher: Fetch = async input => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/token"))
        return jsonResponse({ status: 200, code: 0, data: { stoken: "s" } });
      return url.searchParams.get("_page") === "1"
        ? listResponse([{ fid: "audio", file_name: "audio.mp3", dir: false }], 51)
        : listResponse([video("later")], 51);
    };
    const view = await picker(
      fetcher,
      source === "share" ? { initialUrl: "https://pan.quark.cn/s/abc12345" } : {}
    );
    const initialRows = view.element.querySelectorAll('[role="checkbox"]');
    expect(initialRows).toHaveLength(0);
    await click(button(view.element, "加载更多"));
    await click(row(view.element, "later"));
    expect(row(view.element, "later").getAttribute("aria-checked")).toBe("true");
  });

  it("翻页响应续期 Cookie 后保留新页，后续请求使用续期值", async () => {
    const pages: string[] = [];
    const cookies: string[] = [];
    const view = await picker(async (input, init) => {
      const page = new URL(String(input)).searchParams.get("_page") ?? "";
      pages.push(page);
      cookies.push(new Headers(init?.headers).get("Cookie") ?? "");
      return jsonResponse(
        {
          status: 200,
          code: 0,
          metadata: { _total: 101 },
          data: { list: [video(`page-${page}`)] },
        },
        page === "2" ? { setCookies: ["__puus=renewed; Path=/"] } : undefined
      );
    });
    await click(button(view.element, "加载更多"));
    await click(row(view.element, "page-2"));
    await click(button(view.element, "加载更多"));
    expect(pages).toEqual(["1", "2", "3"]);
    expect(cookies[2]).toContain("__puus=renewed");
    expect(row(view.element, "page-2").getAttribute("aria-checked")).toBe("true");
  });

  it("分享解析完成后解除加载，宿主失败重试复用已转存的文件", async () => {
    const saveBodies: unknown[] = [];
    const selections: VideoPickerSelection[] = [];
    const locks: boolean[] = [];
    const onCancel = vi.fn();
    const view = await picker(
      shareFetcher(async (input, init) => {
        if (String(input).includes("/share/sharepage/save")) {
          saveBodies.push(JSON.parse(String(init?.body)));
          return jsonResponse({
            status: 200,
            code: 0,
            data: { save_as: { save_as_top_fids: ["saved-video"] } },
          });
        }
        return listResponse([{ dir: true, fid: "dest", file_name: "来自：分享" }]);
      }),
      {
        initialUrl: "https://pan.quark.cn/s/abc12345",
        setLocked: locked => locks.push(locked),
        onCancel,
        onConfirm: async selection => {
          selections.push(selection);
          if (selections.length === 1) throw new Error("host write failed");
        },
      }
    );
    const linkInput = view.element.querySelector("input");
    expect(linkInput?.disabled).toBe(false);
    await click(row(view.element, "share-video"));
    await click(button(view.element, "转存并添加 (1)"));
    expect(row(view.element, "share-video").getAttribute("aria-checked")).toBe("true");
    expect(locks.at(-1)).toBe(false);
    expect(onCancel).not.toHaveBeenCalled();
    await click(button(view.element, "转存并添加 (1)"));
    expect(saveBodies).toHaveLength(1);
    expect(selections.map(selection => selection.items[0].ref.fid)).toEqual([
      "saved-video",
      "saved-video",
    ]);
  });

  it("转存后改变所选文件会使复用结果失效", async () => {
    let saves = 0;
    const fetcher: Fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("/share/sharepage/token"))
        return jsonResponse({ status: 200, code: 0, data: { stoken: "s" } });
      if (url.includes("/share/sharepage/detail")) return listResponse([video("a"), video("b")]);
      if (url.includes("/share/sharepage/save")) {
        saves += 1;
        const body = JSON.parse(String(init?.body)) as { fid_list: string[] };
        return jsonResponse({
          status: 200,
          code: 0,
          data: { save_as: { save_as_top_fids: body.fid_list.map(fid => `saved-${fid}`) } },
        });
      }
      return listResponse([{ dir: true, fid: "dest", file_name: "来自：分享" }]);
    };
    const view = await picker(fetcher, {
      initialUrl: "https://pan.quark.cn/s/abc12345",
      onConfirm: async () => {
        throw new Error("host failed");
      },
    });
    await click(row(view.element, "a"));
    await click(button(view.element, "转存并添加 (1)"));
    await click(row(view.element, "a"));
    await click(row(view.element, "b"));
    await click(button(view.element, "转存并添加 (1)"));
    expect(saves).toBe(2);
  });

  it("分享目录原地重登后恢复目录、输入与选择，并更新分享文件令牌", async () => {
    let tokenVersion = 0;
    const loadedDirectories: string[] = [];
    const saved: { pdir_fid: string; fid_token_list: string[] }[] = [];
    const fetcher: Fetch = async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/account/info") || url.pathname.endsWith("/member"))
        return accountResponse(input, init);
      if (url.pathname.endsWith("getTokenForQrcodeLogin"))
        return jsonResponse({ status: 2000000, data: { members: { token: "qr" } } });
      if (url.pathname.endsWith("/share/sharepage/token"))
        return jsonResponse({ status: 200, code: 0, data: { stoken: `token-${++tokenVersion}` } });
      if (url.pathname.endsWith("/share/sharepage/detail")) {
        const dir = url.searchParams.get("pdir_fid") ?? "0";
        loadedDirectories.push(dir);
        if (dir === "0") return listResponse([{ fid: "folder", file_name: "folder", dir: true }]);
        return url.searchParams.get("_page") === "1"
          ? listResponse([video("first")], 51)
          : listResponse(
              [{ ...video("chosen"), share_fid_token: `file-token-${tokenVersion}` }],
              51
            );
      }
      if (url.pathname.endsWith("/share/sharepage/save")) {
        saved.push(JSON.parse(String(init?.body)));
        return jsonResponse({
          status: 200,
          code: 0,
          data: { save_as: { save_as_top_fids: ["saved"] } },
        });
      }
      return listResponse([{ dir: true, fid: "dest", file_name: "来自：分享" }]);
    };
    const view = await picker(fetcher);
    await click(button(view.element, "分享链接"));
    const linkInput = view.element.querySelector("input");
    if (!linkInput) throw new Error("missing share input");
    const link = "https://pan.quark.cn/s/abc12345";
    await input(linkInput, link);
    await click(button(view.element, "解析链接"));
    const folder = view.element.querySelector('[role="button"]');
    if (!folder) throw new Error("missing share folder");
    await click(folder);
    await click(button(view.element, "加载更多"));
    await click(row(view.element, "chosen"));
    await act(async () => {
      await view.store.markExpired();
    });
    await click(button(view.element, "原地扫码重登"));
    await act(async () => {
      await view.store.loginWithCookie("__pus=relogged");
    });
    expect(view.element.querySelector("input")?.value).toBe(link);
    expect(row(view.element, "chosen").getAttribute("aria-checked")).toBe("true");
    expect(loadedDirectories).toEqual(["0", "folder", "folder", "folder", "folder"]);
    await click(button(view.element, "转存并添加 (1)"));
    expect(saved[0]).toMatchObject({ pdir_fid: "folder", fid_token_list: ["file-token-2"] });
  });

  it("单选嵌入模式只提交一项，卸载释放提交锁", async () => {
    const pending = deferred<void>();
    const selections: VideoPickerSelection[] = [];
    const locks: boolean[] = [];
    const view = await picker(async () => listResponse([video("a"), video("b")]), {
      multiple: false,
      embedded: true,
      setLocked: locked => locks.push(locked),
      onConfirm: async selection => {
        selections.push(selection);
        await pending.promise;
      },
    });
    await click(row(view.element, "a"));
    await click(row(view.element, "b"));
    await click(button(view.element, "选择视频"));
    expect(selections[0].items.map(item => item.ref.fid)).toEqual(["b"]);
    for (const reserved of ["type", "title", "thumbnail"]) {
      expect(selections[0].items[0].ref).not.toHaveProperty(reserved);
    }
    expect(locks.at(-1)).toBe(true);
    expect(
      [...view.element.querySelectorAll("button")].some(item => item.textContent?.trim() === "取消")
    ).toBe(false);
    await view.unmount();
    expect(locks.at(-1)).toBe(false);
    await act(async () => {
      pending.resolve();
    });
  });
});

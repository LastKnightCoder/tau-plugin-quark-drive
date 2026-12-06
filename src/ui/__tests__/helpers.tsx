import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, vi } from "vitest";

const mounted = new Map<Root, HTMLElement>();

export async function mount(node: ReactNode) {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  mounted.set(root, element);
  await act(async () => root.render(node));
  return {
    element,
    async unmount() {
      await act(async () => root.unmount());
      element.remove();
      mounted.delete(root);
    },
  };
}

export async function click(element: Element) {
  await act(async () => element.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

export function button(element: HTMLElement, label: string): HTMLButtonElement {
  const found = [...element.querySelectorAll("button")].find(
    item => item.textContent?.trim() === label
  );
  if (!found) throw new Error(`找不到操作：${label}`);
  return found;
}

export async function input(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

afterEach(async () => {
  for (const [root, element] of mounted) {
    await act(async () => root.unmount());
    element.remove();
  }
  mounted.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

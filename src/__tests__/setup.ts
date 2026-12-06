import { transferableAbortController } from "node:util";
import { vi } from "vitest";

// jsdom 未实现 AbortSignal.any；使用宿主提供的原生取消能力，不替换业务逻辑。
if (typeof AbortSignal.any !== "function") {
  const controller = transferableAbortController();
  vi.stubGlobal("AbortController", controller.constructor);
  vi.stubGlobal("AbortSignal", controller.signal.constructor);
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

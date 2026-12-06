import { useCallback, useEffect, useRef, useState } from "react";
import qrcode from "qrcode-generator";
import { Button, Segmented, Spinner, Textarea } from "@tau/ui";
import type { PluginContext } from "@tau/plugins";
import { createQrLogin, exchangeServiceTicket, pollQrLogin } from "../api";
import { waitAbortable } from "../abort";
import type { QuarkStore } from "../store";
import { AlertIcon } from "./icons";

const QR_POLL_INTERVAL_MS = 2000;

/** 二维码在本地生成，登录令牌不发往第三方图片服务。 */
function createQrDataUrl(content: string): string {
  const qr = qrcode(0, "M");
  qr.addData(content);
  qr.make();
  return qr.createDataURL(5, 2);
}

type QrPhase = "loading" | "waiting" | "confirming" | "expired" | "failed";

export interface AuthPanelProps {
  context: PluginContext;
  store: QuarkStore;
  compact?: boolean;
  badgeText?: string;
  title?: string;
  description?: string;
  onSuccess?: () => void;
  onOpenSettings?: () => void;
}

export function AuthPanel({
  context,
  store,
  compact = false,
  badgeText = "视频 · 音频通用",
  title = "使用夸克 App 扫一扫登录",
  description = "一次登录即可同时在「在线视频」与「在线音频」入口中浏览并添加网盘媒体。凭证仅加密保存在本机。",
  onSuccess,
  onOpenSettings,
}: AuthPanelProps) {
  const [tab, setTab] = useState<"qr" | "cookie">("qr");
  const [qrPhase, setQrPhase] = useState<QrPhase>("loading");
  const [qrImage, setQrImage] = useState<string>("");
  const [qrError, setQrError] = useState<string>("");
  const [cookieText, setCookieText] = useState("");
  const [cookieBusy, setCookieBusy] = useState(false);
  const [cookieError, setCookieError] = useState("");

  const qrAbortRef = useRef<AbortController | null>(null);
  const cookieAbortRef = useRef<AbortController | null>(null);
  const onSuccessRef = useRef(onSuccess);
  onSuccessRef.current = onSuccess;

  const startQr = useCallback(async () => {
    qrAbortRef.current?.abort();
    const controller = new AbortController();
    qrAbortRef.current = controller;
    const signal = AbortSignal.any([controller.signal, context.signal]);
    setQrPhase("loading");
    setQrError("");
    try {
      const session = await createQrLogin(context.fetch, signal);
      signal.throwIfAborted();
      setQrImage(createQrDataUrl(session.qrUrl));
      setQrPhase("waiting");
      while (!signal.aborted) {
        await waitAbortable(QR_POLL_INTERVAL_MS, signal);
        const result = await pollQrLogin(context.fetch, session, signal);
        signal.throwIfAborted();
        if (result.state === "expired") {
          setQrPhase("expired");
          return;
        }
        if (result.state === "confirmed") {
          setQrPhase("confirming");
          const cookie = await exchangeServiceTicket(context.fetch, result.serviceTicket, signal);
          signal.throwIfAborted();
          await store.loginWithCookie(cookie, signal);
          signal.throwIfAborted();
          onSuccessRef.current?.();
          return;
        }
      }
    } catch (error) {
      if (signal.aborted) return;
      setQrPhase("failed");
      setQrError(error instanceof Error ? error.message : String(error));
    }
  }, [context, store]);

  useEffect(() => {
    if (tab === "qr") void startQr();
    return () => {
      qrAbortRef.current?.abort();
      cookieAbortRef.current?.abort();
    };
  }, [tab, startQr]);

  const handleCookieSubmit = async () => {
    if (!cookieText.trim() || cookieAbortRef.current) return;
    const controller = new AbortController();
    cookieAbortRef.current = controller;
    const signal = AbortSignal.any([controller.signal, context.signal]);
    setCookieBusy(true);
    setCookieError("");
    try {
      await store.loginWithCookie(cookieText, signal);
      signal.throwIfAborted();
      setCookieText("");
      onSuccessRef.current?.();
    } catch (error) {
      if (!signal.aborted) setCookieError(error instanceof Error ? error.message : String(error));
    } finally {
      if (cookieAbortRef.current === controller) cookieAbortRef.current = null;
      if (!signal.aborted) setCookieBusy(false);
    }
  };

  return (
    <div className={compact ? "qk-stack-sm" : "qk-card"}>
      <div className="qk-between" style={{ flexWrap: "wrap" }}>
        <Segmented
          label="夸克登录方式"
          size="sm"
          value={tab}
          onValueChange={value => {
            qrAbortRef.current?.abort();
            cookieAbortRef.current?.abort();
            cookieAbortRef.current = null;
            setCookieBusy(false);
            setTab(value);
            setCookieError("");
          }}
        >
          <Segmented.Item value="qr" label="夸克 App 扫码登录" />
          <Segmented.Item value="cookie" label="手动粘贴 Cookie" />
        </Segmented>
        {badgeText && <span className="qk-badge">{badgeText}</span>}
      </div>

      {tab === "qr" ? (
        <div className="qk-qr-stage">
          <div className="qk-qr-frame">
            {qrImage ? <img src={qrImage} alt="夸克登录二维码" /> : <Spinner />}
            {qrPhase === "loading" && (
              <div className="qk-qr-overlay">
                <Spinner />
                <span>获取二维码…</span>
              </div>
            )}
            {qrPhase === "confirming" && (
              <div className="qk-qr-overlay">
                <Spinner />
                <span>正在完成登录…</span>
              </div>
            )}
            {qrPhase === "expired" && (
              <div className="qk-qr-overlay">
                <span>二维码已过期</span>
                <Button size="sm" variant="primary" onClick={() => void startQr()}>
                  刷新二维码
                </Button>
              </div>
            )}
            {qrPhase === "failed" && (
              <div className="qk-qr-overlay">
                <span style={{ color: "var(--tau-danger)" }}>获取失败</span>
                <Button size="sm" variant="secondary" onClick={() => void startQr()}>
                  重试
                </Button>
              </div>
            )}
          </div>

          <div className="qk-qr-info">
            <h4 className="qk-qr-title">{title}</h4>
            <p className="qk-qr-desc">{description}</p>
            {qrPhase === "failed" && qrError && (
              <p className="qk-qr-desc" style={{ color: "var(--tau-danger)" }}>
                {qrError}
              </p>
            )}
            <div className="qk-row" style={{ marginTop: 4 }}>
              {qrPhase === "waiting" && (
                <Button size="sm" variant="ghost" onClick={() => void startQr()}>
                  刷新二维码
                </Button>
              )}
              {onOpenSettings && (
                <Button size="sm" variant="ghost" onClick={onOpenSettings}>
                  去插件设置
                </Button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="qk-stack-sm">
          <ol className="qk-steps">
            <li>
              在浏览器打开并登录 <strong>pan.quark.cn</strong>
            </li>
            <li>
              打开开发者工具 › 网络，任选一条请求复制其 <strong>Cookie</strong> 请求头粘贴到下方
            </li>
          </ol>
          <Textarea
            value={cookieText}
            onChange={e => {
              setCookieText(e.target.value);
              setCookieError("");
            }}
            placeholder="粘贴完整 Cookie 文本（将加密保存在本机，不会上传）"
            disabled={cookieBusy}
            rows={3}
          />
          {cookieError && (
            <div className="qk-notice qk-notice-danger">
              <div className="qk-notice-left">
                <span className="qk-notice-icon">
                  <AlertIcon />
                </span>
                <span>{cookieError}</span>
              </div>
            </div>
          )}
          <div className="qk-row" style={{ justifyContent: "flex-end" }}>
            <Button
              size="sm"
              variant="primary"
              loading={cookieBusy}
              loadingText="正在验证…"
              disabled={!cookieText.trim()}
              onClick={() => void handleCookieSubmit()}
            >
              验证并登录
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

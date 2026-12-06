import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Segmented, Select, Spinner } from "@tau/ui";
import type {
  AudioPickerProps,
  AudioPickerSelection,
  PluginContext,
  SelectedAudioItem,
  SelectedVideoItem,
  VideoPickerProps,
  VideoPickerSelection,
} from "@tau/plugins";
import {
  ensureSaveFolder,
  parseShareInput,
  saveShareFilesToDrive,
  type SavedShareFile,
} from "../share-api";
import { useQuarkStore, type QuarkStore } from "../store";
import {
  formatBytes,
  formatMemberType,
  QuarkApiError,
  type QuarkFileItem,
  type QuarkMediaKind,
  type QuarkPickerQuality,
  type QuarkPlayMode,
  type QuarkQuality,
} from "../types";
import { AuthPanel } from "./AuthPanel";
import { DriveTab, type BreadcrumbItem } from "./DriveTab";
import { AlertIcon, LockIcon } from "./icons";
import { PICKER_QUALITY_OPTIONS } from "./options";
import { ShareTab, type ActiveShareContext } from "./ShareTab";

interface SharedPickerProps {
  mediaType: QuarkMediaKind;
  context: PluginContext;
  store: QuarkStore;
  multiple: boolean;
  initialUrl?: string;
  embedded?: boolean;
  openSettings: () => void;
  setLocked?: (locked: boolean) => void;
  onCancel: () => void;
  onConfirmVideo?: (selection: VideoPickerSelection) => void | Promise<void>;
  onConfirmAudio?: (selection: AudioPickerSelection) => void | Promise<void>;
}

function initialQualityFromPrefs(
  playMode: QuarkPlayMode,
  quality: QuarkQuality
): QuarkPickerQuality {
  return playMode === "original" ? "original" : quality;
}

function splitPickerQuality(value: QuarkPickerQuality): {
  playMode: QuarkPlayMode;
  quality?: QuarkQuality;
} {
  if (value === "original") return { playMode: "original" };
  return { playMode: "transcode", quality: value };
}

function QuarkPickerCore({
  mediaType,
  context,
  store,
  multiple,
  initialUrl = "",
  embedded = false,
  openSettings,
  setLocked,
  onCancel,
  onConfirmVideo,
  onConfirmAudio,
}: SharedPickerProps) {
  const snapshot = useQuarkStore(store);
  const initialIsShare = Boolean(parseShareInput(initialUrl));
  const [sourceTab, setSourceTab] = useState<"drive" | "share">(initialIsShare ? "share" : "drive");
  const [selectedMap, setSelectedMap] = useState<Map<string, QuarkFileItem>>(() => new Map());
  const [flaggedIds, setFlaggedIds] = useState<Set<string>>(() => new Set());
  const [quality, setQuality] = useState<QuarkPickerQuality>(() =>
    initialQualityFromPrefs(snapshot.prefs.playMode, snapshot.prefs.quality)
  );
  const [saveDest, setSaveDest] = useState<string>(snapshot.prefs.saveDest);
  const [drivePath, setDrivePath] = useState<readonly BreadcrumbItem[]>(() =>
    snapshot.prefs.rememberDir ? snapshot.prefs.lastFolderPath : [{ fid: "0", name: "全部文件" }]
  );
  const [activeShare, setActiveShare] = useState<ActiveShareContext | null>(null);
  const [accountPopOpen, setAccountPopOpen] = useState(false);
  const [expiredReloginOpen, setExpiredReloginOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitStep, setSubmitStep] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);

  const hydratedSyncedRef = useRef(false);
  const lastClickedFidRef = useRef<string | null>(null);
  const submitAbortRef = useRef<AbortController | null>(null);
  const savedShareRef = useRef<{ key: string; entries: readonly SavedShareFile[] } | null>(null);

  useEffect(() => {
    if (!snapshot.hydrated || hydratedSyncedRef.current) return;
    hydratedSyncedRef.current = true;
    setQuality(initialQualityFromPrefs(snapshot.prefs.playMode, snapshot.prefs.quality));
    setSaveDest(snapshot.prefs.saveDest);
    if (snapshot.prefs.rememberDir && snapshot.prefs.lastFolderPath.length) {
      setDrivePath(snapshot.prefs.lastFolderPath);
    }
  }, [snapshot.hydrated, snapshot.prefs]);

  useEffect(() => () => setLocked?.(false), [setLocked]);

  useEffect(() => {
    savedShareRef.current = null;
  }, [snapshot.sessionVersion, saveDest, sourceTab]);

  useEffect(
    () => () => {
      submitAbortRef.current?.abort();
    },
    []
  );

  const handleAuthExpired = useCallback(
    (version: number) => {
      void store.markExpired(version);
    },
    [store]
  );

  const clearSelection = useCallback(() => {
    savedShareRef.current = null;
    setSelectedMap(new Map());
    setFlaggedIds(new Set());
    setSubmitError(null);
    lastClickedFidRef.current = null;
  }, []);

  useEffect(() => {
    if (snapshot.authStatus === "signed-out") {
      clearSelection();
      setActiveShare(null);
    }
  }, [snapshot.authStatus, clearSelection]);

  const handleToggleSelect = useCallback(
    (item: QuarkFileItem, visibleMedia: readonly QuarkFileItem[], shiftKey: boolean) => {
      if (submitting || item.banned) return;
      savedShareRef.current = null;
      setSubmitError(null);
      setFlaggedIds(prev => {
        if (!prev.has(item.fid)) return prev;
        const next = new Set(prev);
        next.delete(item.fid);
        return next;
      });

      if (!multiple) {
        setSelectedMap(prev => {
          if (prev.has(item.fid)) return new Map();
          return new Map([[item.fid, item]]);
        });
        lastClickedFidRef.current = item.fid;
        return;
      }

      const anchorFid = lastClickedFidRef.current;
      lastClickedFidRef.current = item.fid;
      setSelectedMap(prev => {
        const next = new Map(prev);
        if (shiftKey && anchorFid) {
          const a = visibleMedia.findIndex(m => m.fid === anchorFid);
          const b = visibleMedia.findIndex(m => m.fid === item.fid);
          if (a >= 0 && b >= 0) {
            const start = Math.min(a, b);
            const end = Math.max(a, b);
            const shouldSelect = !prev.has(item.fid);
            for (let i = start; i <= end; i += 1) {
              const target = visibleMedia[i];
              if (!target || target.banned) continue;
              if (shouldSelect) next.set(target.fid, target);
              else next.delete(target.fid);
            }
            return next;
          }
        }
        if (next.has(item.fid)) next.delete(item.fid);
        else next.set(item.fid, item);
        return next;
      });
    },
    [multiple, submitting]
  );

  const handleToggleSelectAll = useCallback(
    (selectable: readonly QuarkFileItem[]) => {
      if (!multiple || submitting) return;
      savedShareRef.current = null;
      setSubmitError(null);
      setSelectedMap(prev => {
        const allIn = selectable.every(item => prev.has(item.fid));
        const next = new Map(prev);
        if (allIn) {
          for (const item of selectable) next.delete(item.fid);
        } else {
          for (const item of selectable) next.set(item.fid, item);
        }
        return next;
      });
    },
    [multiple, submitting]
  );

  const refreshSelection = useCallback((items: readonly QuarkFileItem[], replace = false) => {
    setSelectedMap(previous => {
      const visibleIds = new Set(items.map(item => item.fid));
      const next = new Map([...previous].filter(([fid]) => !replace || visibleIds.has(fid)));
      for (const item of items) {
        if (!next.has(item.fid)) continue;
        if (item.banned) next.delete(item.fid);
        else next.set(item.fid, item);
      }
      return next;
    });
  }, []);

  const handleSubmit = async () => {
    if (
      submitAbortRef.current ||
      submitting ||
      selectedMap.size === 0 ||
      snapshot.authStatus !== "signed-in"
    )
      return;
    const chosen = [...selectedMap.values()];
    const controller = new AbortController();
    submitAbortRef.current = controller;
    const session = store.createSession(controller.signal);
    setLocked?.(true);
    setSubmitting(true);
    setSubmitError(null);
    setFlaggedIds(new Set());

    try {
      let resolvedEntries: Array<{ fid: string; name: string; thumbnail?: string }>;
      let groupTitle: string | undefined;

      if (sourceTab === "share") {
        if (!activeShare) {
          throw new Error("请先解析分享链接后再转存添加");
        }
        const key = JSON.stringify([
          session.version,
          activeShare.info.pwdId,
          activeShare.pdirFid,
          saveDest,
          chosen.map(item => item.fid),
        ]);
        let saved = savedShareRef.current?.key === key ? savedShareRef.current.entries : undefined;
        if (!saved) {
          setSubmitStep(`正在确认转存目录「${saveDest}」…`);
          const toPdirFid = await ensureSaveFolder(
            session.fetch,
            session.cookie,
            saveDest,
            session.signal
          );
          saved = await saveShareFilesToDrive(
            session.fetch,
            session.cookie,
            {
              pwdId: activeShare.info.pwdId,
              stoken: activeShare.info.stoken,
              pdirFid: activeShare.pdirFid,
              items: chosen,
              toPdirFid,
              onProgress: setSubmitStep,
            },
            session.signal
          );
          session.assertActive();
          savedShareRef.current = { key, entries: saved };
        }
        resolvedEntries = saved.map(entry => ({
          fid: entry.savedFid,
          name: entry.name,
          ...(entry.thumbnail ? { thumbnail: entry.thumbnail } : {}),
        }));
        if (resolvedEntries.length > 1) groupTitle = activeShare.info.title;
      } else {
        setSubmitStep(`正在准备 ${chosen.length} 个文件…`);
        resolvedEntries = chosen.map(item => ({
          fid: item.fid,
          name: item.name,
          ...(item.thumbnail ? { thumbnail: item.thumbnail } : {}),
        }));
        const currentFolder = drivePath[drivePath.length - 1];
        if (resolvedEntries.length > 1 && currentFolder && currentFolder.fid !== "0") {
          groupTitle = currentFolder.name;
        }
      }

      session.assertActive();
      if (mediaType === "video" && onConfirmVideo) {
        const { playMode, quality: q } = splitPickerQuality(quality);
        const items: SelectedVideoItem[] = resolvedEntries.map(entry => ({
          title: entry.name.replace(/\.[^.]+$/, ""),
          ...(entry.thumbnail ? { cover: entry.thumbnail } : {}),
          ref: {
            fid: entry.fid,
            name: entry.name,
            playMode,
            ...(q ? { quality: q } : {}),
          },
        }));
        await onConfirmVideo({ items, ...(groupTitle ? { groupTitle } : {}) });
      } else if (mediaType === "audio" && onConfirmAudio) {
        const items: SelectedAudioItem[] = resolvedEntries.map(entry => ({
          title: entry.name.replace(/\.[^.]+$/, ""),
          ...(entry.thumbnail ? { cover: entry.thumbnail } : {}),
          author: "夸克网盘",
          ref: { fid: entry.fid, name: entry.name },
        }));
        await onConfirmAudio({ items, ...(groupTitle ? { groupTitle } : {}) });
      }
    } catch (caught) {
      if (session.signal.aborted) return;
      if (caught instanceof QuarkApiError && caught.kind === "auth") {
        handleAuthExpired(session.version);
      }
      setSubmitError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setLocked?.(false);
      if (submitAbortRef.current === controller) submitAbortRef.current = null;
      if (!controller.signal.aborted) {
        setSubmitting(false);
        setSubmitStep("");
      }
    }
  };

  if (!snapshot.hydrated) {
    return (
      <div className="qk-center" style={{ minHeight: 380 }}>
        <Spinner />
        <span style={{ fontSize: 12.5, color: "var(--tau-ink-3)" }}>正在连接夸克网盘…</span>
      </div>
    );
  }

  const mediaLabel = mediaType === "video" ? "视频" : "音频";
  const count = selectedMap.size;
  const profile = snapshot.profile;
  const displayName = profile?.nickname || "夸克用户";
  const avatarChar = displayName.slice(0, 1).toUpperCase();
  const isUnauth = snapshot.authStatus === "signed-out";
  const isExpired = snapshot.authStatus === "expired";

  const submitLabel =
    sourceTab === "share"
      ? multiple
        ? `转存并添加${count > 0 ? ` (${count})` : ""}`
        : "转存并选择"
      : multiple
        ? `添加${mediaLabel}${count > 0 ? ` (${count})` : ""}`
        : `选择${mediaLabel}`;

  return (
    <div className="qk-picker">
      <div className="qk-picker-top">
        <Segmented
          label="夸克网盘来源模式"
          size="sm"
          value={sourceTab}
          disabled={submitting || isUnauth || isExpired}
          onValueChange={next => {
            setSourceTab(next);
            setActiveShare(null);
            clearSelection();
            setAccountPopOpen(false);
          }}
        >
          <Segmented.Item value="drive" label="我的网盘" />
          <Segmented.Item value="share" label="分享链接" />
        </Segmented>

        {isUnauth ? (
          <span className="qk-badge qk-badge-warn">
            <span className="qk-dot" />
            未登录
          </span>
        ) : isExpired ? (
          <span className="qk-badge qk-badge-danger">
            <span className="qk-dot" />
            {displayName} · 登录失效
          </span>
        ) : (
          <button
            type="button"
            className="qk-account-pill"
            disabled={submitting}
            onClick={() => setAccountPopOpen(prev => !prev)}
          >
            <span className="qk-mini-avatar">
              {profile?.avatarUri ? (
                <img src={profile.avatarUri} alt={displayName} referrerPolicy="no-referrer" />
              ) : (
                avatarChar
              )}
            </span>
            <span>{displayName}</span>
            <span className="qk-dot" style={{ color: "var(--tau-ok)" }} />
          </button>
        )}

        {accountPopOpen && !isUnauth && !isExpired && (
          <div className="qk-account-pop">
            <div className="qk-between">
              <strong style={{ fontSize: 13 }}>{displayName}</strong>
              {profile && (
                <span className="qk-badge qk-badge-ok">{formatMemberType(profile.memberType)}</span>
              )}
            </div>
            {profile && profile.totalCapacity > 0 && (
              <div className="qk-meta" style={{ marginTop: 0 }}>
                容量：{formatBytes(profile.useCapacity)} / {formatBytes(profile.totalCapacity)}
              </div>
            )}
            <div className="qk-row">
              <Button
                size="sm"
                variant="secondary"
                block
                onClick={() => {
                  setAccountPopOpen(false);
                  openSettings();
                }}
              >
                插件设置
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setAccountPopOpen(false)}>
                关闭
              </Button>
            </div>
          </div>
        )}
      </div>

      {isUnauth ? (
        <div className="qk-list" style={{ justifyContent: "center", padding: "18px 8px" }}>
          <AuthPanel
            context={context}
            store={store}
            badgeText="登录后自动进入列表"
            title="连接夸克网盘账号"
            description="使用手机夸克 App 扫描二维码即可浏览网盘与分享链接中的视频和音频，无需离开当前选片弹窗。"
            onOpenSettings={openSettings}
          />
        </div>
      ) : (
        <>
          {isExpired && (
            <div className="qk-banner-wrap">
              <div className="qk-notice qk-notice-warn">
                <div className="qk-notice-left">
                  <span className="qk-notice-icon">
                    <AlertIcon />
                  </span>
                  <span>
                    夸克网盘登录已过期，重新登录后即可继续浏览「
                    {drivePath.map(c => c.name).join(" / ")}」。
                  </span>
                </div>
                <div className="qk-row" style={{ flexShrink: 0 }}>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => setExpiredReloginOpen(prev => !prev)}
                  >
                    {expiredReloginOpen ? "收起扫码" : "原地扫码重登"}
                  </Button>
                  <Button size="sm" variant="secondary" onClick={openSettings}>
                    前往设置
                  </Button>
                </div>
              </div>
            </div>
          )}

          {submitError && (
            <div className="qk-banner-wrap">
              <div className="qk-notice qk-notice-danger">
                <div className="qk-notice-left">
                  <span className="qk-notice-icon">
                    <AlertIcon />
                  </span>
                  <span>{submitError}</span>
                </div>
              </div>
            </div>
          )}

          {isExpired && expiredReloginOpen && (
            <div className="qk-list" style={{ justifyContent: "center", padding: "16px 8px" }}>
              <AuthPanel
                context={context}
                store={store}
                badgeText="重登后自动刷新当前目录"
                title="重新扫码恢复登录"
                description={`重新验证通过后，将直接回到「${drivePath.map(c => c.name).join(" / ")}」并继续选片。`}
                onSuccess={() => setExpiredReloginOpen(false)}
              />
            </div>
          )}
          <div style={{ display: isExpired && expiredReloginOpen ? "none" : "contents" }}>
            {sourceTab === "drive" ? (
              <DriveTab
                store={store}
                mediaType={mediaType}
                multiple={multiple}
                locked={submitting || isExpired}
                paused={isExpired}
                sessionVersion={snapshot.sessionVersion}
                initialPath={drivePath}
                selectedMap={selectedMap}
                flaggedIds={flaggedIds}
                onPathChange={setDrivePath}
                onToggleSelect={handleToggleSelect}
                onToggleSelectAll={handleToggleSelectAll}
                onAuthExpired={handleAuthExpired}
              />
            ) : (
              <ShareTab
                store={store}
                mediaType={mediaType}
                multiple={multiple}
                locked={submitting || isExpired}
                paused={isExpired}
                sessionVersion={snapshot.sessionVersion}
                initialUrl={initialUrl}
                saveDest={saveDest}
                selectedMap={selectedMap}
                flaggedIds={flaggedIds}
                onSaveDestChange={dest => {
                  setSaveDest(dest);
                  void store.updatePrefs({ saveDest: dest }).catch(() => undefined);
                }}
                onActiveShareChange={setActiveShare}
                onClearSelection={clearSelection}
                onRefreshSelection={refreshSelection}
                onToggleSelect={handleToggleSelect}
                onAuthExpired={handleAuthExpired}
              />
            )}
          </div>
        </>
      )}

      {submitting && (
        <div className="qk-locked-bar">
          <div className="qk-row">
            <Spinner />
            <span>{submitStep || "正在处理所选文件…"}</span>
          </div>
          <span className="qk-row" style={{ gap: 4, fontSize: 11.5 }}>
            <LockIcon />
            处理期间已锁定关闭
          </span>
        </div>
      )}

      <div className="qk-footer">
        <div className="qk-row">
          {mediaType === "video" ? (
            <>
              <span style={{ fontSize: 12, color: "var(--tau-ink-3)" }}>画质</span>
              <Select
                aria-label="视频画质"
                size="sm"
                className="qk-select-quality"
                value={quality}
                options={PICKER_QUALITY_OPTIONS}
                disabled={submitting || isUnauth || isExpired}
                onValueChange={setQuality}
              />
            </>
          ) : (
            <span className="qk-summary">
              {count > 0 ? (
                <>
                  已选 <strong>{count}</strong> 个音频
                </>
              ) : multiple ? (
                "支持 Shift 连续多选"
              ) : (
                "请选择 1 个音频"
              )}
            </span>
          )}
        </div>

        <div className="qk-row">
          {count > 0 && mediaType === "video" && (
            <span className="qk-summary">
              已选 <strong>{count}</strong>
            </span>
          )}
          {count > 0 && (
            <Button size="sm" variant="ghost" disabled={submitting} onClick={clearSelection}>
              清空
            </Button>
          )}
          {!embedded && (
            <Button size="sm" variant="secondary" disabled={submitting} onClick={onCancel}>
              取消
            </Button>
          )}
          <Button
            size="sm"
            variant="primary"
            loading={submitting}
            loadingText={sourceTab === "share" ? "转存中…" : "添加中…"}
            disabled={
              count === 0 || isUnauth || isExpired || (sourceTab === "share" && !activeShare)
            }
            onClick={() => void handleSubmit()}
          >
            {submitLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function createQuarkVideoPicker(store: QuarkStore) {
  return function QuarkVideoPicker(props: VideoPickerProps) {
    return (
      <QuarkPickerCore
        mediaType="video"
        context={props.context}
        store={store}
        multiple={props.multiple}
        initialUrl={props.initialUrl}
        embedded={props.embedded}
        openSettings={props.openSettings}
        setLocked={props.setLocked}
        onCancel={props.onCancel}
        onConfirmVideo={props.onConfirm}
      />
    );
  };
}

export function createQuarkAudioPicker(store: QuarkStore) {
  return function QuarkAudioPicker(props: AudioPickerProps) {
    return (
      <QuarkPickerCore
        mediaType="audio"
        context={props.context}
        store={store}
        multiple={props.multiple}
        initialUrl={props.initialUrl}
        embedded={props.embedded}
        openSettings={props.openSettings}
        setLocked={props.setLocked}
        onCancel={props.onCancel}
        onConfirmAudio={props.onConfirm}
      />
    );
  };
}

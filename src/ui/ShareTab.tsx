import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Input, Select, Spinner } from "@tau/ui";
import { listShareFiles, parseShareInput, resolveShareToken } from "../share-api";
import type { QuarkStore } from "../store";
import {
  QuarkApiError,
  type QuarkFileItem,
  type QuarkMediaKind,
  type QuarkShareInfo,
} from "../types";
import type { BreadcrumbItem } from "./DriveTab";
import { FileRow, SkeletonRows } from "./FileRows";
import { AlertIcon, FolderIcon, LinkIcon } from "./icons";
import { SAVE_DEST_OPTIONS } from "./options";

export interface ActiveShareContext {
  info: QuarkShareInfo;
  pdirFid: string;
}

export interface ShareTabProps {
  store: QuarkStore;
  paused: boolean;
  sessionVersion: number;
  mediaType: QuarkMediaKind;
  multiple: boolean;
  locked: boolean;
  initialUrl?: string;
  saveDest: string;
  selectedMap: ReadonlyMap<string, QuarkFileItem>;
  flaggedIds: ReadonlySet<string>;
  onSaveDestChange: (dest: string) => void;
  onActiveShareChange: (ctx: ActiveShareContext | null) => void;
  onClearSelection: () => void;
  onToggleSelect: (
    item: QuarkFileItem,
    visibleMedia: readonly QuarkFileItem[],
    shiftKey: boolean
  ) => void;
  onAuthExpired: (version: number) => void;
  onRefreshSelection: (items: readonly QuarkFileItem[], replace?: boolean) => void;
}

export function ShareTab({
  store,
  paused,
  sessionVersion,
  mediaType,
  multiple,
  locked,
  initialUrl = "",
  saveDest,
  selectedMap,
  flaggedIds,
  onSaveDestChange,
  onActiveShareChange,
  onClearSelection,
  onToggleSelect,
  onAuthExpired,
  onRefreshSelection,
}: ShareTabProps) {
  const [rawInput, setRawInput] = useState(initialUrl);
  const [needCodePwdId, setNeedCodePwdId] = useState<string | null>(null);
  const [passcodeInput, setPasscodeInput] = useState("");
  const [shareInfo, setShareInfo] = useState<QuarkShareInfo | null>(null);
  const [sharePath, setSharePath] = useState<readonly BreadcrumbItem[]>([]);
  const [items, setItems] = useState<readonly QuarkFileItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [otherFileCount, setOtherFileCount] = useState(0);
  const [parsing, setParsing] = useState(false);
  const [loadingList, setLoadingList] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);

  const parseAbortRef = useRef<AbortController | null>(null);
  const listAbortRef = useRef<AbortController | null>(null);
  const lastLinkRef = useRef<{ pwdId: string; passcode: string } | null>(null);
  const sharePathRef = useRef(sharePath);
  sharePathRef.current = sharePath;
  const pageRef = useRef(page);
  pageRef.current = page;
  const mediaLabel = mediaType === "video" ? "视频" : "音频";
  const currentPdirFid = sharePath[sharePath.length - 1]?.fid ?? "0";

  const loadSharePage = useCallback(
    async (
      info: QuarkShareInfo,
      pdirFid: string,
      targetPage: number,
      append: boolean,
      publish = true
    ) => {
      if (paused) return;
      listAbortRef.current?.abort();
      const controller = new AbortController();
      listAbortRef.current = controller;
      const session = store.createSession(controller.signal);
      if (append) {
        setLoadingMore(true);
        setLoadMoreError(null);
      } else {
        setItems([]);
        setHasMore(false);
        setLoadingList(true);
        setError(null);
        setLoadMoreError(null);
        onActiveShareChange(null);
      }
      try {
        const res = await listShareFiles(
          session.fetch,
          session.cookie,
          {
            pwdId: info.pwdId,
            stoken: info.stoken,
            pdirFid,
            page: targetPage,
            size: 50,
            mediaType,
          },
          session.signal
        );
        session.assertActive();
        setItems(prev => (append ? [...prev, ...res.items] : res.items));
        setPage(res.page);
        setHasMore(res.hasMore);
        setOtherFileCount(prev => (append ? prev + res.otherFileCount : res.otherFileCount));
        onRefreshSelection(res.items);
        if (publish) {
          onActiveShareChange({ info, pdirFid });
        }
        return res;
      } catch (caught) {
        if (session.signal.aborted) return;
        if (caught instanceof QuarkApiError && caught.kind === "auth") {
          onAuthExpired(session.version);
          return;
        }
        const msg = caught instanceof Error ? caught.message : String(caught);
        if (append) setLoadMoreError(msg);
        else setError(msg);
      } finally {
        if (listAbortRef.current === controller) listAbortRef.current = null;
        if (!session.signal.aborted) {
          setLoadingList(false);
          setLoadingMore(false);
        }
      }
    },
    [paused, mediaType, store, onAuthExpired, onActiveShareChange, onRefreshSelection]
  );

  const resolveLink = useCallback(
    async (
      pwdId: string,
      code: string,
      restorePath?: readonly BreadcrumbItem[],
      restorePages = 1
    ) => {
      if (paused) return;
      parseAbortRef.current?.abort();
      listAbortRef.current?.abort();
      const controller = new AbortController();
      parseAbortRef.current = controller;
      const session = store.createSession(controller.signal);
      lastLinkRef.current = { pwdId, passcode: code };
      setParsing(true);
      setError(null);
      onActiveShareChange(null);
      if (!restorePath) onClearSelection();
      try {
        const info = await resolveShareToken(
          session.fetch,
          session.cookie,
          pwdId,
          code,
          session.signal
        );
        session.assertActive();
        const nextPath = restorePath?.length
          ? restorePath
          : [{ fid: info.rootFid, name: info.title }];
        setNeedCodePwdId(null);
        setShareInfo(info);
        setSharePath(nextPath);
        const pdirFid = nextPath[nextPath.length - 1].fid;
        const restoredItems: QuarkFileItem[] = [];
        for (let targetPage = 1; targetPage <= restorePages; targetPage += 1) {
          const result = await loadSharePage(info, pdirFid, targetPage, targetPage > 1, false);
          session.assertActive();
          if (!result) return;
          restoredItems.push(...result.items);
          if (!result.hasMore) break;
        }
        onRefreshSelection(restoredItems, true);
        onActiveShareChange({ info, pdirFid });
      } catch (caught) {
        if (session.signal.aborted) return;
        if (caught instanceof QuarkApiError) {
          if (caught.kind === "auth") {
            onAuthExpired(session.version);
            return;
          }
          if (caught.kind === "passcode_required" || caught.kind === "passcode_invalid") {
            setNeedCodePwdId(pwdId);
            setShareInfo(null);
            setError(caught.kind === "passcode_invalid" ? caught.message : null);
            return;
          }
        }
        setShareInfo(null);
        setError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        if (parseAbortRef.current === controller) parseAbortRef.current = null;
        if (!session.signal.aborted) setParsing(false);
      }
    },
    [
      paused,
      store,
      loadSharePage,
      onActiveShareChange,
      onClearSelection,
      onAuthExpired,
      onRefreshSelection,
    ]
  );

  const handleParseInput = useCallback(() => {
    const parsed = parseShareInput(rawInput);
    if (!parsed) {
      parseAbortRef.current?.abort();
      listAbortRef.current?.abort();
      setParsing(false);
      setLoadingList(false);
      setShareInfo(null);
      setNeedCodePwdId(null);
      lastLinkRef.current = null;
      onClearSelection();
      onActiveShareChange(null);
      setError("未能识别有效的夸克分享链接，请粘贴包含 pan.quark.cn/s/... 的链接或分享口令。");
      return;
    }
    setPasscodeInput(parsed.passcode);
    void resolveLink(parsed.pwdId, parsed.passcode);
  }, [rawInput, resolveLink, onActiveShareChange, onClearSelection]);

  const initialParsedRef = useRef(false);
  useEffect(() => {
    if (initialParsedRef.current || !initialUrl || paused) return;
    const parsed = parseShareInput(initialUrl);
    if (!parsed) return;
    initialParsedRef.current = true;
    setPasscodeInput(parsed.passcode);
    void resolveLink(parsed.pwdId, parsed.passcode);
  }, [initialUrl, paused, resolveLink]);

  const resolveRef = useRef(resolveLink);
  resolveRef.current = resolveLink;
  const lastSessionRef = useRef({ paused, version: sessionVersion });
  useEffect(() => {
    const previous = lastSessionRef.current;
    lastSessionRef.current = { paused, version: sessionVersion };
    if (paused) {
      parseAbortRef.current?.abort();
      listAbortRef.current?.abort();
      onActiveShareChange(null);
      setParsing(false);
      setLoadingList(false);
      setLoadingMore(false);
    } else if ((previous.paused || previous.version !== sessionVersion) && lastLinkRef.current) {
      const link = lastLinkRef.current;
      void resolveRef.current(link.pwdId, link.passcode, sharePathRef.current, pageRef.current);
    }
  }, [paused, sessionVersion, onActiveShareChange]);

  useEffect(
    () => () => {
      parseAbortRef.current?.abort();
      listAbortRef.current?.abort();
    },
    []
  );

  const navigateSharePath = (next: readonly BreadcrumbItem[]) => {
    if (!shareInfo || locked) return;
    const last = next[next.length - 1];
    setSharePath(next);
    onClearSelection();
    void loadSharePage(shareInfo, last.fid, 1, false);
  };

  const mediaItems = useMemo(() => items.filter(item => !item.isDir), [items]);

  const renderListBody = () => {
    if (parsing || loadingList) return <SkeletonRows count={4} />;

    if (!shareInfo) {
      return (
        <div className="qk-center">
          <div className="qk-state-icon">
            <LinkIcon size={18} />
          </div>
          <div className="qk-state-title">粘贴夸克网盘分享链接</div>
          <p className="qk-state-desc">
            支持直接粘贴整段分享口令（自动识别链接与提取码）。选中{mediaLabel}
            后将先转存到你的网盘，再添加到笔记。
          </p>
        </div>
      );
    }

    if (items.length === 0) {
      const hasOther = otherFileCount > 0;
      return (
        <div className="qk-center">
          <div className="qk-state-icon">
            <FolderIcon size={18} />
          </div>
          <div className="qk-state-title">
            {hasOther ? `该目录没有可用${mediaLabel}` : "该分享目录为空"}
          </div>
          <p className="qk-state-desc">
            {hasOther
              ? `目录内有 ${otherFileCount} 个其他类型文件，已按当前「${mediaLabel}来源」自动过滤。`
              : "未在此分享目录中找到文件。"}
          </p>
          {sharePath.length > 1 && (
            <div className="qk-state-actions">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => navigateSharePath(sharePath.slice(0, -1))}
              >
                返回上一级
              </Button>
            </div>
          )}
        </div>
      );
    }

    return (
      <>
        {items.map(item => (
          <FileRow
            key={item.fid}
            item={item}
            mediaType={mediaType}
            multiple={multiple}
            selected={selectedMap.has(item.fid)}
            flagged={flaggedIds.has(item.fid)}
            disabled={locked}
            onEnterFolder={folder =>
              navigateSharePath([...sharePath, { fid: folder.fid, name: folder.name }])
            }
            onToggleSelect={(target, shift) => onToggleSelect(target, mediaItems, shift)}
          />
        ))}
      </>
    );
  };

  return (
    <>
      <div className="qk-share-head">
        <div className="qk-row">
          <div className="qk-tools-search">
            <Input
              size="sm"
              value={rawInput}
              onChange={e => {
                setRawInput(e.target.value);
                setError(null);
              }}
              onKeyDown={e => {
                if (e.key === "Enter" && !locked && !parsing) handleParseInput();
              }}
              placeholder="粘贴 pan.quark.cn/s/... 链接或整段分享口令"
              disabled={locked || parsing}
            />
          </div>
          <Button
            size="sm"
            variant="primary"
            loading={parsing}
            loadingText="解析中…"
            disabled={locked || !rawInput.trim()}
            onClick={handleParseInput}
          >
            解析链接
          </Button>
        </div>

        {needCodePwdId && (
          <div className="qk-row">
            <div style={{ width: 170 }}>
              <Input
                size="sm"
                value={passcodeInput}
                onChange={e => {
                  setPasscodeInput(e.target.value);
                  setError(null);
                }}
                onKeyDown={e => {
                  if (e.key === "Enter" && passcodeInput.trim()) {
                    void resolveLink(needCodePwdId, passcodeInput.trim());
                  }
                }}
                placeholder="输入 4 位提取码"
                disabled={locked || parsing}
              />
            </div>
            <Button
              size="sm"
              variant="secondary"
              disabled={locked || parsing || !passcodeInput.trim()}
              onClick={() => void resolveLink(needCodePwdId, passcodeInput.trim())}
            >
              验证提取码
            </Button>
          </div>
        )}

        {error && (
          <div className="qk-notice qk-notice-danger">
            <div className="qk-notice-left">
              <span className="qk-notice-icon">
                <AlertIcon />
              </span>
              <span>{error}</span>
            </div>
          </div>
        )}

        {shareInfo && (
          <div className="qk-share-dest">
            <div className="qk-crumbs" style={{ flex: 1 }}>
              {sharePath.map((crumb, idx) => {
                const isLast = idx === sharePath.length - 1;
                return (
                  <span key={crumb.fid} className="qk-row" style={{ gap: 2 }}>
                    {idx > 0 && <span className="qk-crumb-sep">/</span>}
                    {isLast ? (
                      <span className="qk-crumb-btn qk-crumb-current">{crumb.name}</span>
                    ) : (
                      <button
                        type="button"
                        className="qk-crumb-btn"
                        disabled={locked}
                        onClick={() => navigateSharePath(sharePath.slice(0, idx + 1))}
                      >
                        {crumb.name}
                      </button>
                    )}
                  </span>
                );
              })}
            </div>
            <div className="qk-row" style={{ gap: 6 }}>
              <span style={{ color: "var(--tau-ink-3)" }}>转存至</span>
              <Select
                aria-label="转存目标目录"
                size="sm"
                className="qk-select-dest"
                value={saveDest}
                options={SAVE_DEST_OPTIONS}
                disabled={locked}
                onValueChange={onSaveDestChange}
              />
            </div>
          </div>
        )}
      </div>

      <div className="qk-list" style={{ height: shareInfo ? 300 : 326 }}>
        {renderListBody()}
        {!parsing && !loadingList && shareInfo && (
          <>
            {hasMore && (
              <div className={`qk-load-more${loadMoreError ? " qk-load-more-err" : ""}`}>
                {loadingMore ? (
                  <>
                    <Spinner />
                    <span>正在加载更多分享文件…</span>
                  </>
                ) : loadMoreError ? (
                  <>
                    <AlertIcon size={14} />
                    <span>加载下一页失败</span>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void loadSharePage(shareInfo, currentPdirFid, page + 1, true)}
                    >
                      重试
                    </Button>
                  </>
                ) : (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={locked}
                    onClick={() => void loadSharePage(shareInfo, currentPdirFid, page + 1, true)}
                  >
                    加载更多
                  </Button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}

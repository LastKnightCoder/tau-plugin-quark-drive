import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Input, Select, Spinner } from "@tau/ui";
import { listFolder, searchFiles } from "../api";
import type { QuarkStore } from "../store";
import { QuarkApiError, type QuarkFileItem, type QuarkMediaKind, type QuarkSortBy } from "../types";
import { FileRow, SkeletonRows } from "./FileRows";
import { AlertIcon, FolderIcon, RefreshIcon, SearchIcon } from "./icons";
import { SORT_OPTIONS } from "./options";

export interface BreadcrumbItem {
  fid: string;
  name: string;
}

export interface DriveTabProps {
  store: QuarkStore;
  mediaType: QuarkMediaKind;
  multiple: boolean;
  locked: boolean;
  paused?: boolean;
  sessionVersion?: number;
  initialPath: readonly BreadcrumbItem[];
  selectedMap: ReadonlyMap<string, QuarkFileItem>;
  flaggedIds: ReadonlySet<string>;
  onPathChange: (path: readonly BreadcrumbItem[]) => void;
  onToggleSelect: (
    item: QuarkFileItem,
    visibleMedia: readonly QuarkFileItem[],
    shiftKey: boolean
  ) => void;
  onToggleSelectAll: (selectable: readonly QuarkFileItem[]) => void;
  onAuthExpired: (version: number) => void;
}

export function DriveTab({
  store,
  mediaType,
  multiple,
  locked,
  paused = false,
  sessionVersion = 0,
  initialPath,
  selectedMap,
  flaggedIds,
  onPathChange,
  onToggleSelect,
  onToggleSelectAll,
  onAuthExpired,
}: DriveTabProps) {
  const [path, setPath] = useState<readonly BreadcrumbItem[]>(initialPath);
  const [searchDraft, setSearchDraft] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  const [sortBy, setSortBy] = useState<QuarkSortBy>("updated");
  const [items, setItems] = useState<readonly QuarkFileItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [otherFileCount, setOtherFileCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<{
    kind: "rate_limit" | "network" | "api";
    text: string;
  } | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const currentFolder = path[path.length - 1] ?? { fid: "0", name: "全部文件" };
  const mediaLabel = mediaType === "video" ? "视频" : "音频";

  const fetchPage = useCallback(
    async (targetPage: number, append: boolean) => {
      if (paused) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const session = store.createSession(controller.signal);

      if (append) {
        setLoadingMore(true);
        setLoadMoreError(null);
      } else {
        setLoading(true);
        setError(null);
        setLoadMoreError(null);
      }

      try {
        const result = activeQuery
          ? await searchFiles(
              session.fetch,
              session.cookie,
              { query: activeQuery, page: targetPage, size: 50, sortBy, mediaType },
              session.signal
            )
          : await listFolder(
              session.fetch,
              session.cookie,
              { pdirFid: currentFolder.fid, page: targetPage, size: 50, sortBy, mediaType },
              session.signal
            );

        if (session.signal.aborted) return;
        setItems(prev => (append ? [...prev, ...result.items] : result.items));
        setPage(result.page);
        setHasMore(result.hasMore);
        setOtherFileCount(prev => (append ? prev + result.otherFileCount : result.otherFileCount));
      } catch (caught) {
        if (session.signal.aborted) return;
        if (caught instanceof QuarkApiError && caught.kind === "auth") {
          onAuthExpired(session.version);
          return;
        }
        const message = caught instanceof Error ? caught.message : String(caught);
        if (append) {
          setLoadMoreError(message);
        } else {
          const kind =
            caught instanceof QuarkApiError &&
            (caught.kind === "rate_limit" || caught.kind === "network")
              ? caught.kind
              : "api";
          setError({ kind, text: message });
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        if (!controller.signal.aborted) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [paused, activeQuery, currentFolder.fid, sortBy, mediaType, store, onAuthExpired]
  );

  useEffect(() => {
    void fetchPage(1, false);
    return () => {
      abortRef.current?.abort();
    };
  }, [fetchPage, sessionVersion]);

  // 输入防抖自动搜索，回车立即触发
  useEffect(() => {
    const trimmed = searchDraft.trim();
    if (trimmed === activeQuery) return;
    const timer = setTimeout(() => setActiveQuery(trimmed), 320);
    return () => clearTimeout(timer);
  }, [searchDraft, activeQuery]);

  const navigatePath = (next: readonly BreadcrumbItem[]) => {
    setPath(next);
    onPathChange(next);
    store.rememberFolder(next);
  };

  const enterFolder = (folder: QuarkFileItem) => {
    if (locked) return;
    navigatePath([...path, { fid: folder.fid, name: folder.name }]);
  };

  const mediaItems = useMemo(() => items.filter(item => !item.isDir), [items]);
  const selectableMedia = useMemo(() => mediaItems.filter(item => !item.banned), [mediaItems]);
  const allSelected =
    selectableMedia.length > 0 && selectableMedia.every(item => selectedMap.has(item.fid));

  const renderListContent = () => {
    if (loading) return <SkeletonRows count={5} />;

    if (error) {
      return (
        <div className="qk-center">
          <div
            className={`qk-state-icon ${error.kind === "rate_limit" ? "qk-state-icon-warn" : "qk-state-icon-danger"}`}
          >
            <AlertIcon size={18} />
          </div>
          <div className="qk-state-title">
            {error.kind === "rate_limit" ? "请求过于频繁，请稍后再试" : "无法加载目录内容"}
          </div>
          <p className="qk-state-desc">{error.text}</p>
          <div className="qk-state-actions">
            <Button size="sm" variant="primary" onClick={() => void fetchPage(1, false)}>
              重新加载
            </Button>
          </div>
        </div>
      );
    }

    if (items.length === 0) {
      if (activeQuery) {
        return (
          <div className="qk-center">
            <div className="qk-state-icon">
              <SearchIcon size={18} />
            </div>
            <div className="qk-state-title">没有找到匹配的{mediaLabel}</div>
            <p className="qk-state-desc">
              未在夸克网盘中找到包含“{activeQuery}”的{mediaLabel}文件。
            </p>
            <div className="qk-state-actions">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setSearchDraft("");
                  setActiveQuery("");
                }}
              >
                清空关键词
              </Button>
            </div>
          </div>
        );
      }

      const hasOtherFiles = otherFileCount > 0;
      return (
        <div className="qk-center">
          <div className="qk-state-icon">
            <FolderIcon size={18} />
          </div>
          <div className="qk-state-title">
            {hasOtherFiles ? `当前文件夹没有可用${mediaLabel}` : "此文件夹为空"}
          </div>
          <p className="qk-state-desc">
            {hasOtherFiles
              ? `目录内有 ${otherFileCount} 个其他类型文件，已按当前「${mediaLabel}来源」自动过滤。`
              : "这里还没有上传任何文件，可以返回上一级浏览其他目录。"}
          </p>
          <div className="qk-state-actions">
            {path.length > 1 && (
              <Button size="sm" variant="secondary" onClick={() => navigatePath(path.slice(0, -1))}>
                返回上一级
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => void fetchPage(1, false)}>
              刷新
            </Button>
          </div>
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
            onEnterFolder={enterFolder}
            onToggleSelect={(target, shift) => onToggleSelect(target, mediaItems, shift)}
          />
        ))}
      </>
    );
  };

  return (
    <>
      <div className="qk-tools">
        <div className="qk-tools-search">
          <Input
            size="sm"
            value={searchDraft}
            onChange={e => setSearchDraft(e.target.value)}
            onKeyDown={e => {
              if (e.key === "Enter") setActiveQuery(searchDraft.trim());
            }}
            placeholder={`搜索网盘中的${mediaLabel}文件名…`}
            disabled={locked}
          />
        </div>
        <Select
          aria-label="排序方式"
          size="sm"
          className="qk-select-sm"
          value={sortBy}
          options={SORT_OPTIONS}
          disabled={locked}
          onValueChange={setSortBy}
        />
      </div>

      <div className="qk-crumb-bar">
        <div className="qk-crumbs">
          {activeQuery ? (
            <span className="qk-crumb-btn qk-crumb-current">全盘搜索：“{activeQuery}”</span>
          ) : (
            path.map((crumb, idx) => {
              const isLast = idx === path.length - 1;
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
                      onClick={() => navigatePath(path.slice(0, idx + 1))}
                    >
                      {crumb.name}
                    </button>
                  )}
                </span>
              );
            })
          )}
        </div>

        <div className="qk-row" style={{ gap: 4 }}>
          {activeQuery && (
            <Button
              size="sm"
              variant="ghost"
              disabled={locked}
              onClick={() => {
                setSearchDraft("");
                setActiveQuery("");
              }}
            >
              清空搜索
            </Button>
          )}
          {multiple && selectableMedia.length > 0 && !loading && (
            <Button
              size="sm"
              variant="ghost"
              disabled={locked}
              onClick={() => onToggleSelectAll(selectableMedia)}
            >
              {allSelected ? "取消全选" : "全选本页"}
            </Button>
          )}
          <button
            type="button"
            className="qk-icon-btn"
            title="刷新目录"
            disabled={locked || loading}
            onClick={() => void fetchPage(1, false)}
          >
            <RefreshIcon />
          </button>
        </div>
      </div>

      <div className="qk-list">
        {renderListContent()}
        {!loading && !error && (
          <>
            {hasMore && (
              <div className={`qk-load-more${loadMoreError ? " qk-load-more-err" : ""}`}>
                {loadingMore ? (
                  <>
                    <Spinner />
                    <span>正在加载更多文件…</span>
                  </>
                ) : loadMoreError ? (
                  <>
                    <AlertIcon size={14} />
                    <span>加载下一页失败，已选项已保留</span>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void fetchPage(page + 1, true)}
                    >
                      重试
                    </Button>
                  </>
                ) : (
                  <>
                    <span>当前目录还有更多文件</span>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={locked}
                      onClick={() => void fetchPage(page + 1, true)}
                    >
                      加载更多
                    </Button>
                  </>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}

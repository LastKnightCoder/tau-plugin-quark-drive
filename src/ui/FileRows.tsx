import {
  formatBytes,
  formatDate,
  formatDuration,
  type QuarkFileItem,
  type QuarkMediaKind,
} from "../types";
import {
  AlertIcon,
  AudioIcon,
  BanIcon,
  CheckIcon,
  ChevronRightIcon,
  FolderIcon,
  VideoIcon,
} from "./icons";

export function SkeletonRows({ count = 5 }: { count?: number }) {
  return (
    <>
      {Array.from({ length: count }).map((_, idx) => (
        <div key={idx} className="qk-skel-row">
          <div className="qk-skel" style={{ width: 30, height: 30, borderRadius: 7 }} />
          <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 6 }}>
            <div className="qk-skel" style={{ height: 13, width: `${54 + ((idx * 11) % 30)}%` }} />
            <div className="qk-skel" style={{ height: 10, width: "28%" }} />
          </div>
          <div className="qk-skel" style={{ width: 58, height: 11 }} />
          <div className="qk-skel" style={{ width: 16, height: 16, borderRadius: 4 }} />
        </div>
      ))}
    </>
  );
}

export interface FileRowProps {
  item: QuarkFileItem;
  mediaType: QuarkMediaKind;
  multiple: boolean;
  selected: boolean;
  flagged?: boolean;
  disabled?: boolean;
  onEnterFolder?: (item: QuarkFileItem) => void;
  onToggleSelect?: (item: QuarkFileItem, shiftKey: boolean) => void;
}

export function FileRow({
  item,
  mediaType,
  multiple,
  selected,
  flagged = false,
  disabled = false,
  onEnterFolder,
  onToggleSelect,
}: FileRowProps) {
  if (item.isDir) {
    return (
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        className={`qk-file-row${disabled ? " qk-disabled" : ""}`}
        onClick={() => !disabled && onEnterFolder?.(item)}
        onKeyDown={e => {
          if (!disabled && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            onEnterFolder?.(item);
          }
        }}
      >
        <div className="qk-thumb qk-thumb-folder">
          <FolderIcon />
        </div>
        <div className="qk-file-main">
          <div className="qk-file-name" title={item.name}>
            {item.name}
          </div>
          <div className="qk-file-meta">
            <span>文件夹</span>
          </div>
        </div>
        <div className="qk-file-right">
          {item.updatedAt > 0 && <span>{formatDate(item.updatedAt)}</span>}
          <span className="qk-end-slot">
            <ChevronRightIcon />
          </span>
        </div>
      </div>
    );
  }

  const rowDisabled = disabled || item.banned;
  const thumbClass = item.banned || flagged
    ? "qk-thumb qk-thumb-banned"
    : mediaType === "audio"
      ? "qk-thumb qk-thumb-audio"
      : "qk-thumb";

  const durationText = formatDuration(item.durationSec);
  const sizeText = item.size > 0 ? formatBytes(item.size) : "";
  const dateText = item.updatedAt > 0 ? formatDate(item.updatedAt) : "";

  return (
    <div
      role={multiple ? "checkbox" : "radio"}
      aria-checked={selected}
      aria-disabled={rowDisabled || undefined}
      tabIndex={rowDisabled ? -1 : 0}
      className={`qk-file-row${flagged ? " qk-flagged" : selected ? " qk-selected" : ""}${rowDisabled ? " qk-disabled" : ""}`}
      onClick={e => {
        if (!rowDisabled) onToggleSelect?.(item, e.shiftKey);
      }}
      onKeyDown={e => {
        if (!rowDisabled && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onToggleSelect?.(item, e.shiftKey);
        }
      }}
    >
      <div className={thumbClass}>
        {flagged ? (
          <AlertIcon />
        ) : item.banned ? (
          <BanIcon />
        ) : mediaType === "audio" ? (
          <AudioIcon />
        ) : (
          <VideoIcon />
        )}
      </div>

      <div className="qk-file-main">
        <div className="qk-file-name" title={item.name}>
          {item.name}
        </div>
        <div className="qk-file-meta">
          {item.banned ? (
            <span style={{ color: "var(--tau-danger)" }}>
              {item.bannedReason || "文件暂不可用"}
            </span>
          ) : (
            <>
              {durationText && <span>{durationText}</span>}
              {sizeText && <span>{sizeText}</span>}
              {item.pathHint && <span>· {item.pathHint}</span>}
              {flagged && <span style={{ color: "var(--tau-danger)" }}>· 该文件提交受限</span>}
            </>
          )}
        </div>
      </div>

      <div className="qk-file-right">
        {flagged && <span className="qk-badge qk-badge-danger">异常项</span>}
        {item.banned ? (
          <span className="qk-badge qk-badge-danger">不可选</span>
        ) : (
          <>
            {dateText && <span>{dateText}</span>}
            <span className="qk-end-slot">
              <span
                className={`qk-check${multiple ? "" : " qk-check-radio"}${selected ? " qk-check-on" : ""}`}
              >
                {selected && <CheckIcon />}
              </span>
            </span>
          </>
        )}
      </div>
    </div>
  );
}

export type QuarkMediaKind = "video" | "audio";
export type QuarkPlayMode = "transcode" | "original";
export type QuarkQuality = "1080p" | "720p" | "480p" | "auto";
export type QuarkSortBy = "updated" | "name" | "size";
export type QuarkPickerQuality = "1080p" | "720p" | "480p" | "auto" | "original";

export interface QuarkAccountProfile {
  nickname: string;
  avatarUri?: string;
  memberType: string;
  useCapacity: number;
  totalCapacity: number;
  verifiedAt: number;
}

export interface QuarkPreferences {
  playMode: QuarkPlayMode;
  quality: QuarkQuality;
  rememberDir: boolean;
  lastFolderId: string;
  lastFolderPath: readonly { fid: string; name: string }[];
  saveDest: string;
}

export const DEFAULT_PREFERENCES: QuarkPreferences = {
  playMode: "transcode",
  quality: "1080p",
  rememberDir: true,
  lastFolderId: "0",
  lastFolderPath: [{ fid: "0", name: "全部文件" }],
  saveDest: "全部文件 / 来自：分享",
};

export interface QuarkFileItem {
  fid: string;
  pdirFid: string;
  name: string;
  isDir: boolean;
  mediaKind: QuarkMediaKind | null;
  size: number;
  updatedAt: number;
  durationSec?: number;
  thumbnail?: string;
  banned: boolean;
  bannedReason?: string;
  shareFidToken?: string;
  pathHint?: string;
}

export interface QuarkListResult {
  items: readonly QuarkFileItem[];
  total: number;
  page: number;
  hasMore: boolean;
  otherFileCount: number;
}

export interface QuarkShareInfo {
  pwdId: string;
  stoken: string;
  title: string;
  author?: string;
  rootFid: string;
}

export type QuarkErrorKind =
  | "auth"
  | "rate_limit"
  | "network"
  | "passcode_required"
  | "passcode_invalid"
  | "share_invalid"
  | "api";

export class QuarkApiError extends Error {
  readonly kind: QuarkErrorKind;
  readonly code?: number;
  readonly status?: number;

  constructor(
    message: string,
    kind: QuarkErrorKind,
    options?: { code?: number; status?: number }
  ) {
    super(message);
    this.name = "QuarkApiError";
    this.kind = kind;
    this.code = options?.code;
    this.status = options?.status;
  }
}

export type Fetch = typeof globalThis.fetch;

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const digits = index >= 3 ? 2 : index >= 2 ? 1 : 0;
  return `${value.toFixed(digits)} ${units[index]}`;
}

export function formatDuration(seconds: number | undefined): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return "";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function formatDate(timestampMs: number): string {
  if (!timestampMs || !Number.isFinite(timestampMs)) return "";
  const d = new Date(timestampMs > 1e12 ? timestampMs : timestampMs * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function formatMemberType(memberType: string): string {
  const upper = memberType.toUpperCase();
  if (upper.includes("SUPER") || upper.includes("SVIP")) return "SVIP 会员";
  if (upper.includes("VIP")) return "VIP 会员";
  return "普通用户";
}

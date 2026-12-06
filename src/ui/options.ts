import type { SelectOption } from "@tau/ui";
import type {
  QuarkPickerQuality,
  QuarkPlayMode,
  QuarkQuality,
  QuarkSortBy,
} from "../types";

export const PLAY_MODE_OPTIONS: SelectOption<QuarkPlayMode>[] = [
  { value: "transcode", label: "流畅转码（推荐）" },
  { value: "original", label: "原画直链" },
];

export const QUALITY_OPTIONS: SelectOption<QuarkQuality>[] = [
  { value: "1080p", label: "1080P 超清" },
  { value: "720p", label: "720P 高清" },
  { value: "480p", label: "480P 流畅" },
  { value: "auto", label: "最高可用" },
];

export const PICKER_QUALITY_OPTIONS: SelectOption<QuarkPickerQuality>[] = [
  { value: "1080p", label: "1080P · 流畅转码" },
  { value: "720p", label: "720P · 省流" },
  { value: "480p", label: "480P · 极速" },
  { value: "auto", label: "最高可用 · 转码" },
  { value: "original", label: "原画直链" },
];

export const SORT_OPTIONS: SelectOption<QuarkSortBy>[] = [
  { value: "updated", label: "按修改时间" },
  { value: "name", label: "按名称排序" },
  { value: "size", label: "按文件大小" },
];

export const SAVE_DEST_OPTIONS: SelectOption<string>[] = [
  { value: "全部文件 / 来自：分享", label: "全部文件 / 来自：分享" },
  { value: "全部文件 / Tau 收藏", label: "全部文件 / Tau 收藏" },
  { value: "全部文件", label: "全部文件（根目录）" },
];

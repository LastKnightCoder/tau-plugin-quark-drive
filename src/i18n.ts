import { defineI18n } from "@tau/plugins";

export const messages = defineI18n({
  fallbackLocale: "zh-CN",
  resources: {
    "zh-CN": {
      "provider.name": "夸克网盘",
      "settings.title": "账号与播放偏好",
      "settings.description": "登录后可在任意视频或音频入口使用夸克网盘，所有设置更改后立即生效。",
    },
    "zh-TW": {
      "provider.name": "夸克網盤",
      "settings.title": "帳號與播放偏好",
      "settings.description": "登入後可在任意影片或音訊入口使用夸克網盤，所有設定變更後立即生效。",
    },
    "en-US": {
      "provider.name": "Quark Drive",
      "settings.title": "Account & Playback Preferences",
      "settings.description":
        "Sign in once to browse Quark Drive from both Video and Audio pickers. All preference changes save automatically.",
    },
  },
});

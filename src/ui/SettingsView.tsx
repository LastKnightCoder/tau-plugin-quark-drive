import { useState } from "react";
import { Button, Select, SettingRow, Spinner, Switch } from "@tau/ui";
import type { PluginContext } from "@tau/plugins";
import { useQuarkStore, type QuarkStore } from "../store";
import { formatBytes, formatMemberType } from "../types";
import { AuthPanel } from "./AuthPanel";
import { AlertIcon, RefreshIcon } from "./icons";
import { PLAY_MODE_OPTIONS, QUALITY_OPTIONS, SAVE_DEST_OPTIONS } from "./options";

export interface SettingsViewProps {
  context: PluginContext;
  store: QuarkStore;
}

export function SettingsView({ context, store }: SettingsViewProps) {
  const snapshot = useQuarkStore(store);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [reloginOpen, setReloginOpen] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  if (!snapshot.hydrated) {
    return (
      <div className="qk-row" style={{ padding: "12px 0", color: "var(--tau-ink-3)" }}>
        <Spinner />
        <span>正在读取夸克网盘设置…</span>
      </div>
    );
  }

  const { authStatus, profile, prefs } = snapshot;
  const displayName = profile?.nickname || "夸克用户";
  const avatarChar = displayName.slice(0, 1).toUpperCase();
  const capacityPct =
    profile && profile.totalCapacity > 0
      ? Math.min(100, Math.round((profile.useCapacity / profile.totalCapacity) * 100))
      : 0;

  const handleVerify = async () => {
    setVerifying(true);
    setFeedback(null);
    try {
      await store.verifyCurrentAccount(context.signal);
      if (!context.signal.aborted) {
        setFeedback({ kind: "ok", text: "账号连接正常" });
      }
    } catch (error) {
      if (!context.signal.aborted) {
        setFeedback({
          kind: "error",
          text: error instanceof Error ? error.message : String(error),
        });
      }
    } finally {
      if (!context.signal.aborted) setVerifying(false);
    }
  };

  const handleLogout = async () => {
    await store.logout();
    setConfirmLogout(false);
    setReloginOpen(false);
    setFeedback(null);
  };

  const renderAccountSection = () => {
    if (authStatus === "signed-out") {
      return (
        <AuthPanel
          context={context}
          store={store}
          onSuccess={() => setFeedback({ kind: "ok", text: "已成功连接夸克网盘" })}
        />
      );
    }

    if (authStatus === "expired") {
      return (
        <div className="qk-card">
          <div className="qk-account-top">
            <div className="qk-account-user">
              <div className="qk-avatar qk-avatar-dim">
                {profile?.avatarUri ? (
                  <img src={profile.avatarUri} alt={displayName} referrerPolicy="no-referrer" />
                ) : (
                  avatarChar
                )}
              </div>
              <div>
                <div className="qk-name-row">
                  <span className="qk-name">{displayName}</span>
                  <span className="qk-badge qk-badge-danger">
                    <span className="qk-dot" />
                    登录已失效
                  </span>
                </div>
                <div className="qk-meta">上次连接账号 · 偏好设置已保留</div>
              </div>
            </div>
            <div className="qk-row">
              <Button
                size="sm"
                variant="primary"
                onClick={() => setReloginOpen(prev => !prev)}
              >
                {reloginOpen ? "收起登录面板" : "立即重新登录"}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void handleLogout()}>
                清除账号
              </Button>
            </div>
          </div>

          <div className="qk-notice qk-notice-warn">
            <div className="qk-notice-left">
              <span className="qk-notice-icon">
                <AlertIcon />
              </span>
              <span>
                登录状态已过期，无法浏览网盘或播放已关联的音视频，重新登录后即可自动恢复。
              </span>
            </div>
          </div>

          {reloginOpen && (
            <AuthPanel
              context={context}
              store={store}
              compact
              onSuccess={() => {
                setReloginOpen(false);
                setFeedback({ kind: "ok", text: "已恢复夸克网盘连接" });
              }}
            />
          )}
        </div>
      );
    }

    return (
      <div className="qk-card">
        <div className="qk-account-top">
          <div className="qk-account-user">
            <div className="qk-avatar">
              {profile?.avatarUri ? (
                <img src={profile.avatarUri} alt={displayName} referrerPolicy="no-referrer" />
              ) : (
                avatarChar
              )}
            </div>
            <div>
              <div className="qk-name-row">
                <span className="qk-name">{displayName}</span>
                {profile && (
                  <span className="qk-badge">{formatMemberType(profile.memberType)}</span>
                )}
                <span className="qk-badge qk-badge-ok">
                  <span className="qk-dot" />
                  已连接
                </span>
              </div>
              <div className="qk-meta">视频与音频来源共用此账号</div>
            </div>
          </div>
          {!confirmLogout && (
            <div className="qk-row">
              <Button
                size="sm"
                variant="secondary"
                loading={verifying}
                loadingText="验证中…"
                onClick={() => void handleVerify()}
              >
                {!verifying && <RefreshIcon size={13} />}
                <span>重新验证</span>
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmLogout(true)}>
                退出登录
              </Button>
            </div>
          )}
        </div>

        {profile && profile.totalCapacity > 0 && (
          <div className="qk-quota">
            <div className="qk-quota-head">
              <span>网盘容量</span>
              <span>
                {formatBytes(profile.useCapacity)} / {formatBytes(profile.totalCapacity)}（
                {capacityPct}%）
              </span>
            </div>
            <div className="qk-quota-bar">
              <div className="qk-quota-fill" style={{ width: `${capacityPct}%` }} />
            </div>
          </div>
        )}

        {confirmLogout && (
          <div className="qk-notice qk-notice-danger">
            <div className="qk-notice-left">
              <span className="qk-notice-icon">
                <AlertIcon />
              </span>
              <div>
                <strong>确认退出当前夸克网盘账号？</strong>
                <br />
                已创建的视频和音频笔记不会被删除，但重新登录前无法播放网盘中的媒体内容。
              </div>
            </div>
            <div className="qk-row" style={{ flexShrink: 0 }}>
              <Button size="sm" variant="secondary" onClick={() => setConfirmLogout(false)}>
                取消
              </Button>
              <Button size="sm" variant="danger" onClick={() => void handleLogout()}>
                确认退出
              </Button>
            </div>
          </div>
        )}

        {feedback && !confirmLogout && (
          <div
            className="qk-meta"
            style={{
              color: feedback.kind === "error" ? "var(--tau-danger)" : "var(--tau-ok)",
              marginTop: 0,
            }}
          >
            {feedback.text}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="qk-stack">
      {renderAccountSection()}

      <div className="qk-setting-group">
        <SettingRow
          title="默认视频播放方式"
          description="流畅转码加载更快、兼容性好；原画直链保留原始码率与多音轨。"
        >
          <Select
            aria-label="默认视频播放方式"
            size="sm"
            className="qk-select-md"
            value={prefs.playMode}
            options={PLAY_MODE_OPTIONS}
            onValueChange={playMode => void store.updatePrefs({ playMode })}
          />
        </SettingRow>

        {prefs.playMode === "transcode" && (
          <SettingRow
            title="默认清晰度"
            description="选片弹窗内也可临时调整；若某视频无该档位会自动匹配最接近画质。"
          >
            <Select
              aria-label="默认清晰度"
              size="sm"
              className="qk-select-md"
              value={prefs.quality}
              options={QUALITY_OPTIONS}
              onValueChange={quality => void store.updatePrefs({ quality })}
            />
          </SettingRow>
        )}

        <SettingRow
          title="记住上次浏览目录"
          description="再次打开选片弹窗时自动定位到上次停留的网盘文件夹。"
        >
          <Switch
            aria-label="记住上次浏览目录"
            checked={prefs.rememberDir}
            onCheckedChange={rememberDir => void store.updatePrefs({ rememberDir })}
          />
        </SettingRow>

        <SettingRow
          title="分享链接默认转存位置"
          description="通过分享链接添加音视频时，将先转存到你的网盘该目录再导入笔记。"
        >
          <Select
            aria-label="分享链接默认转存位置"
            size="sm"
            className="qk-select-dest"
            value={prefs.saveDest}
            options={SAVE_DEST_OPTIONS}
            onValueChange={saveDest => void store.updatePrefs({ saveDest })}
          />
        </SettingRow>
      </div>
    </div>
  );
}

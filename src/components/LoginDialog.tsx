import { useEffect, useRef, useState } from "react";
import { Loader2, RefreshCw, X } from "lucide-react";
import { api, isTauriRuntime } from "../lib/tauri";
import { useAuthStore } from "../store/useAuthStore";
import { useUiStore } from "../store/useUiStore";

export function LoginDialog() {
  const open = useUiStore((s) => s.loginOpen);
  const setOpen = useUiStore((s) => s.setLoginOpen);
  const showToast = useUiStore((s) => s.showToast);
  const refreshAccountData = useAuthStore((s) => s.refreshAccountData);

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [tab, setTab] = useState<"qr" | "cookie">("qr");

  const [qrSvg, setQrSvg] = useState<string>("");
  const [qrKey, setQrKey] = useState<string>("");
  const [qrStatus, setQrStatus] = useState<string>("正在生成二维码…");
  const [qrExpired, setQrExpired] = useState(false);
  const [qrLoading, setQrLoading] = useState(false);

  const [cookieInput, setCookieInput] = useState("");
  const [cookieSubmitting, setCookieSubmitting] = useState(false);
  const [cookieError, setCookieError] = useState("");

  // Open / close native <dialog>
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const loadQrCode = async () => {
    if (!isTauriRuntime()) {
      setQrStatus("请在 Tauri 桌面客户端内扫码登录");
      return;
    }
    setQrLoading(true);
    setQrExpired(false);
    setQrStatus("正在生成二维码…");
    try {
      const res = await api.ncmQrKey();
      setQrKey(res.unikey);
      setQrSvg(res.qrSvg);
      setQrStatus("请使用网易云音乐 App 扫码登录");
    } catch (err) {
      setQrStatus(`生成二维码失败: ${String(err)}`);
    } finally {
      setQrLoading(false);
    }
  };

  useEffect(() => {
    if (open && tab === "qr") {
      void loadQrCode();
    }
  }, [open, tab]);

  // Poll QR scan status every 2s
  useEffect(() => {
    if (!open || tab !== "qr" || !qrKey || qrExpired || !isTauriRuntime()) {
      return;
    }
    let stopped = false;
    const timer = window.setInterval(async () => {
      if (stopped) return;
      try {
        const res = await api.ncmQrCheck(qrKey);
        if (stopped) return;
        if (res.code === 800) {
          setQrExpired(true);
          setQrStatus("二维码已过期，请点击刷新");
        } else if (res.code === 801) {
          setQrStatus("请使用网易云音乐 App 扫码登录");
        } else if (res.code === 802) {
          setQrStatus(
            res.nickname
              ? `已扫码（${res.nickname}），请在手机上确认登录`
              : "已扫码，请在手机上点击确认登录",
          );
        } else if (res.code === 803) {
          stopped = true;
          setQrStatus("登录成功，正在同步歌单与每日推荐…");
          await refreshAccountData();
          showToast("登录成功");
          setOpen(false);
        }
      } catch {
        // Ignore single poll timeout
      }
    }, 2000);

    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [open, tab, qrKey, qrExpired, refreshAccountData, setOpen, showToast]);

  const handleCookieLogin = async () => {
    const trimmed = cookieInput.trim();
    if (!trimmed) {
      setCookieError("请粘贴包含 MUSIC_U 的 Cookie 字符串");
      return;
    }
    setCookieSubmitting(true);
    setCookieError("");
    try {
      const profile = await api.ncmLoginCookie(trimmed);
      await refreshAccountData();
      showToast(`欢迎回来，${profile.nickname}`);
      setCookieInput("");
      setOpen(false);
    } catch (err) {
      setCookieError(String(err));
    } finally {
      setCookieSubmitting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="login-dialog-title"
      onClose={() => setOpen(false)}
      className="am-dialog"
      {...({ closedby: "any" } as Record<string, string>)}
    >
      <div className="p-6">
        <div className="flex items-center justify-between mb-5">
          <h1
            id="login-dialog-title"
            className="text-[18px] font-bold tracking-[-0.02em]"
          >
            登录网易云音乐
          </h1>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="关闭登录窗口"
            className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] transition-colors duration-150"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Apple-style segmented control */}
        <div
          className="grid grid-cols-2 p-1 rounded-lg mb-6"
          style={{ backgroundColor: "var(--bg-input)" }}
          role="tablist"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "qr"}
            onClick={() => setTab("qr")}
            className={`py-1.5 text-[13px] font-medium rounded-md transition-colors duration-150 ${
              tab === "qr"
                ? "bg-[var(--bg-window)] shadow-sm text-[var(--text-primary)]"
                : "text-[var(--text-secondary)]"
            }`}
          >
            二维码扫码
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "cookie"}
            onClick={() => setTab("cookie")}
            className={`py-1.5 text-[13px] font-medium rounded-md transition-colors duration-150 ${
              tab === "cookie"
                ? "bg-[var(--bg-window)] shadow-sm text-[var(--text-primary)]"
                : "text-[var(--text-secondary)]"
            }`}
          >
            Cookie 导入
          </button>
        </div>

        {tab === "qr" ? (
          <div className="flex flex-col items-center py-2">
            <div className="relative w-[228px] h-[228px] rounded-2xl bg-white p-3 shadow-sm flex items-center justify-center overflow-hidden border border-black/10">
              {qrLoading ? (
                <Loader2 className="w-7 h-7 animate-spin text-neutral-400" />
              ) : qrSvg ? (
                <div
                  className="w-full h-full [&>svg]:w-full [&>svg]:h-full"
                  dangerouslySetInnerHTML={{ __html: qrSvg }}
                />
              ) : (
                <div className="text-[13px] text-neutral-500 text-center px-4">
                  未能加载二维码
                </div>
              )}

              {qrExpired && (
                <button
                  type="button"
                  onClick={() => void loadQrCode()}
                  className="absolute inset-0 bg-black/65 text-white flex flex-col items-center justify-center gap-2 text-[13px] font-medium"
                >
                  <RefreshCw className="w-5 h-5" />
                  <span>点击刷新二维码</span>
                </button>
              )}
            </div>

            <p
              className="mt-4 text-[13.5px] text-center"
              style={{ color: "var(--text-secondary)" }}
            >
              {qrStatus}
            </p>
            <button
              type="button"
              onClick={() => void loadQrCode()}
              className="mt-2 text-[12.5px] font-medium hover:underline"
              style={{ color: "var(--accent)" }}
            >
              重新生成二维码
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            <p
              className="text-[13px] leading-relaxed"
              style={{ color: "var(--text-secondary)" }}
            >
              粘贴浏览器中网易云音乐网页版的完整 Cookie（至少需包含{" "}
              <code>MUSIC_U=...</code>），仅保存在本地应用数据目录。
            </p>
            <textarea
              rows={4}
              value={cookieInput}
              onChange={(e) => setCookieInput(e.target.value)}
              placeholder="MUSIC_U=xxxx; __csrf=yyyy"
              className="w-full rounded-xl p-3 text-[13px] outline-none resize-none select-text focus:ring-2 focus:ring-[var(--accent)]/40"
              style={{
                backgroundColor: "var(--bg-input)",
                color: "var(--text-primary)",
              }}
            />
            {cookieError && (
              <p className="text-[12.5px]" style={{ color: "var(--accent)" }}>
                {cookieError}
              </p>
            )}
            <button
              type="button"
              disabled={cookieSubmitting}
              onClick={() => void handleCookieLogin()}
              className="w-full py-2.5 rounded-xl text-[14px] font-semibold text-white transition-opacity duration-150 disabled:opacity-50"
              style={{ backgroundColor: "var(--accent)" }}
            >
              {cookieSubmitting ? "正在验证 Cookie…" : "验证并登录"}
            </button>
          </div>
        )}
      </div>
    </dialog>
  );
}

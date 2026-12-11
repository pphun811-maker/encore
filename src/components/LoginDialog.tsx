import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, Loader2, RefreshCw, X } from "lucide-react";
import { api, isTauriRuntime } from "../lib/tauri";
import { useAuthStore } from "../store/useAuthStore";
import { useUiStore } from "../store/useUiStore";

type LoginTab = "qr" | "web" | "cookie";

export function LoginDialog() {
  const open = useUiStore((s) => s.loginOpen);
  const setOpen = useUiStore((s) => s.setLoginOpen);
  const showToast = useUiStore((s) => s.showToast);
  const refreshAccountData = useAuthStore((s) => s.refreshAccountData);

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const qrSeqRef = useRef(0);

  const [tab, setTab] = useState<LoginTab>("qr");

  const [qrSvg, setQrSvg] = useState<string>("");
  const [qrKey, setQrKey] = useState<string>("");
  const [qrStatus, setQrStatus] = useState<string>("正在生成二维码…");
  const [qrError, setQrError] = useState<string>("");
  const [qrExpired, setQrExpired] = useState(false);
  const [qrLoading, setQrLoading] = useState(false);

  const [webListening, setWebListening] = useState(false);
  const [webStatus, setWebStatus] = useState<string>(
    "点击下方按钮打开网易云音乐官方网页，登录成功后会自动同步账号并关闭窗口。",
  );

  const [cookieInput, setCookieInput] = useState("");
  const [cookieSubmitting, setCookieSubmitting] = useState(false);
  const [cookieError, setCookieError] = useState("");

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
      setWebListening(false);
    }
  }, [open]);

  const loadQrCode = useCallback(async () => {
    if (!isTauriRuntime()) {
      setQrStatus("请在 Tauri 桌面客户端内扫码登录");
      return;
    }
    const seq = ++qrSeqRef.current;
    setQrLoading(true);
    setQrExpired(false);
    setQrError("");
    setQrKey("");
    setQrStatus("正在生成二维码…");
    try {
      const res = await api.ncmQrKey();
      if (seq !== qrSeqRef.current) return;
      setQrKey(res.unikey);
      setQrSvg(res.qrSvg);
      setQrStatus("请使用网易云音乐 App 扫码登录");
    } catch (err) {
      if (seq !== qrSeqRef.current) return;
      setQrError(String(err));
      setQrStatus("生成二维码失败");
    } finally {
      if (seq === qrSeqRef.current) {
        setQrLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (open && tab === "qr") {
      void loadQrCode();
    }
    return () => {
      // Invalidate any in-flight QR fetch on StrictMode unmount or tab switch
      qrSeqRef.current += 1;
    };
  }, [open, tab, loadQrCode]);

  // Poll QR scan status every 2s
  useEffect(() => {
    if (!open || tab !== "qr" || !qrKey || qrExpired || !isTauriRuntime()) {
      return;
    }
    let stopped = false;
    const activeKey = qrKey;

    const timer = window.setInterval(async () => {
      if (stopped) return;
      try {
        const res = await api.ncmQrCheck(activeKey);
        if (stopped) return;
        setQrError("");
        if (res.code === 800) {
          setQrExpired(true);
          setQrStatus("二维码已过期，请点击刷新");
        } else if (res.code === 801) {
          setQrStatus("请使用网易云音乐 App 扫码登录");
        } else if (res.code === 802) {
          setQrStatus(
            res.nickname
              ? `已扫码（${res.nickname}），请在手机上点击确认登录`
              : "已扫码，请在手机上点击确认登录",
          );
        } else if (res.code === 803) {
          stopped = true;
          setQrStatus("授权成功，正在同步歌单与每日推荐…");
          await refreshAccountData();
          showToast("登录成功");
          setOpen(false);
        } else {
          // Surface any unexpected / risk-control code clearly (e.g. 8821, -462)
          setQrError(
            `状态码 ${res.code}：${res.message || "触发网易云风控限制，建议切换「官方网页登录」"}`,
          );
        }
      } catch (err) {
        if (stopped) return;
        setQrError(`检查扫码状态失败：${String(err)}`);
      }
    }, 2000);

    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [open, tab, qrKey, qrExpired, refreshAccountData, setOpen, showToast]);

  // Poll WebView2 official login window cookies every 1.5s
  useEffect(() => {
    if (!open || !webListening || !isTauriRuntime()) return;
    let stopped = false;

    const timer = window.setInterval(async () => {
      if (stopped) return;
      try {
        const profile = await api.ncmCheckWebLogin();
        if (stopped) return;
        if (profile) {
          stopped = true;
          setWebListening(false);
          setWebStatus(`已同步账号：${profile.nickname}，正在加载歌单…`);
          await refreshAccountData();
          showToast(`欢迎回来，${profile.nickname}`);
          setOpen(false);
        }
      } catch {
        // Window may still be loading
      }
    }, 1500);

    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [open, webListening, refreshAccountData, setOpen, showToast]);

  const handleOpenWebLogin = async () => {
    if (!isTauriRuntime()) return;
    try {
      await api.ncmOpenWebLogin();
      setWebListening(true);
      setWebStatus("请在弹出的网易云官网窗口中完成登录，登录成功后将自动识别并关闭窗口…");
    } catch (err) {
      setWebStatus(`打开窗口失败：${String(err)}`);
    }
  };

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
      onClose={() => {
        setWebListening(false);
        setOpen(false);
      }}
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
            className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--bg-hover)] transition-colors duration-150 cursor-pointer"
            style={{
              backgroundColor: "var(--bg-card)",
              color: "var(--text-secondary)",
            }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Apple-style segmented control */}
        <div
          className="grid grid-cols-3 p-0.5 rounded-[14px] mb-6"
          style={{ backgroundColor: "var(--bg-input)" }}
          role="tablist"
        >
          {(
            [
              { id: "qr", label: "二维码扫码" },
              { id: "web", label: "官方网页登录" },
              { id: "cookie", label: "Cookie 导入" },
            ] as Array<{ id: LoginTab; label: string }>
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => setTab(item.id)}
              className={`py-1.5 text-[12.5px] font-medium rounded-[12px] transition-colors duration-150 cursor-pointer ${
                tab === item.id
                  ? "bg-[var(--bg-window)] shadow-sm text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)]"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {tab === "qr" && (
          <div className="flex flex-col items-center py-2">
            <div className="relative w-[228px] h-[228px] rounded-[18px] bg-white p-3 shadow-sm flex items-center justify-center overflow-hidden border border-black/10">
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

            {qrError && (
              <p
                className="mt-2 text-[12.5px] text-center leading-relaxed"
                style={{ color: "var(--accent)" }}
              >
                {qrError}
              </p>
            )}

            <div className="mt-3 flex items-center gap-4 text-[12.5px]">
              <button
                type="button"
                onClick={() => void loadQrCode()}
                className="font-medium hover:opacity-75 transition-opacity duration-150"
                style={{ color: "var(--accent)" }}
              >
                刷新二维码
              </button>
              <button
                type="button"
                onClick={() => setTab("web")}
                className="font-medium hover:text-[var(--text-primary)] transition-colors duration-150"
                style={{ color: "var(--text-secondary)" }}
              >
                扫码失败？改用官方网页登录
              </button>
            </div>
          </div>
        )}

        {tab === "web" && (
          <div className="py-3 space-y-5 text-center">
            <p
              className="text-[13.5px] leading-relaxed"
              style={{ color: "var(--text-secondary)" }}
            >
              {webStatus}
            </p>
            <button
              type="button"
              onClick={() => void handleOpenWebLogin()}
              className="am-pressable inline-flex items-center justify-center gap-2 w-full py-2.5 rounded-full text-[14px] font-semibold text-white hover:opacity-95 transition-opacity duration-150 cursor-pointer"
              style={{ backgroundColor: "var(--accent)" }}
            >
              <ExternalLink className="w-4 h-4" />
              <span>
                {webListening ? "重新唤起网易云官网窗口" : "打开网易云音乐官方登录窗口"}
              </span>
            </button>
            {webListening && (
              <div
                className="flex items-center justify-center gap-2 text-[12.5px]"
                style={{ color: "var(--text-tertiary)" }}
              >
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>正在等待你在官方页面完成登录…</span>
              </div>
            )}
          </div>
        )}

        {tab === "cookie" && (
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
              className="w-full rounded-[16px] p-3 text-[13px] outline-none resize-none select-text focus:ring-2 focus:ring-[var(--accent)]/40"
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
              className="am-pressable w-full py-2.5 rounded-full text-[14px] font-semibold text-white transition-opacity duration-150 disabled:opacity-50 cursor-pointer"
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

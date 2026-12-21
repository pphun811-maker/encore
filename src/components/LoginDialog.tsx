import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { useDialogTransition } from "../hooks/useDialogTransition";
import { t as i18nT, useI18n } from "../i18n";
import { api, isTauriRuntime } from "../lib/tauri";
import { useAuthStore } from "../store/useAuthStore";
import { useUiStore } from "../store/useUiStore";
import { GlassCloseButton } from "./GlassCloseButton";
import { LiquidGlass } from "./LiquidGlass";

type LoginTab = "qr" | "web" | "cookie";

export function LoginDialog() {
  const open = useUiStore((s) => s.loginOpen);
  if (!open) return null;
  return <LoginDialogContent />;
}

function LoginDialogContent() {
  const { t } = useI18n();
  const open = useUiStore((s) => s.loginOpen);
  const setOpen = useUiStore((s) => s.setLoginOpen);
  const showToast = useUiStore((s) => s.showToast);
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);
  const refreshAccountData = useAuthStore((s) => s.refreshAccountData);

  const qrSeqRef = useRef(0);
  const handleClose = useCallback(() => setOpen(false), [setOpen]);
  const { dialogProps, requestClose } = useDialogTransition(open, handleClose);

  const [tab, setTab] = useState<LoginTab>("qr");

  const [qrSvg, setQrSvg] = useState<string>("");
  const [qrKey, setQrKey] = useState<string>("");
  const [qrStatus, setQrStatus] = useState<string>(() => i18nT("login.qrGenerating"));
  const [qrError, setQrError] = useState<string>("");
  const [qrExpired, setQrExpired] = useState(false);
  const [qrLoading, setQrLoading] = useState(false);

  const [webListening, setWebListening] = useState(false);
  const [webStatus, setWebStatus] = useState<string>(() => i18nT("login.webInitial"));

  const [cookieInput, setCookieInput] = useState("");
  const [cookieSubmitting, setCookieSubmitting] = useState(false);
  const [cookieError, setCookieError] = useState("");

  useEffect(() => {
    if (!open) {
      setWebListening(false);
    }
  }, [open]);

  const loadQrCode = useCallback(async () => {
    if (!isTauriRuntime()) {
      setQrStatus(i18nT("login.qrDesktopOnly"));
      return;
    }
    const seq = ++qrSeqRef.current;
    setQrLoading(true);
    setQrExpired(false);
    setQrError("");
    setQrKey("");
    setQrStatus(i18nT("login.qrGenerating"));
    try {
      const res = await api.ncmQrKey();
      if (seq !== qrSeqRef.current) return;
      setQrKey(res.unikey);
      setQrSvg(res.qrSvg);
      setQrStatus(i18nT("login.qrScanPrompt"));
    } catch (err) {
      if (seq !== qrSeqRef.current) return;
      setQrError(String(err));
      setQrStatus(i18nT("login.qrGenerateFailed"));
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

  // Poll QR scan status every 2s (sequential setTimeout avoids overlapping requests)
  useEffect(() => {
    if (!open || tab !== "qr" || !qrKey || qrExpired || !isTauriRuntime()) {
      return;
    }
    let stopped = false;
    let timerId: number | null = null;
    const activeKey = qrKey;

    const poll = async () => {
      if (stopped) return;
      try {
        const res = await api.ncmQrCheck(activeKey);
        if (stopped) return;
        setQrError("");
        if (res.code === 800) {
          setQrExpired(true);
          setQrStatus(i18nT("login.qrExpired"));
          return;
        } else if (res.code === 801) {
          setQrStatus(i18nT("login.qrScanPrompt"));
        } else if (res.code === 802) {
          setQrStatus(
            res.nickname
              ? i18nT("login.qrScannedWithName", { nickname: res.nickname })
              : i18nT("login.qrScanned"),
          );
        } else if (res.code === 803) {
          stopped = true;
          setQrStatus(i18nT("login.qrAuthorizing"));
          await refreshAccountData();
          showToast(i18nT("login.successToast"));
          requestClose();
          return;
        } else {
          // Surface any unexpected / risk-control code clearly (e.g. 8821, -462)
          setQrError(
            i18nT("login.qrCodeError", {
              code: res.code,
              message: res.message || i18nT("login.qrRiskFallback"),
            }),
          );
        }
      } catch (err) {
        if (stopped) return;
        setQrError(i18nT("login.qrCheckFailed", { error: String(err) }));
      }
      if (!stopped) {
        timerId = window.setTimeout(() => {
          void poll();
        }, 2000);
      }
    };

    timerId = window.setTimeout(() => {
      void poll();
    }, 2000);

    return () => {
      stopped = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [
    open,
    tab,
    qrKey,
    qrExpired,
    refreshAccountData,
    requestClose,
    showToast,
  ]);

  // Poll WebView2 official login window cookies every 1.5s (non-reentrant)
  useEffect(() => {
    if (!open || !webListening || !isTauriRuntime()) return;
    let stopped = false;
    let timerId: number | null = null;

    const poll = async () => {
      if (stopped) return;
      try {
        const profile = await api.ncmCheckWebLogin();
        if (stopped) return;
        if (profile) {
          stopped = true;
          setWebListening(false);
          setWebStatus(i18nT("login.webSynced", { nickname: profile.nickname }));
          await refreshAccountData();
          showToast(i18nT("login.welcomeBack", { nickname: profile.nickname }));
          requestClose();
          return;
        }
      } catch {
        // Window may still be loading
      }
      if (!stopped) {
        timerId = window.setTimeout(() => {
          void poll();
        }, 1500);
      }
    };

    timerId = window.setTimeout(() => {
      void poll();
    }, 1500);

    return () => {
      stopped = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [open, webListening, refreshAccountData, requestClose, showToast]);

  const handleOpenWebLogin = async () => {
    if (!isTauriRuntime()) return;
    try {
      await api.ncmOpenWebLogin();
      setWebListening(true);
      setWebStatus(i18nT("login.webOpened"));
    } catch (err) {
      setWebStatus(i18nT("login.webOpenFailed", { error: String(err) }));
    }
  };

  const handleCookieLogin = async () => {
    const trimmed = cookieInput.trim();
    if (!trimmed) {
      setCookieError(i18nT("login.cookieMissing"));
      return;
    }
    setCookieSubmitting(true);
    setCookieError("");
    try {
      const profile = await api.ncmLoginCookie(trimmed);
      await refreshAccountData();
      showToast(i18nT("login.welcomeBack", { nickname: profile.nickname }));
      setCookieInput("");
      requestClose();
    } catch (err) {
      setCookieError(String(err));
    } finally {
      setCookieSubmitting(false);
    }
  };

  return (
    <dialog
      aria-labelledby="login-dialog-title"
      {...dialogProps}
      className={`${dialogProps.className} am-dialog-glass`}
    >
      <LiquidGlass
        variant="drawer"
        radius={20}
        reducedTransparency={reducedTransparency}
        gaussianGlass={gaussianGlass}
        className="w-full"
      >
        <div className="p-6">
        <div className="flex items-center justify-between mb-5">
          <h1
            id="login-dialog-title"
            className="text-[18px] font-bold tracking-[-0.02em]"
          >
            {t("login.title")}
          </h1>
          <GlassCloseButton
            onClick={requestClose}
            ariaLabel={t("login.closeAria")}
          />
        </div>

        {/* Apple-style segmented control */}
        <div
          className="grid grid-cols-3 p-0.5 rounded-[14px] mb-6"
          style={{ backgroundColor: "var(--bg-input)" }}
          role="tablist"
        >
          {(
            [
              { id: "qr", label: t("login.tabQr") },
              { id: "web", label: t("login.tabWeb") },
              { id: "cookie", label: t("login.tabCookie") },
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
                <img
                  src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrSvg)}`}
                  alt="QR Code"
                  draggable={false}
                  className="w-full h-full object-contain"
                />
              ) : (
                <div className="text-[13px] text-neutral-500 text-center px-4">
                  {t("login.qrLoadFailed")}
                </div>
              )}

              {qrExpired && (
                <button
                  type="button"
                  onClick={() => void loadQrCode()}
                  className="absolute inset-0 bg-black/65 text-white flex flex-col items-center justify-center gap-2 text-[13px] font-medium"
                >
                  <RefreshCw className="w-5 h-5" />
                  <span>{t("login.qrClickRefresh")}</span>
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
                {t("login.qrRefresh")}
              </button>
              <button
                type="button"
                onClick={() => setTab("web")}
                className="font-medium hover:text-[var(--text-primary)] transition-colors duration-150"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("login.qrSwitchWeb")}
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
                {webListening ? t("login.webReopenBtn") : t("login.webOpenBtn")}
              </span>
            </button>
            {webListening && (
              <div
                className="flex items-center justify-center gap-2 text-[12.5px]"
                style={{ color: "var(--text-tertiary)" }}
              >
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>{t("login.webWaiting")}</span>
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
              {t("login.cookieHelpPrefix")}{" "}
              <code>MUSIC_U=...</code>
              {t("login.cookieHelpSuffix")}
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
              {cookieSubmitting ? t("login.cookieSubmitting") : t("login.cookieSubmit")}
            </button>
          </div>
        )}
        </div>
      </LiquidGlass>
    </dialog>
  );
}

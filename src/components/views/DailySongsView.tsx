import { useEffect } from "react";
import { Loader2, Shuffle } from "lucide-react";
import { useRouteAmbient } from "../../hooks/useRouteAmbient";
import { useI18n } from "../../i18n";
import { getTrackUid } from "../../lib/track";
import { useAuthStore } from "../../store/useAuthStore";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useUiStore } from "../../store/useUiStore";
import type { TrackOrigin } from "../../types/music";
import { AmPlayIcon } from "../AppleMusicIcons";
import { TrackList } from "../TrackList";

const DAILY_ORIGIN: TrackOrigin = { kind: "daily" };

export function DailySongsView() {
  const { t, locale } = useI18n();
  const user = useAuthStore((s) => s.user);
  const dailySongs = useAuthStore((s) => s.dailySongs);
  const discoverLoading = useAuthStore((s) => s.discoverLoading);

  const playTrackList = usePlayerStore((s) => s.playTrackList);
  const playShuffled = usePlayerStore((s) => s.playShuffled);
  const setLoginOpen = useUiStore((s) => s.setLoginOpen);
  const showToast = useUiStore((s) => s.showToast);
  const matchingLocate = useUiStore((s) =>
    s.pendingLocate?.origin.kind === "daily" ? s.pendingLocate : null,
  );
  const leadCover = dailySongs[0]?.album.picUrl;

  useEffect(() => {
    if (!matchingLocate) return;
    if (!user) {
      useUiStore.getState().clearPendingLocate(matchingLocate.nonce);
      showToast(t("menu.locateSignInRequired"));
      return;
    }
    if (discoverLoading && dailySongs.length === 0) return;
    const exists = dailySongs.some(
      (tr) =>
        getTrackUid(tr) === matchingLocate.trackUid ||
        tr.id === matchingLocate.trackId,
    );
    if (!exists) {
      useUiStore.getState().clearPendingLocate(matchingLocate.nonce);
      showToast(t("menu.locateTrackNotFound"));
    }
  }, [matchingLocate, user, discoverLoading, dailySongs, showToast, t]);

  useRouteAmbient(user ? leadCover : undefined);

  if (!user) {
    return (
      <div className="py-24 text-center space-y-4">
        <p className="text-[15px]" style={{ color: "var(--text-secondary)" }}>
          {t("daily.signInPrompt")}
        </p>
        <button
          type="button"
          onClick={() => setLoginOpen(true)}
          className="am-pressable px-6 h-[40px] rounded-full text-[14px] font-semibold text-[var(--accent-ink)] cursor-pointer"
          style={{
            background:
              "linear-gradient(180deg, var(--accent-top) 0%, var(--accent) 100%)",
          }}
        >
          {t("common.signInNow")}
        </button>
      </div>
    );
  }

  const today = new Date();
  const dayNum = today.getDate();
  const monthLabel =
    locale === "en"
      ? today.toLocaleString("en-US", { month: "short" }).toUpperCase()
      : `${today.getMonth() + 1} 月`;

  return (
    <div className="pb-6">
      {/* Apple Music Seamless Daily Hero */}
      <div className="relative px-8 pt-3 pb-8">
        <div className="relative z-10 max-w-[1360px] mx-auto flex flex-col sm:flex-row sm:items-end gap-8">
          <div className="relative w-[212px] h-[212px] shrink-0">
            <div
              aria-hidden="true"
              className="absolute inset-0 rounded-[20px] translate-y-4 scale-[0.9] blur-2xl opacity-45 pointer-events-none"
              style={{
                background:
                  "linear-gradient(155deg, var(--accent-top) 0%, color-mix(in srgb, var(--accent) 85%, black) 100%)",
              }}
            />
            <div
              className="am-cover-hairline relative z-10 w-full h-full rounded-[18px] flex flex-col items-center justify-center text-[var(--accent-ink)]"
              style={{
                background:
                  "linear-gradient(155deg, var(--accent-top) 0%, var(--accent) 55%, color-mix(in srgb, var(--accent) 82%, black) 100%)",
                boxShadow:
                  "inset 0 1px 0 rgba(255,255,255,0.36), 0 16px 36px -12px var(--accent-glow)",
              }}
            >
              <span className="text-[15px] font-semibold opacity-[0.85]">
                {monthLabel}
              </span>
              <span className="text-[80px] font-bold leading-none tracking-[-0.04em] tabular-nums">
                {dayNum}
              </span>
            </div>
          </div>

          <div className="min-w-0 flex-1 space-y-2.5 pb-1">
            <h1 className="text-[34px] font-bold tracking-[-0.032em] leading-tight">
              {t("daily.title")}
            </h1>
            <p
              className="text-[14px] max-w-[560px]"
              style={{ color: "var(--text-secondary)" }}
            >
              {t("daily.subtitle", { count: dailySongs.length })}
            </p>

            <div className="flex items-center gap-3 pt-2.5">
              <button
                type="button"
                disabled={dailySongs.length === 0}
                onClick={() =>
                  playTrackList(
                    dailySongs,
                    0,
                    false,
                    null,
                    {
                      type: "dailySongRecommend",
                      id: 0,
                    },
                    DAILY_ORIGIN,
                  )
                }
                className="am-pressable inline-flex items-center gap-2 px-6 h-[40px] rounded-full text-[14px] font-semibold text-[var(--accent-ink)] disabled:opacity-40 cursor-pointer"
                style={{
                  background:
                    "linear-gradient(180deg, var(--accent-top) 0%, var(--accent) 100%)",
                  boxShadow:
                    "inset 0 1px 0 rgba(255,255,255,0.26), 0 8px 18px -6px var(--accent-glow)",
                }}
              >
                <AmPlayIcon className="w-4 h-4" />
                <span>{t("common.playAll")}</span>
              </button>
              <button
                type="button"
                disabled={dailySongs.length === 0}
                onClick={() =>
                  playShuffled(
                    dailySongs,
                    null,
                    {
                      type: "dailySongRecommend",
                      id: 0,
                    },
                    DAILY_ORIGIN,
                  )
                }
                className="am-pressable inline-flex items-center gap-2 px-6 h-[40px] rounded-full text-[14px] font-semibold hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
                style={{
                  backgroundColor: "var(--bg-card)",
                  color: "var(--accent)",
                }}
              >
                <Shuffle className="w-4 h-4" />
                <span>{t("common.shuffle")}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="px-6 max-w-[1360px] mx-auto">
        {discoverLoading && dailySongs.length === 0 ? (
          <div className="py-16 flex items-center justify-center gap-2 text-[14px] text-[var(--text-secondary)]">
            <Loader2 className="w-5 h-5 animate-spin" />
            <span>{t("daily.loading")}</span>
          </div>
        ) : (
          <TrackList
            tracks={dailySongs}
            showReason
            playSource={{ type: "dailySongRecommend", id: 0 }}
            trackOrigin={DAILY_ORIGIN}
            locateRequest={matchingLocate}
          />
        )}
      </div>
    </div>
  );
}

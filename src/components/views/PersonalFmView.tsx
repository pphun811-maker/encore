import { useEffect } from "react";
import { Loader2, ThumbsDown } from "lucide-react";
import { useI18n } from "../../i18n";
import { resizeCover } from "../../lib/format";
import { SOLID_CAPSULE_GLOSS } from "../../lib/solidCapsuleGloss";
import { useAuthStore } from "../../store/useAuthStore";
import {
  guardManualNextList,
  usePlayerStore,
} from "../../store/usePlayerStore";
import { useUiStore } from "../../store/useUiStore";
import {
  AmForwardIcon,
  AmHeartIcon,
  AmLyricsIcon,
  AmPauseIcon,
  AmPlayIcon,
  AmRadioIcon,
} from "../AppleMusicIcons";
import { ArtistLinks } from "../ArtistLinks";

export function PersonalFmView() {
  const { t } = useI18n();
  const user = useAuthStore((s) => s.user);
  const likedIds = useAuthStore((s) => s.likedIds);
  const toggleLike = useAuthStore((s) => s.toggleLike);

  const fmMode = usePlayerStore((s) => s.fmMode);
  const fmLoading = usePlayerStore((s) => s.fmLoading);
  const currentTrack = usePlayerStore((s) => s.queue[s.currentIndex] ?? null);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const startPersonalFm = usePlayerStore((s) => s.startPersonalFm);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const trashCurrentFm = usePlayerStore((s) => s.trashCurrentFm);

  const setLoginOpen = useUiStore((s) => s.setLoginOpen);
  const setLyricsOpen = useUiStore((s) => s.setLyricsOpen);
  const setRoute = useUiStore((s) => s.setRoute);

  useEffect(() => {
    if (user && !fmMode && !fmLoading) {
      void startPersonalFm();
    }
  }, [user, fmMode, fmLoading, startPersonalFm]);

  if (!user) {
    return (
      <div className="py-24 text-center space-y-4">
        <p className="text-[15px]" style={{ color: "var(--text-secondary)" }}>
          {t("fm.signInPrompt")}
        </p>
        <button
          type="button"
          onClick={() => setLoginOpen(true)}
          className="am-pressable px-6 h-[40px] rounded-full text-[14px] font-semibold text-white cursor-pointer"
          style={{
            background:
              "linear-gradient(180deg, var(--accent-top) 0%, var(--accent) 100%)",
            boxShadow:
              "inset 0 1px 0 rgba(255,255,255,0.26), 0 8px 18px -6px var(--accent-glow)",
          }}
        >
          {t("common.signInNow")}
        </button>
      </div>
    );
  }

  const track = fmMode ? currentTrack : null;
  const liked = track ? likedIds.has(track.id) : false;

  if (fmLoading && !track) {
    return (
      <div className="h-[60vh] flex items-center justify-center gap-2 text-[14px] text-[var(--text-secondary)]">
        <Loader2 className="w-5 h-5 animate-spin" />
        <span>{t("fm.tuning")}</span>
      </div>
    );
  }

  if (!track) {
    return (
      <div className="py-24 text-center space-y-4">
        <AmRadioIcon
          className="w-10 h-10 mx-auto"
          style={{ color: "var(--accent)" }}
        />
        <h1 className="text-[26px] font-bold tracking-[-0.025em]">
          {t("nav.fm")}
        </h1>
        <button
          type="button"
          onClick={() => {
            const enterFm = () => void startPersonalFm();
            if (guardManualNextList(enterFm)) return;
            enterFm();
          }}
          className="am-pressable px-6 h-[40px] rounded-full text-[14px] font-semibold text-white cursor-pointer"
          style={{
            background:
              "linear-gradient(180deg, var(--accent-top) 0%, var(--accent) 100%)",
            boxShadow:
              "inset 0 1px 0 rgba(255,255,255,0.26), 0 8px 18px -6px var(--accent-glow)",
          }}
        >
          {t("fm.startListening")}
        </button>
      </div>
    );
  }

  const cover = resizeCover(track.album.picUrl, 640);
  const ambientThumb = resizeCover(track.album.picUrl, 64);

  return (
    <div className="min-h-[calc(100vh-176px)] flex items-center justify-center px-8 py-8">
      <div className="max-w-[820px] w-full flex flex-col md:flex-row items-center gap-12">
        {/* Artwork Stage with Colored Ambient Halo */}
        <button
          type="button"
          onClick={() => setLyricsOpen(true)}
          aria-label={t("player.openFullscreenLyrics")}
          data-tooltip={t("player.openFullscreenLyrics")}
          data-tooltip-anchor="cursor"
          className="am-pressable shrink-0 group relative w-[308px] h-[308px] cursor-pointer"
        >
          <div className="relative w-full h-full">
            {ambientThumb && (
              <img
                src={ambientThumb}
                alt=""
                aria-hidden="true"
                className="absolute inset-0 w-full h-full object-cover rounded-[20px] translate-y-4 scale-[0.92] blur-xl opacity-48 pointer-events-none"
              />
            )}
            <div className="am-cover-hairline relative z-10 w-full h-full rounded-[18px] overflow-hidden bg-[var(--bg-card)] shadow-[0_14px_34px_-12px_rgba(0,0,0,0.42)]">
              <img
                src={cover}
                alt={track.name}
                className="w-full h-full object-cover"
              />
            </div>
          </div>
        </button>

        <div className="flex-1 min-w-0 text-center md:text-left space-y-3">
          <h1 className="text-[30px] font-bold tracking-[-0.03em] leading-snug select-text cursor-text">
            {track.name}
          </h1>
          <div
            className="text-[17px] font-medium"
            style={{ color: "var(--accent)" }}
          >
            <ArtistLinks artists={track.artists} />
          </div>
          <div
            className="text-[13.5px]"
            style={{ color: "var(--text-tertiary)" }}
          >
            {t("fm.albumPrefix")}
            {track.album.id > 0 ? (
              <button
                type="button"
                onClick={() => setRoute({ kind: "album", id: track.album.id })}
                className="hover:text-[var(--text-primary)] transition-colors duration-150 cursor-pointer"
              >
                {track.album.name}
              </button>
            ) : (
              <span>{track.album.name}</span>
            )}
          </div>

          <div className="flex items-center justify-center md:justify-start gap-3 pt-4">
            <button
              type="button"
              onClick={togglePlay}
              className="am-pressable am-transport-btn inline-flex items-center gap-2 px-7 h-[42px] rounded-full text-[14.5px] font-semibold text-white cursor-pointer"
              style={{
                background:
                  "linear-gradient(180deg, var(--accent-top) 0%, var(--accent) 100%)",
                boxShadow:
                  "inset 0 1px 0 rgba(255,255,255,0.26), 0 10px 22px -6px var(--accent-glow)",
              }}
            >
              {isPlaying ? (
                <AmPauseIcon className="w-4 h-4" />
              ) : (
                <AmPlayIcon className="w-4 h-4" />
              )}
              <span>{isPlaying ? t("common.pause") : t("common.play")}</span>
            </button>

            <button
              type="button"
              onClick={() => void toggleLike(track.id)}
              aria-label={liked ? t("common.unlike") : t("common.like")}
              data-tooltip={liked ? t("common.unlike") : t("common.like")}
              className="am-pressable w-[42px] h-[42px] rounded-full flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{
                ...SOLID_CAPSULE_GLOSS,
                color: liked ? "var(--accent)" : "var(--text-primary)",
              }}
            >
              <AmHeartIcon filled={liked} className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => void trashCurrentFm()}
              data-tooltip={t("player.dislikeSkip")}
              aria-label={t("player.dislikeSkip")}
              className="am-pressable w-[42px] h-[42px] rounded-full flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{
                ...SOLID_CAPSULE_GLOSS,
                color: "var(--text-secondary)",
              }}
            >
              <ThumbsDown className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => void nextTrack(false)}
              data-tooltip={t("common.next")}
              aria-label={t("common.next")}
              className="am-pressable w-[42px] h-[42px] rounded-full flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{
                ...SOLID_CAPSULE_GLOSS,
                color: "var(--text-primary)",
              }}
            >
              <AmForwardIcon className="w-5 h-4" />
            </button>

            <button
              type="button"
              onClick={() => setLyricsOpen(true)}
              data-tooltip={t("fm.viewLyrics")}
              aria-label={t("fm.viewLyrics")}
              className="am-pressable w-[42px] h-[42px] rounded-full flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{
                ...SOLID_CAPSULE_GLOSS,
                color: "var(--text-secondary)",
              }}
            >
              <AmLyricsIcon className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

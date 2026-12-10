import { useEffect } from "react";
import {
  Heart,
  Loader2,
  MessageSquareQuote,
  Radio,
  ThumbsDown,
} from "lucide-react";
import { resizeCover } from "../../lib/format";
import { useAuthStore } from "../../store/useAuthStore";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useUiStore } from "../../store/useUiStore";
import { AmForwardIcon, AmPauseIcon, AmPlayIcon } from "../AppleMusicIcons";
import { ArtistLinks } from "../ArtistLinks";

export function PersonalFmView() {
  const user = useAuthStore((s) => s.user);
  const likedIds = useAuthStore((s) => s.likedIds);
  const toggleLike = useAuthStore((s) => s.toggleLike);

  const fmMode = usePlayerStore((s) => s.fmMode);
  const fmLoading = usePlayerStore((s) => s.fmLoading);
  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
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
          登录网易云音乐账号以收听你的专属私人 FM
        </p>
        <button
          type="button"
          onClick={() => setLoginOpen(true)}
          className="am-pressable px-6 h-[40px] rounded-full text-[14px] font-semibold text-white cursor-pointer"
          style={{
            background:
              "linear-gradient(180deg, #ff475f 0%, var(--accent) 100%)",
          }}
        >
          立即登录
        </button>
      </div>
    );
  }

  const track = fmMode ? (queue[currentIndex] ?? null) : null;
  const liked = track ? likedIds.has(track.id) : false;

  if (fmLoading && !track) {
    return (
      <div className="h-[60vh] flex items-center justify-center gap-2 text-[14px] text-[var(--text-secondary)]">
        <Loader2 className="w-5 h-5 animate-spin" />
        <span>正在为你调频私人 FM…</span>
      </div>
    );
  }

  if (!track) {
    return (
      <div className="py-24 text-center space-y-4">
        <Radio
          className="w-10 h-10 mx-auto"
          style={{ color: "var(--accent)" }}
        />
        <h1 className="text-[26px] font-bold tracking-[-0.025em]">私人 FM</h1>
        <button
          type="button"
          onClick={() => void startPersonalFm()}
          className="am-pressable px-6 h-[40px] rounded-full text-[14px] font-semibold text-white cursor-pointer"
          style={{
            background:
              "linear-gradient(180deg, #ff475f 0%, var(--accent) 100%)",
          }}
        >
          开始收听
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
          aria-label="展开全屏歌词"
          className="am-pressable shrink-0 group relative w-[308px] h-[308px] cursor-pointer"
        >
          {ambientThumb && (
            <img
              src={ambientThumb}
              alt=""
              aria-hidden="true"
              className="absolute inset-0 w-full h-full object-cover rounded-[22px] translate-y-5 scale-[0.9] blur-2xl opacity-52 pointer-events-none"
            />
          )}
          <div className="relative z-10 w-full h-full rounded-[18px] overflow-hidden shadow-[0_22px_52px_-16px_rgba(0,0,0,0.48)] bg-[var(--bg-card)]">
            <img
              src={cover}
              alt={track.name}
              className="w-full h-full object-cover transition-transform duration-500"
              style={{
                transform: isPlaying ? "scale(1)" : "scale(0.95)",
                transitionTimingFunction: "var(--ease-apple)",
              }}
            />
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
            专辑：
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
              className="am-pressable inline-flex items-center gap-2 px-7 h-[42px] rounded-full text-[14.5px] font-semibold text-white cursor-pointer"
              style={{
                background:
                  "linear-gradient(180deg, #ff475f 0%, var(--accent) 100%)",
                boxShadow:
                  "inset 0 1px 0 rgba(255,255,255,0.26), 0 10px 22px -6px rgba(250,35,59,0.5)",
              }}
            >
              {isPlaying ? (
                <AmPauseIcon className="w-4 h-4" />
              ) : (
                <AmPlayIcon className="w-4 h-4" />
              )}
              <span>{isPlaying ? "暂停" : "播放"}</span>
            </button>

            <button
              type="button"
              onClick={() => void toggleLike(track.id)}
              aria-label={liked ? "取消喜欢" : "喜欢"}
              className="am-pressable w-[42px] h-[42px] rounded-full flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{
                backgroundColor: "var(--bg-card)",
                color: liked ? "var(--accent)" : "var(--text-primary)",
              }}
            >
              <Heart
                className="w-4 h-4"
                fill={liked ? "currentColor" : "none"}
              />
            </button>

            <button
              type="button"
              onClick={() => void trashCurrentFm()}
              title="不喜欢并跳过"
              aria-label="不喜欢并跳过"
              className="am-pressable w-[42px] h-[42px] rounded-full flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{
                backgroundColor: "var(--bg-card)",
                color: "var(--text-secondary)",
              }}
            >
              <ThumbsDown className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => void nextTrack(false)}
              title="下一首"
              aria-label="下一首"
              className="am-pressable w-[42px] h-[42px] rounded-full flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{
                backgroundColor: "var(--bg-card)",
                color: "var(--text-primary)",
              }}
            >
              <AmForwardIcon className="w-5 h-4" />
            </button>

            <button
              type="button"
              onClick={() => setLyricsOpen(true)}
              title="查看沉浸歌词"
              aria-label="查看沉浸歌词"
              className="am-pressable w-[42px] h-[42px] rounded-full flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{
                backgroundColor: "var(--bg-card)",
                color: "var(--text-secondary)",
              }}
            >
              <MessageSquareQuote className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

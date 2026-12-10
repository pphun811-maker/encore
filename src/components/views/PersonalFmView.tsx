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
          className="px-5 py-2.5 rounded-xl text-[14px] font-semibold text-white"
          style={{ backgroundColor: "var(--accent)" }}
        >
          立即登录
        </button>
      </div>
    );
  }

  const track = fmMode ? queue[currentIndex] ?? null : null;
  const liked = track ? likedIds.has(track.id) : false;

  if (fmLoading && !track) {
    return (
      <div className="h-full flex items-center justify-center gap-2 text-[14px] text-[var(--text-secondary)]">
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
        <h1 className="text-[24px] font-bold">私人 FM</h1>
        <button
          type="button"
          onClick={() => void startPersonalFm()}
          className="px-5 py-2.5 rounded-xl text-[14px] font-semibold text-white"
          style={{ backgroundColor: "var(--accent)" }}
        >
          开始收听
        </button>
      </div>
    );
  }

  return (
    <div className="h-full flex items-center justify-center px-8 py-10">
      <div className="max-w-[780px] w-full flex flex-col md:flex-row items-center gap-10">
        <button
          type="button"
          onClick={() => setLyricsOpen(true)}
          className="shrink-0 group relative rounded-2xl overflow-hidden shadow-[0_24px_54px_-14px_rgba(0,0,0,0.4)]"
        >
          <img
            src={resizeCover(track.album.picUrl, 600)}
            alt={track.name}
            className="w-[290px] h-[290px] object-cover group-hover:scale-[1.02] transition-transform duration-300"
          />
        </button>

        <div className="flex-1 min-w-0 text-center md:text-left space-y-3">
          <h1 className="text-[28px] font-bold tracking-[-0.025em] leading-snug">
            {track.name}
          </h1>
          <div
            className="text-[16px] font-medium"
            style={{ color: "var(--text-secondary)" }}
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
              className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl text-[14px] font-semibold text-white hover:opacity-95 transition-opacity duration-150"
              style={{ backgroundColor: "var(--accent)" }}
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
              className="w-10 h-10 rounded-xl flex items-center justify-center hover:bg-[var(--bg-hover)] transition-colors duration-150"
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
              className="w-10 h-10 rounded-xl flex items-center justify-center hover:bg-[var(--bg-hover)] transition-colors duration-150"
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
              className="w-10 h-10 rounded-xl flex items-center justify-center hover:bg-[var(--bg-hover)] transition-colors duration-150"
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
              className="w-10 h-10 rounded-xl flex items-center justify-center hover:bg-[var(--bg-hover)] transition-colors duration-150"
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

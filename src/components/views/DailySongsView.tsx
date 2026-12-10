import { Loader2, Play, Shuffle } from "lucide-react";
import { resizeCover } from "../../lib/format";
import { useAuthStore } from "../../store/useAuthStore";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useUiStore } from "../../store/useUiStore";
import { TrackList } from "../TrackList";

export function DailySongsView() {
  const user = useAuthStore((s) => s.user);
  const dailySongs = useAuthStore((s) => s.dailySongs);
  const discoverLoading = useAuthStore((s) => s.discoverLoading);

  const playTrackList = usePlayerStore((s) => s.playTrackList);
  const playShuffled = usePlayerStore((s) => s.playShuffled);
  const setLoginOpen = useUiStore((s) => s.setLoginOpen);

  if (!user) {
    return (
      <div className="py-24 text-center space-y-4">
        <p className="text-[15px]" style={{ color: "var(--text-secondary)" }}>
          登录网易云音乐账号即可查看专属每日推荐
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

  const today = new Date();
  const dayNum = today.getDate();
  const monthLabel = `${today.getMonth() + 1} 月`;
  const leadCover = dailySongs[0]?.album.picUrl;

  return (
    <div className="pb-10">
      {/* Apple Music Editorial Header */}
      <div className="relative overflow-hidden px-8 pt-7 pb-7">
        {leadCover && (
          <div
            className="absolute inset-0 opacity-20 blur-3xl scale-110 pointer-events-none"
            style={{
              backgroundImage: `url(${resizeCover(leadCover, 300)})`,
              backgroundSize: "cover",
              backgroundPosition: "center",
            }}
          />
        )}

        <div className="relative z-10 max-w-[1320px] mx-auto flex flex-col sm:flex-row sm:items-end gap-7">
          <div
            className="w-[200px] h-[200px] rounded-[12px] shrink-0 shadow-[0_18px_38px_-12px_rgba(0,0,0,0.38)] flex flex-col items-center justify-center text-white"
            style={{
              background: "linear-gradient(155deg, #fa4a60 0%, #d91431 100%)",
            }}
          >
            <span className="text-[15px] font-semibold text-white/85">
              {monthLabel}
            </span>
            <span className="text-[76px] font-bold leading-none tracking-[-0.04em] tabular-nums">
              {dayNum}
            </span>
          </div>

          <div className="min-w-0 flex-1 space-y-2.5">
            <h1 className="text-[32px] font-bold tracking-[-0.03em] leading-tight">
              每日歌曲推荐
            </h1>
            <p
              className="text-[14px] max-w-[560px]"
              style={{ color: "var(--text-secondary)" }}
            >
              根据你的网易云听歌记录每日 06:00 更新，共{" "}
              <span className="tabular-nums">{dailySongs.length}</span> 首精选曲目。
            </p>

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                disabled={dailySongs.length === 0}
                onClick={() => playTrackList(dailySongs, 0, false)}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-[14px] font-semibold text-white hover:opacity-95 transition-opacity duration-150 disabled:opacity-40"
                style={{ backgroundColor: "var(--accent)" }}
              >
                <Play className="w-4 h-4" fill="currentColor" />
                <span>播放全部</span>
              </button>
              <button
                type="button"
                disabled={dailySongs.length === 0}
                onClick={() => playShuffled(dailySongs)}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-[14px] font-semibold hover:bg-[var(--bg-hover)] transition-colors duration-150 disabled:opacity-40"
                style={{
                  backgroundColor: "var(--bg-card)",
                  color: "var(--accent)",
                }}
              >
                <Shuffle className="w-4 h-4" />
                <span>随机播放</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="px-6 max-w-[1320px] mx-auto">
        {discoverLoading && dailySongs.length === 0 ? (
          <div className="py-16 flex items-center justify-center gap-2 text-[14px] text-[var(--text-secondary)]">
            <Loader2 className="w-5 h-5 animate-spin" />
            <span>正在加载每日推荐…</span>
          </div>
        ) : (
          <TrackList tracks={dailySongs} showReason />
        )}
      </div>
    </div>
  );
}

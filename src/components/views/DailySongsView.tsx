import { Loader2, Shuffle } from "lucide-react";
import { resizeCover } from "../../lib/format";
import { useAuthStore } from "../../store/useAuthStore";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useUiStore } from "../../store/useUiStore";
import { AmPlayIcon } from "../AppleMusicIcons";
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

  const today = new Date();
  const dayNum = today.getDate();
  const monthLabel = `${today.getMonth() + 1} 月`;
  const leadCover = dailySongs[0]?.album.picUrl;

  return (
    <div className="pb-6">
      {/* Apple Music Seamless Daily Hero */}
      <div className="relative px-8 pt-3 pb-8">
        {leadCover && (
          <div
            aria-hidden="true"
            className="absolute -top-[58px] inset-x-0 h-[320px] pointer-events-none overflow-hidden"
            style={{
              contain: "strict",
              maskImage:
                "linear-gradient(to bottom, #000 0%, rgba(0,0,0,0.45) 55%, transparent 100%)",
              WebkitMaskImage:
                "linear-gradient(to bottom, #000 0%, rgba(0,0,0,0.45) 55%, transparent 100%)",
            }}
          >
            <div
              className="absolute -inset-8 bg-cover bg-center opacity-22"
              style={{
                backgroundImage: `url(${resizeCover(leadCover, 64)})`,
                filter: "blur(24px) saturate(175%)",
                transform: "translateZ(0) scale(1.1)",
              }}
            />
          </div>
        )}

        <div className="relative z-10 max-w-[1360px] mx-auto flex flex-col sm:flex-row sm:items-end gap-8">
          <div className="relative w-[212px] h-[212px] shrink-0">
            <div
              aria-hidden="true"
              className="absolute inset-0 rounded-[18px] translate-y-4 scale-[0.9] blur-2xl opacity-45 pointer-events-none"
              style={{
                background:
                  "linear-gradient(155deg, #ff4e66 0%, #d91431 100%)",
              }}
            />
            <div
              className="relative z-10 w-full h-full rounded-[16px] flex flex-col items-center justify-center text-white"
              style={{
                background:
                  "linear-gradient(155deg, #ff546b 0%, #fa233b 55%, #cf102a 100%)",
                boxShadow:
                  "inset 0 1px 0 rgba(255,255,255,0.36), 0 16px 36px -12px rgba(250,35,59,0.5)",
              }}
            >
              <span className="text-[15px] font-semibold text-white/85">
                {monthLabel}
              </span>
              <span className="text-[80px] font-bold leading-none tracking-[-0.04em] tabular-nums">
                {dayNum}
              </span>
            </div>
          </div>

          <div className="min-w-0 flex-1 space-y-2.5 pb-1">
            <h1 className="text-[34px] font-bold tracking-[-0.032em] leading-tight">
              每日歌曲推荐
            </h1>
            <p
              className="text-[14px] max-w-[560px]"
              style={{ color: "var(--text-secondary)" }}
            >
              根据你的网易云听歌记录每日 06:00 更新，共{" "}
              <span className="tabular-nums">{dailySongs.length}</span>{" "}
              首精选曲目。
            </p>

            <div className="flex items-center gap-3 pt-2.5">
              <button
                type="button"
                disabled={dailySongs.length === 0}
                onClick={() => playTrackList(dailySongs, 0, false)}
                className="am-pressable inline-flex items-center gap-2 px-6 h-[40px] rounded-full text-[14px] font-semibold text-white disabled:opacity-40 cursor-pointer"
                style={{
                  background:
                    "linear-gradient(180deg, #ff475f 0%, var(--accent) 100%)",
                  boxShadow:
                    "inset 0 1px 0 rgba(255,255,255,0.26), 0 8px 18px -6px rgba(250,35,59,0.5)",
                }}
              >
                <AmPlayIcon className="w-4 h-4" />
                <span>播放全部</span>
              </button>
              <button
                type="button"
                disabled={dailySongs.length === 0}
                onClick={() => playShuffled(dailySongs)}
                className="am-pressable inline-flex items-center gap-2 px-6 h-[40px] rounded-full text-[14px] font-semibold hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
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

      <div className="px-6 max-w-[1360px] mx-auto">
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

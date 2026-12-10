import { Loader2, LogIn, Play, Radio, RefreshCw, Sparkles } from "lucide-react";
import { formatPlayCount, resizeCover } from "../../lib/format";
import { useAuthStore } from "../../store/useAuthStore";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useUiStore } from "../../store/useUiStore";

export function DiscoverView() {
  const user = useAuthStore((s) => s.user);
  const initializing = useAuthStore((s) => s.initializing);
  const discoverLoading = useAuthStore((s) => s.discoverLoading);
  const dailySongs = useAuthStore((s) => s.dailySongs);
  const recommendPlaylists = useAuthStore((s) => s.recommendPlaylists);
  const playlists = useAuthStore((s) => s.playlists);
  const refreshAccountData = useAuthStore((s) => s.refreshAccountData);

  const playTrackList = usePlayerStore((s) => s.playTrackList);
  const startPersonalFm = usePlayerStore((s) => s.startPersonalFm);

  const setRoute = useUiStore((s) => s.setRoute);
  const setLoginOpen = useUiStore((s) => s.setLoginOpen);

  if (initializing) {
    return (
      <div className="h-full flex items-center justify-center gap-2 text-[14px] text-[var(--text-secondary)]">
        <Loader2 className="w-5 h-5 animate-spin" />
        <span>正在读取账号状态…</span>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="max-w-[680px] mx-auto pt-20 px-6 text-center">
        <div
          className="w-16 h-16 rounded-2xl mx-auto mb-6 flex items-center justify-center shadow-lg"
          style={{
            background: "linear-gradient(145deg, #fa485f 0%, #fa243c 100%)",
          }}
        >
          <Sparkles className="w-8 h-8 text-white" />
        </div>
        <h1 className="text-[32px] font-bold tracking-[-0.03em]">
          欢迎使用 Music Lite
        </h1>
        <p
          className="mt-3 text-[15px] leading-relaxed max-w-[460px] mx-auto"
          style={{ color: "var(--text-secondary)" }}
        >
          登录你的网易云音乐账号，即可同步个人歌单、每日推荐、私人 FM 与 SVIP
          无损音源。也可直接在左上角搜索全网曲库试听。
        </p>
        <div className="mt-8">
          <button
            type="button"
            onClick={() => setLoginOpen(true)}
            className="inline-flex items-center gap-2 px-6 py-3 rounded-xl text-[14.5px] font-semibold text-white shadow-md hover:opacity-95 transition-opacity duration-150"
            style={{ backgroundColor: "var(--accent)" }}
          >
            <LogIn className="w-4 h-4" />
            <span>扫码登录网易云音乐</span>
          </button>
        </div>
      </div>
    );
  }

  const today = new Date();
  const dateLabel = `${today.getMonth() + 1} 月 ${today.getDate()} 日`;
  const dailyCover = dailySongs[0]?.album.picUrl;

  return (
    <div className="px-8 py-6 max-w-[1320px] mx-auto space-y-10">
      {/* Header */}
      <div
        className="flex items-end justify-between pb-4"
        style={{ borderBottom: "1px solid var(--border-subtle)" }}
      >
        <h1 className="text-[32px] font-bold tracking-[-0.03em] leading-none">
          现在就听
        </h1>
        <button
          type="button"
          onClick={() => void refreshAccountData()}
          disabled={discoverLoading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[13px] font-medium hover:bg-[var(--bg-hover)] transition-colors duration-150 disabled:opacity-50"
          style={{ color: "var(--text-secondary)" }}
        >
          <RefreshCw
            className={`w-3.5 h-3.5 ${discoverLoading ? "animate-spin" : ""}`}
          />
          <span>刷新推荐</span>
        </button>
      </div>

      {/* Featured Cards: Daily Songs + Personal FM */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Daily Recommendation Editorial Card */}
        <div
          onClick={() => setRoute({ kind: "daily" })}
          className="group relative h-[196px] rounded-2xl overflow-hidden cursor-pointer flex items-end p-6 shadow-sm"
          style={{ backgroundColor: "var(--bg-card)" }}
        >
          {dailyCover ? (
            <img
              src={resizeCover(dailyCover, 500)}
              alt=""
              className="absolute inset-0 w-full h-full object-cover scale-105 group-hover:scale-110 transition-transform duration-500"
            />
          ) : null}
          <div
            className="absolute inset-0"
            style={{
              background:
                "linear-gradient(135deg, rgba(250,36,60,0.72) 0%, rgba(20,20,26,0.82) 100%)",
            }}
          />
          <div className="relative z-10 flex items-end justify-between w-full gap-4 text-white">
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-white/80 mb-1">
                {dateLabel} · 根据你的听歌口味每日更新
              </div>
              <h2 className="text-[26px] font-bold tracking-[-0.025em]">
                每日歌曲推荐
              </h2>
              <p className="text-[13px] text-white/75 mt-1 tabular-nums">
                今日为你精选 {dailySongs.length} 首歌曲
              </p>
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (dailySongs.length > 0) {
                  playTrackList(dailySongs, 0, false);
                }
              }}
              aria-label="播放每日推荐"
              className="w-12 h-12 rounded-full bg-white text-[#fa243c] flex items-center justify-center shrink-0 shadow-lg hover:scale-105 transition-transform duration-150"
            >
              <Play className="w-5 h-5 ml-0.5" fill="currentColor" />
            </button>
          </div>
        </div>

        {/* Personal FM Card */}
        <div
          onClick={() => {
            setRoute({ kind: "fm" });
            void startPersonalFm();
          }}
          className="group relative h-[196px] rounded-2xl overflow-hidden cursor-pointer flex items-end p-6 shadow-sm"
          style={{
            background:
              "linear-gradient(135deg, #27272c 0%, #16161a 55%, #3c1824 100%)",
          }}
        >
          <div className="relative z-10 flex items-end justify-between w-full gap-4 text-white">
            <div>
              <div className="text-[13px] font-medium text-white/70 mb-1">
                漫游电台 · 持续发现合拍好歌
              </div>
              <h2 className="text-[26px] font-bold tracking-[-0.025em]">
                私人 FM
              </h2>
              <p className="text-[13px] text-white/70 mt-1">
                点击立即开启不间断个性化推荐电台
              </p>
            </div>
            <div
              className="w-12 h-12 rounded-full flex items-center justify-center shrink-0 shadow-lg group-hover:scale-105 transition-transform duration-150"
              style={{ backgroundColor: "#fa2d48" }}
            >
              <Radio className="w-5 h-5 text-white" />
            </div>
          </div>
        </div>
      </section>

      {/* Recommended Playlists Grid */}
      {recommendPlaylists.length > 0 && (
        <section className="space-y-4">
          <h2 className="text-[19px] font-bold tracking-[-0.02em]">
            为你推荐的歌单
          </h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-5">
            {recommendPlaylists.slice(0, 10).map((pl) => (
              <button
                key={pl.id}
                type="button"
                onClick={() => setRoute({ kind: "playlist", id: pl.id })}
                className="group text-left focus:outline-none"
              >
                <div className="relative aspect-square rounded-xl overflow-hidden bg-[var(--bg-card)] shadow-[0_6px_20px_-8px_rgba(0,0,0,0.28)] mb-2.5">
                  <img
                    src={resizeCover(pl.coverImgUrl, 400)}
                    alt={pl.name}
                    loading="lazy"
                    className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                  />
                  <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors duration-200 flex items-end justify-end p-3">
                    <span
                      className="w-9 h-9 rounded-full flex items-center justify-center text-white opacity-0 group-hover:opacity-100 translate-y-1 group-hover:translate-y-0 transition-[opacity,transform] duration-200 shadow-lg"
                      style={{ backgroundColor: "var(--accent)" }}
                    >
                      <Play className="w-4 h-4 ml-0.5" fill="currentColor" />
                    </span>
                  </div>
                </div>
                <div className="text-[13.5px] font-medium leading-snug line-clamp-2">
                  {pl.name}
                </div>
                <div
                  className="text-[12px] mt-0.5 truncate"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {pl.playCount > 0
                    ? `${formatPlayCount(pl.playCount)} 次播放`
                    : pl.creatorName}
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Recent / User Playlists Quick Shelf */}
      {playlists.length > 0 && (
        <section className="space-y-4">
          <h2 className="text-[19px] font-bold tracking-[-0.02em]">
            我的歌单
          </h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-5">
            {playlists.slice(0, 10).map((pl) => (
              <button
                key={pl.id}
                type="button"
                onClick={() => setRoute({ kind: "playlist", id: pl.id })}
                className="group text-left focus:outline-none"
              >
                <div className="relative aspect-square rounded-xl overflow-hidden bg-[var(--bg-card)] shadow-[0_6px_20px_-8px_rgba(0,0,0,0.24)] mb-2.5">
                  <img
                    src={resizeCover(pl.coverImgUrl, 400)}
                    alt={pl.name}
                    loading="lazy"
                    className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                  />
                </div>
                <div className="text-[13.5px] font-medium leading-snug line-clamp-2">
                  {pl.name}
                </div>
                <div
                  className="text-[12px] mt-0.5 tabular-nums"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {pl.trackCount} 首歌曲
                </div>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

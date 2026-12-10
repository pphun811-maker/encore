import type { FormEvent } from "react";
import {
  Compass,
  Heart,
  ListMusic,
  LogIn,
  Music2,
  Radio,
  Search,
  Settings,
  Sparkles,
  X,
} from "lucide-react";
import { resizeCover } from "../lib/format";
import { useAuthStore } from "../store/useAuthStore";
import { useUiStore } from "../store/useUiStore";

export function Sidebar() {
  const user = useAuthStore((s) => s.user);
  const playlists = useAuthStore((s) => s.playlists);

  const route = useUiStore((s) => s.route);
  const setRoute = useUiStore((s) => s.setRoute);
  const searchInput = useUiStore((s) => s.searchInput);
  const setSearchInput = useUiStore((s) => s.setSearchInput);
  const submitSearch = useUiStore((s) => s.submitSearch);
  const setLoginOpen = useUiStore((s) => s.setLoginOpen);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);

  const likedPlaylist = user
    ? playlists.find(
        (p) => p.specialType === 5 || (!p.subscribed && p.creatorId === user.userId),
      )
    : undefined;

  const createdPlaylists = user
    ? playlists.filter(
        (p) =>
          !p.subscribed &&
          p.creatorId === user.userId &&
          p.id !== likedPlaylist?.id,
      )
    : [];

  const subscribedPlaylists = user
    ? playlists.filter((p) => p.subscribed || p.creatorId !== user.userId)
    : [];

  const handleSearch = (e: FormEvent) => {
    e.preventDefault();
    submitSearch(searchInput);
  };

  const navBtnClass = (active: boolean) =>
    `w-full flex items-center gap-2.5 px-2.5 py-[7px] rounded-lg text-[13.5px] transition-colors duration-150 text-left ${
      active
        ? "bg-[var(--bg-active)] text-[var(--accent)] font-semibold"
        : "text-[var(--text-primary)] font-medium hover:bg-[var(--bg-hover)]"
    }`;

  return (
    <aside
      className="w-[248px] shrink-0 h-full flex flex-col select-none"
      style={{
        backgroundColor: "var(--bg-sidebar)",
        borderRight: "1px solid var(--border-subtle)",
      }}
    >
      {/* Brand + Drag area */}
      <div
        data-tauri-drag-region
        className="h-12 px-4 flex items-center gap-2.5 shrink-0"
      >
        <div
          className="w-6 h-6 rounded-[6px] flex items-center justify-center shadow-sm"
          style={{
            background: "linear-gradient(150deg, #fa485f 0%, #fa243c 100%)",
          }}
        >
          <Music2 className="w-3.5 h-3.5 text-white" strokeWidth={2.4} />
        </div>
        <span className="text-[15px] font-semibold tracking-[-0.02em]">
          Music Lite
        </span>
      </div>

      {/* Apple Music style recessed search input */}
      <form onSubmit={handleSearch} className="px-3 pb-3 shrink-0">
        <div
          className="relative flex items-center rounded-lg h-8 px-2.5 transition-colors duration-150 focus-within:ring-2 focus-within:ring-[var(--accent)]/40"
          style={{ backgroundColor: "var(--bg-input)" }}
        >
          <Search
            className="w-3.5 h-3.5 shrink-0 mr-2"
            style={{ color: "var(--text-tertiary)" }}
          />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="搜索歌曲、歌手、歌单"
            aria-label="搜索歌曲、歌手或歌单"
            className="w-full bg-transparent border-0 outline-none text-[13px] placeholder:text-[var(--text-tertiary)] select-text"
            style={{ color: "var(--text-primary)" }}
          />
          {searchInput && (
            <button
              type="button"
              onClick={() => setSearchInput("")}
              aria-label="清空搜索"
              className="p-0.5 rounded hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--text-tertiary)" }}
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      </form>

      {/* Scrollable Source List */}
      <nav
        aria-label="主导航"
        className="flex-1 overflow-y-auto am-scroll px-3 pb-4 space-y-5"
      >
        {/* Discover */}
        <div>
          <div
            className="px-2.5 pb-1.5 text-[11.5px] font-semibold"
            style={{ color: "var(--text-tertiary)" }}
          >
            探索
          </div>
          <div className="space-y-0.5">
            <button
              type="button"
              onClick={() => setRoute({ kind: "discover" })}
              className={navBtnClass(route.kind === "discover")}
            >
              <Compass
                className="w-4 h-4 shrink-0"
                style={{ color: "var(--accent)" }}
              />
              <span className="truncate">现在就听</span>
            </button>
            <button
              type="button"
              onClick={() => setRoute({ kind: "daily" })}
              className={navBtnClass(route.kind === "daily")}
            >
              <Sparkles
                className="w-4 h-4 shrink-0"
                style={{ color: "var(--accent)" }}
              />
              <span className="truncate">每日推荐</span>
            </button>
            <button
              type="button"
              onClick={() => setRoute({ kind: "fm" })}
              className={navBtnClass(route.kind === "fm")}
            >
              <Radio
                className="w-4 h-4 shrink-0"
                style={{ color: "var(--accent)" }}
              />
              <span className="truncate">私人 FM</span>
            </button>
          </div>
        </div>

        {/* Library */}
        {likedPlaylist && (
          <div>
            <div
              className="px-2.5 pb-1.5 text-[11.5px] font-semibold"
              style={{ color: "var(--text-tertiary)" }}
            >
              资料库
            </div>
            <button
              type="button"
              onClick={() =>
                setRoute({ kind: "playlist", id: likedPlaylist.id })
              }
              className={navBtnClass(
                route.kind === "playlist" && route.id === likedPlaylist.id,
              )}
            >
              <Heart
                className="w-4 h-4 shrink-0"
                style={{ color: "var(--accent)" }}
              />
              <span className="truncate">我喜欢的音乐</span>
            </button>
          </div>
        )}

        {/* Created playlists */}
        {createdPlaylists.length > 0 && (
          <div>
            <div
              className="px-2.5 pb-1.5 text-[11.5px] font-semibold"
              style={{ color: "var(--text-tertiary)" }}
            >
              创建的歌单
            </div>
            <div className="space-y-0.5">
              {createdPlaylists.map((pl) => {
                const active = route.kind === "playlist" && route.id === pl.id;
                return (
                  <button
                    key={pl.id}
                    type="button"
                    onClick={() => setRoute({ kind: "playlist", id: pl.id })}
                    className={navBtnClass(active)}
                  >
                    <ListMusic
                      className="w-4 h-4 shrink-0"
                      style={{
                        color: active ? "var(--accent)" : "var(--text-tertiary)",
                      }}
                    />
                    <span className="truncate">{pl.name}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Subscribed playlists */}
        {subscribedPlaylists.length > 0 && (
          <div>
            <div
              className="px-2.5 pb-1.5 text-[11.5px] font-semibold"
              style={{ color: "var(--text-tertiary)" }}
            >
              收藏的歌单
            </div>
            <div className="space-y-0.5">
              {subscribedPlaylists.map((pl) => {
                const active = route.kind === "playlist" && route.id === pl.id;
                return (
                  <button
                    key={pl.id}
                    type="button"
                    onClick={() => setRoute({ kind: "playlist", id: pl.id })}
                    className={navBtnClass(active)}
                  >
                    <ListMusic
                      className="w-4 h-4 shrink-0"
                      style={{
                        color: active ? "var(--accent)" : "var(--text-tertiary)",
                      }}
                    />
                    <span className="truncate">{pl.name}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </nav>

      {/* Account & Settings footer */}
      <div
        className="p-3 shrink-0 flex items-center justify-between gap-2"
        style={{ borderTop: "1px solid var(--border-subtle)" }}
      >
        {user ? (
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="flex items-center gap-2.5 min-w-0 flex-1 p-1.5 rounded-lg hover:bg-[var(--bg-hover)] transition-colors duration-150 text-left"
          >
            <img
              src={resizeCover(user.avatarUrl, 96)}
              alt={user.nickname}
              className="w-7 h-7 rounded-full object-cover shrink-0 bg-[var(--bg-card)]"
            />
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-medium truncate">
                {user.nickname}
              </div>
              <div
                className="text-[11px] truncate"
                style={{ color: "var(--text-tertiary)" }}
              >
                {user.vipType > 0 ? "黑胶会员" : "网易云账号"}
              </div>
            </div>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setLoginOpen(true)}
            className="flex items-center gap-2 flex-1 px-3 py-2 rounded-lg text-[13px] font-medium text-white transition-colors duration-150"
            style={{ backgroundColor: "var(--accent)" }}
          >
            <LogIn className="w-4 h-4" />
            <span>登录网易云账号</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          aria-label="设置"
          title="设置"
          className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 hover:bg-[var(--bg-hover)] transition-colors duration-150"
          style={{ color: "var(--text-secondary)" }}
        >
          <Settings className="w-4 h-4" />
        </button>
      </div>
    </aside>
  );
}

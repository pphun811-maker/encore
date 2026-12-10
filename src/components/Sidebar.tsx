import { useEffect, useRef, type FormEvent } from "react";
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
import { LiquidGlass } from "./LiquidGlass";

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
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onFocusSearch = () => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener("am:focus-search", onFocusSearch);
    return () => window.removeEventListener("am:focus-search", onFocusSearch);
  }, []);

  const likedPlaylist = user
    ? playlists.find(
        (p) =>
          p.specialType === 5 || (!p.subscribed && p.creatorId === user.userId),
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
    `am-pressable w-full flex items-center gap-2.5 px-2.5 h-[34px] rounded-[10px] text-[13.5px] text-left cursor-pointer border ${
      active
        ? "font-semibold text-[var(--accent)]"
        : "border-transparent text-[var(--text-primary)] font-medium hover:bg-[var(--lg-inset-bg)]"
    }`;

  const navBtnStyle = (active: boolean) =>
    active
      ? {
          backgroundColor: "var(--lg-sidebar-active-bg)",
          borderColor: "var(--lg-sidebar-active-border)",
        }
      : undefined;

  return (
    <aside className="absolute left-2 top-2 bottom-2 w-[248px] z-30 select-none">
      <LiquidGlass
        variant="sidebar"
        radius={20}
        reducedTransparency={reducedTransparency}
        className="h-full w-full"
      >
        {/* Brand + Window Drag Region */}
        <div
          data-tauri-drag-region
          className="h-[50px] px-4 flex items-center gap-2.5 shrink-0"
        >
          <div
            data-tauri-drag-region
            className="w-[26px] h-[26px] rounded-[7px] flex items-center justify-center shrink-0"
            style={{
              background:
                "linear-gradient(155deg, #ff546b 0%, #fa233b 62%, #dc1931 100%)",
              boxShadow:
                "inset 0 1px 0 rgba(255,255,255,0.42), 0 4px 10px -2px rgba(250,35,59,0.45)",
            }}
          >
            <Music2 className="w-3.5 h-3.5 text-white" strokeWidth={2.5} />
          </div>
          <span
            data-tauri-drag-region
            className="text-[15.5px] font-semibold tracking-[-0.028em]"
          >
            Music Lite
          </span>
        </div>

        {/* Capsule Search Input (pure translucent inset — NO nested backdrop-filter) */}
        <form onSubmit={handleSearch} className="px-3 pb-3 shrink-0">
          <div
            className="group relative flex items-center rounded-full h-[34px] px-3 transition-[background-color,border-color,box-shadow] duration-150 focus-within:ring-2 focus-within:ring-[var(--accent)]/40"
            style={{
              backgroundColor: "var(--lg-inset-bg)",
              border: "1px solid var(--lg-inset-border)",
            }}
          >
            <Search
              className="w-3.5 h-3.5 shrink-0 mr-2"
              style={{ color: "var(--text-tertiary)" }}
            />
            <input
              ref={searchInputRef}
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="搜索"
              aria-label="搜索歌曲、歌手或歌单"
              className="w-full bg-transparent border-0 outline-none focus-visible:outline-none text-[13px] placeholder:text-[var(--text-tertiary)] select-text"
              style={{ color: "var(--text-primary)" }}
            />
            {searchInput ? (
              <button
                type="button"
                onClick={() => setSearchInput("")}
                aria-label="清空搜索"
                className="p-0.5 rounded-full hover:bg-[var(--lg-inset-bg-hover)] cursor-pointer transition-colors duration-150"
                style={{ color: "var(--text-tertiary)" }}
              >
                <X className="w-3 h-3" />
              </button>
            ) : (
              <kbd
                aria-hidden="true"
                className="text-[10.5px] font-medium px-1.5 py-0.5 rounded-full shrink-0 opacity-65 group-focus-within:opacity-0 transition-opacity duration-150 pointer-events-none"
                style={{
                  color: "var(--text-tertiary)",
                  backgroundColor: "var(--lg-inset-bg)",
                }}
              >
                Ctrl K
              </kbd>
            )}
          </div>
        </form>

        {/* Scrollable Apple Music Source List */}
        <nav
          aria-label="主导航"
          className="flex-1 min-h-0 overflow-y-auto am-scroll px-2.5 pb-3 space-y-4"
        >
          {/* Discover */}
          <div>
            <div
              className="px-2.5 pb-1.5 text-[11.5px] font-semibold tracking-[-0.01em]"
              style={{ color: "var(--text-tertiary)" }}
            >
              探索
            </div>
            <div className="space-y-0.5">
              <button
                type="button"
                onClick={() => setRoute({ kind: "discover" })}
                className={navBtnClass(route.kind === "discover")}
                style={navBtnStyle(route.kind === "discover")}
              >
                <Compass
                  className="w-[17px] h-[17px] shrink-0"
                  style={{ color: "var(--accent)" }}
                />
                <span className="truncate">现在就听</span>
              </button>
              <button
                type="button"
                onClick={() => setRoute({ kind: "daily" })}
                className={navBtnClass(route.kind === "daily")}
                style={navBtnStyle(route.kind === "daily")}
              >
                <Sparkles
                  className="w-[17px] h-[17px] shrink-0"
                  style={{ color: "var(--accent)" }}
                />
                <span className="truncate">每日推荐</span>
              </button>
              <button
                type="button"
                onClick={() => setRoute({ kind: "fm" })}
                className={navBtnClass(route.kind === "fm")}
                style={navBtnStyle(route.kind === "fm")}
              >
                <Radio
                  className="w-[17px] h-[17px] shrink-0"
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
                className="px-2.5 pb-1.5 text-[11.5px] font-semibold tracking-[-0.01em]"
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
                style={navBtnStyle(
                  route.kind === "playlist" && route.id === likedPlaylist.id,
                )}
              >
                <Heart
                  className="w-[17px] h-[17px] shrink-0"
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
                className="px-2.5 pb-1.5 text-[11.5px] font-semibold tracking-[-0.01em]"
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
                      style={navBtnStyle(active)}
                    >
                      {pl.coverImgUrl ? (
                        <img
                          src={resizeCover(pl.coverImgUrl, 64)}
                          alt=""
                          loading="lazy"
                          className="w-[22px] h-[22px] rounded-[5px] object-cover shrink-0 bg-[var(--bg-card)] shadow-[0_1px_3px_rgba(0,0,0,0.18)]"
                        />
                      ) : (
                        <ListMusic
                          className="w-4 h-4 shrink-0"
                          style={{
                            color: active
                              ? "var(--accent)"
                              : "var(--text-tertiary)",
                          }}
                        />
                      )}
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
                className="px-2.5 pb-1.5 text-[11.5px] font-semibold tracking-[-0.01em]"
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
                      style={navBtnStyle(active)}
                    >
                      {pl.coverImgUrl ? (
                        <img
                          src={resizeCover(pl.coverImgUrl, 64)}
                          alt=""
                          loading="lazy"
                          className="w-[22px] h-[22px] rounded-[5px] object-cover shrink-0 bg-[var(--bg-card)] shadow-[0_1px_3px_rgba(0,0,0,0.18)]"
                        />
                      ) : (
                        <ListMusic
                          className="w-4 h-4 shrink-0"
                          style={{
                            color: active
                              ? "var(--accent)"
                              : "var(--text-tertiary)",
                          }}
                        />
                      )}
                      <span className="truncate">{pl.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </nav>

        {/* Account & Settings Footer */}
        <div
          className="p-2.5 shrink-0 flex items-center justify-between gap-1.5"
          style={{ borderTop: "1px solid var(--border-subtle)" }}
        >
          {user ? (
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="am-pressable flex items-center gap-2.5 min-w-0 flex-1 px-2 py-1.5 rounded-[12px] hover:bg-[var(--lg-inset-bg)] text-left cursor-pointer"
            >
              <img
                src={resizeCover(user.avatarUrl, 96)}
                alt={user.nickname}
                className="w-7 h-7 rounded-full object-cover shrink-0 bg-[var(--bg-card)] ring-1 ring-black/10"
              />
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-semibold truncate leading-tight">
                  {user.nickname}
                </div>
                <div
                  className="text-[11px] truncate mt-0.5"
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
              className="am-pressable flex items-center justify-center gap-2 flex-1 h-[36px] px-3 rounded-full text-[13px] font-semibold text-white cursor-pointer"
              style={{
                background:
                  "linear-gradient(180deg, #ff475f 0%, var(--accent) 100%)",
                boxShadow:
                  "inset 0 1px 0 rgba(255,255,255,0.28), 0 6px 14px -4px rgba(250,35,59,0.45)",
              }}
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>登录网易云账号</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            aria-label="设置"
            title="设置"
            className="am-pressable w-8 h-8 rounded-full flex items-center justify-center shrink-0 hover:bg-[var(--lg-inset-bg)] cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </LiquidGlass>
    </aside>
  );
}

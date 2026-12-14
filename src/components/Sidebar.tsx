import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ChevronDown,
  ChevronUp,
  FolderOpen,
  LogIn,
  Search,
  Settings,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import { resizeCover } from "../lib/format";
import { isLocalTrack } from "../lib/track";
import { useAuthStore } from "../store/useAuthStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import {
  AmDailyIcon,
  AmHeartIcon,
  AmListenNowIcon,
  AmPlaylistIcon,
  AmRadioIcon,
} from "./AppleMusicIcons";
import { LiquidGlass } from "./LiquidGlass";

/** Must match --dur-slower in index.css (the geometry transition below). */
const SIDEBAR_MORPH_MS = 400;

export function Sidebar() {
  const { t } = useI18n();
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
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const setSidebarCollapsed = useUiStore((s) => s.setSidebarCollapsed);
  const toggleSidebarCollapsed = useUiStore((s) => s.toggleSidebarCollapsed);

  const sourcePlaylistId = usePlayerStore((s) => s.sourcePlaylistId);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const currentTrack = usePlayerStore((s) => s.queue[s.currentIndex] ?? null);
  const localPlaying = isPlaying && isLocalTrack(currentTrack);

  const [createdCollapsed, setCreatedCollapsed] = useState(false);
  const [subscribedCollapsed, setSubscribedCollapsed] = useState(false);

  // While the panel morphs between sidebar and pill the glass runs in a cheap
  // fixed-blur mode: backdrop-filter cannot be composited, so animating a
  // full-height glass surface re-blurs it every frame, and the sidebar/pill
  // tier switch also rebuilds the SVG refraction graph mid-flight.
  const [glassMorphing, setGlassMorphing] = useState(false);
  const [morphSeq, setMorphSeq] = useState(0);
  const [prevCollapsed, setPrevCollapsed] = useState(sidebarCollapsed);
  const asideRef = useRef<HTMLElement | null>(null);

  // Flag the morph during rendering, not in an effect: React re-renders immediately and discards
  // the first pass without running its effects, so LiquidGlass never creates a refraction instance
  // at the old size on the frame the toggle happens.
  if (prevCollapsed !== sidebarCollapsed) {
    setPrevCollapsed(sidebarCollapsed);
    setGlassMorphing(true);
    setMorphSeq((n) => n + 1);
  }

  // Safety net only: the real end comes from the transitionend listener below. Re-armed on every
  // toggle so a second collapse cannot be cut short by the first one's timer.
  useEffect(() => {
    if (!glassMorphing) return;
    const timer = window.setTimeout(
      () => setGlassMorphing(false),
      SIDEBAR_MORPH_MS + 60,
    );
    return () => window.clearTimeout(timer);
  }, [glassMorphing, morphSeq]);

  useEffect(() => {
    const aside = asideRef.current;
    if (!aside) return;
    const onTransitionEnd = (e: TransitionEvent) => {
      if (e.target !== aside) return;
      if (e.propertyName !== "width" && e.propertyName !== "height") return;
      setGlassMorphing(false);
    };
    aside.addEventListener("transitionend", onTransitionEnd);
    return () => aside.removeEventListener("transitionend", onTransitionEnd);
  }, []);

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onFocusSearch = () => {
      if (useUiStore.getState().sidebarCollapsed) {
        useUiStore.getState().setSidebarCollapsed(false);
        window.setTimeout(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        }, 120);
        return;
      }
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
    `am-pressable w-full flex items-center gap-2.5 px-2.5 h-[34px] rounded-[14px] text-[13.5px] text-left cursor-pointer border ${
      active
        ? "font-semibold text-[var(--accent)]"
        : "border-transparent text-[var(--text-primary)] font-medium hover:bg-[var(--lg-inset-bg)]"
    }`;

  const playlistBtnClass = (active: boolean) =>
    `am-pressable w-full flex items-center gap-2.5 px-2 py-1.5 rounded-[14px] text-left cursor-pointer border ${
      active
        ? "text-[var(--accent)]"
        : "border-transparent text-[var(--text-primary)] hover:bg-[var(--lg-inset-bg)]"
    }`;

  const navBtnStyle = (active: boolean) =>
    active
      ? {
          backgroundColor: "var(--lg-sidebar-active-bg)",
          borderColor: "var(--lg-sidebar-active-border)",
        }
      : undefined;

  return (
    <aside
      aria-label={t("nav.sidebarAria")}
      ref={asideRef}
      data-glass-morph={glassMorphing ? "true" : undefined}
      className="absolute z-30 select-none transition-[width,height,left,top]"
      style={{
        left: sidebarCollapsed ? "12px" : "8px",
        top: sidebarCollapsed ? "11px" : "8px",
        width: sidebarCollapsed ? "112px" : "256px",
        height: sidebarCollapsed ? "34px" : "calc(100vh - 16px)",
        transitionDuration: `${SIDEBAR_MORPH_MS}ms`,
        transitionTimingFunction: "var(--ease-standard)",
      }}
    >
      <LiquidGlass
        variant={sidebarCollapsed ? "pill" : "sidebar"}
        radius={sidebarCollapsed ? 999 : 20}
        pressSquish={sidebarCollapsed}
        reducedTransparency={reducedTransparency}
        gaussianGlass={gaussianGlass}
        suspendRefraction={glassMorphing}
        className="h-full w-full"
      >
        {sidebarCollapsed ? (
          <div className="h-full flex items-center px-1 gap-0.5">
            <button
              type="button"
              onClick={() => setSidebarCollapsed(false)}
              aria-label={t("nav.expandSidebar")}
              title={t("nav.expandSidebarTitle")}
              className="am-pressable flex-1 h-7 px-2 rounded-full flex items-center justify-center gap-1 text-[12.5px] font-semibold hover:bg-[var(--lg-inset-bg)] cursor-pointer"
              style={{ color: "var(--text-primary)" }}
            >
              <ChevronDown className="w-3.5 h-3.5 shrink-0" strokeWidth={2.3} />
              <span>{t("nav.menu")}</span>
            </button>
            <div
              aria-hidden="true"
              className="w-px h-3.5 shrink-0"
              style={{ backgroundColor: "var(--border-subtle)" }}
            />
            <button
              type="button"
              onClick={() => {
                setSidebarCollapsed(false);
                window.setTimeout(() => {
                  searchInputRef.current?.focus();
                  searchInputRef.current?.select();
                }, 140);
              }}
              aria-label={t("nav.search")}
              title={t("nav.search")}
              className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] cursor-pointer shrink-0"
              style={{ color: "var(--text-secondary)" }}
            >
              <Search className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <>
            {/* Top Search Capsule + Upward Roll-Up Toggle (brand icon & name removed) */}
            <div
              data-tauri-drag-region
              className="pt-3 px-3 pb-3 flex items-center gap-1.5 shrink-0"
            >
              <form onSubmit={handleSearch} className="flex-1 min-w-0">
                <div
                  className="group relative flex items-center rounded-full h-[34px] px-3 transition-[background-color,border-color,box-shadow] duration-150"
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
                    placeholder={t("nav.search")}
                    aria-label={t("nav.searchAria")}
                    className="am-no-focus-ring w-full bg-transparent border-0 outline-none text-[13px] placeholder:text-[var(--text-tertiary)] select-text"
                    style={{ color: "var(--text-primary)" }}
                  />
                  {searchInput && (
                    <button
                      type="button"
                      onClick={() => setSearchInput("")}
                      aria-label={t("nav.clearSearch")}
                      className="p-0.5 rounded-full hover:bg-[var(--lg-inset-bg-hover)] cursor-pointer transition-colors duration-150"
                      style={{ color: "var(--text-tertiary)" }}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </form>

              <button
                type="button"
                onClick={toggleSidebarCollapsed}
                aria-label={t("nav.collapseSidebar")}
                title={t("nav.collapseSidebarTitle")}
                className="am-pressable w-[32px] h-[32px] rounded-full flex items-center justify-center shrink-0 hover:bg-[var(--lg-inset-bg-hover)] cursor-pointer"
                style={{
                  backgroundColor: "var(--lg-inset-bg)",
                  color: "var(--text-secondary)",
                }}
              >
                <ChevronUp className="w-4 h-4" strokeWidth={2.2} />
              </button>
            </div>

        {/* Scrollable Apple Music Source List (inset hover-reveal scrollbar, never touches rounded edges) */}
        <nav
          aria-label={t("nav.mainNavAria")}
          className="flex-1 min-h-0 overflow-y-auto am-scroll am-scroll-compact pl-2.5 pr-1.5 mr-1 pb-3 space-y-4"
        >
          {/* Discover */}
          <div>
            <div
              className="px-2.5 pb-1.5 text-[11.5px] font-semibold tracking-[-0.01em]"
              style={{ color: "var(--text-tertiary)" }}
            >
              {t("nav.browse")}
            </div>
            <div className="space-y-0.5">
              <button
                type="button"
                onClick={() => setRoute({ kind: "discover" })}
                className={navBtnClass(route.kind === "discover")}
                style={navBtnStyle(route.kind === "discover")}
              >
                <AmListenNowIcon
                  className="w-[17px] h-[17px] shrink-0"
                  style={{ color: "var(--accent)" }}
                />
                <span className="truncate">{t("nav.discover")}</span>
              </button>
              <button
                type="button"
                onClick={() => setRoute({ kind: "daily" })}
                className={navBtnClass(route.kind === "daily")}
                style={navBtnStyle(route.kind === "daily")}
              >
                <AmDailyIcon
                  className="w-[17px] h-[17px] shrink-0"
                  style={{ color: "var(--accent)" }}
                />
                <span className="truncate">{t("nav.daily")}</span>
              </button>
              <button
                type="button"
                onClick={() => setRoute({ kind: "fm" })}
                className={navBtnClass(route.kind === "fm")}
                style={navBtnStyle(route.kind === "fm")}
              >
                <AmRadioIcon
                  className="w-[17px] h-[17px] shrink-0"
                  style={{ color: "var(--accent)" }}
                />
                <span className="truncate">{t("nav.fm")}</span>
              </button>
            </div>
          </div>

          {/* Library */}
          <div>
            <div
              className="px-2.5 pb-1.5 text-[11.5px] font-semibold tracking-[-0.01em]"
              style={{ color: "var(--text-tertiary)" }}
            >
              {t("nav.library")}
            </div>
            <button
              type="button"
              onClick={() => setRoute({ kind: "local" })}
              className={navBtnClass(route.kind === "local")}
              style={navBtnStyle(route.kind === "local")}
            >
              <FolderOpen
                className="w-[17px] h-[17px] shrink-0"
                style={{ color: "var(--accent)" }}
              />
              <span className="truncate flex-1">{t("nav.local")}</span>
              {localPlaying && (
                <span
                  aria-label={t("nav.playingLocal")}
                  className="flex items-end gap-[2px] h-3 shrink-0"
                >
                  <span
                    className="w-[2px] h-full rounded-full am-eq-bar"
                    style={{
                      backgroundColor: "var(--accent)",
                      animationDelay: "0ms",
                    }}
                  />
                  <span
                    className="w-[2px] h-full rounded-full am-eq-bar"
                    style={{
                      backgroundColor: "var(--accent)",
                      animationDelay: "200ms",
                    }}
                  />
                  <span
                    className="w-[2px] h-full rounded-full am-eq-bar"
                    style={{
                      backgroundColor: "var(--accent)",
                      animationDelay: "380ms",
                    }}
                  />
                </span>
              )}
            </button>
            {likedPlaylist && (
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
                <AmHeartIcon
                  filled
                  className="w-[17px] h-[17px] shrink-0"
                  style={{ color: "var(--accent)" }}
                />
                <span className="truncate flex-1">{t("nav.likedSongs")}</span>
                {isPlaying && sourcePlaylistId === likedPlaylist.id && (
                  <span
                    aria-label={t("common.playing")}
                    className="flex items-end gap-[2px] h-3 shrink-0"
                  >
                    <span
                      className="w-[2px] h-full rounded-full am-eq-bar"
                      style={{ backgroundColor: "var(--accent)", animationDelay: "0ms" }}
                    />
                    <span
                      className="w-[2px] h-full rounded-full am-eq-bar"
                      style={{ backgroundColor: "var(--accent)", animationDelay: "200ms" }}
                    />
                    <span
                      className="w-[2px] h-full rounded-full am-eq-bar"
                      style={{ backgroundColor: "var(--accent)", animationDelay: "380ms" }}
                    />
                  </span>
                )}
              </button>
            )}
          </div>

          {/* Created playlists (collapsible Apple Music sidebar group) */}
          {createdPlaylists.length > 0 && (
            <div>
              <button
                type="button"
                onClick={() => setCreatedCollapsed((v) => !v)}
                aria-expanded={!createdCollapsed}
                className="w-full px-2.5 pb-1.5 flex items-center justify-between text-[11.5px] font-semibold tracking-[-0.01em] hover:opacity-90 cursor-pointer"
                style={{ color: "var(--text-tertiary)" }}
              >
                <span>{t("nav.createdPlaylists")}</span>
                <ChevronDown
                  className={`w-3.5 h-3.5 transition-transform duration-200 ${
                    createdCollapsed ? "-rotate-90" : "rotate-0"
                  }`}
                />
              </button>
              {!createdCollapsed && (
                <div className="space-y-1">
                  {createdPlaylists.map((pl) => {
                    const active = route.kind === "playlist" && route.id === pl.id;
                    const playingThis = isPlaying && sourcePlaylistId === pl.id;
                    return (
                      <button
                        key={pl.id}
                        type="button"
                        onClick={() => setRoute({ kind: "playlist", id: pl.id })}
                        className={playlistBtnClass(active)}
                        style={navBtnStyle(active)}
                      >
                        {pl.coverImgUrl ? (
                          <span className="am-cover-hairline block w-[36px] h-[36px] rounded-[10px] overflow-hidden shrink-0 bg-[var(--bg-card)] shadow-[0_3px_8px_-2px_rgba(0,0,0,0.28)]">
                            <img
                              src={resizeCover(pl.coverImgUrl, 96)}
                              alt=""
                              loading="lazy"
                              className="w-full h-full object-cover"
                            />
                          </span>
                        ) : (
                          <span className="w-[36px] h-[36px] rounded-[10px] flex items-center justify-center shrink-0 bg-[var(--lg-inset-bg)]">
                            <AmPlaylistIcon
                              className="w-4 h-4"
                              style={{
                                color: active
                                  ? "var(--accent)"
                                  : "var(--text-tertiary)",
                              }}
                            />
                          </span>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-medium truncate leading-snug">
                            {pl.name}
                          </div>
                          <div
                            className="text-[11px] truncate tabular-nums mt-0.5"
                            style={{ color: "var(--text-tertiary)" }}
                          >
                            {t("common.songsCount", { count: pl.trackCount })}
                          </div>
                        </div>
                        {playingThis && (
                          <span
                            aria-label={t("common.playing")}
                            className="flex items-end gap-[2px] h-3 shrink-0"
                          >
                            <span
                              className="w-[2px] h-full rounded-full am-eq-bar"
                              style={{ backgroundColor: "var(--accent)", animationDelay: "0ms" }}
                            />
                            <span
                              className="w-[2px] h-full rounded-full am-eq-bar"
                              style={{ backgroundColor: "var(--accent)", animationDelay: "200ms" }}
                            />
                            <span
                              className="w-[2px] h-full rounded-full am-eq-bar"
                              style={{ backgroundColor: "var(--accent)", animationDelay: "380ms" }}
                            />
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Subscribed playlists (collapsible Apple Music sidebar group) */}
          {subscribedPlaylists.length > 0 && (
            <div>
              <button
                type="button"
                onClick={() => setSubscribedCollapsed((v) => !v)}
                aria-expanded={!subscribedCollapsed}
                className="w-full px-2.5 pb-1.5 flex items-center justify-between text-[11.5px] font-semibold tracking-[-0.01em] hover:opacity-90 cursor-pointer"
                style={{ color: "var(--text-tertiary)" }}
              >
                <span>{t("nav.subscribedPlaylists")}</span>
                <ChevronDown
                  className={`w-3.5 h-3.5 transition-transform duration-200 ${
                    subscribedCollapsed ? "-rotate-90" : "rotate-0"
                  }`}
                />
              </button>
              {!subscribedCollapsed && (
                <div className="space-y-1">
                  {subscribedPlaylists.map((pl) => {
                    const active = route.kind === "playlist" && route.id === pl.id;
                    const playingThis = isPlaying && sourcePlaylistId === pl.id;
                    return (
                      <button
                        key={pl.id}
                        type="button"
                        onClick={() => setRoute({ kind: "playlist", id: pl.id })}
                        className={playlistBtnClass(active)}
                        style={navBtnStyle(active)}
                      >
                        {pl.coverImgUrl ? (
                          <span className="am-cover-hairline block w-[36px] h-[36px] rounded-[10px] overflow-hidden shrink-0 bg-[var(--bg-card)] shadow-[0_3px_8px_-2px_rgba(0,0,0,0.28)]">
                            <img
                              src={resizeCover(pl.coverImgUrl, 96)}
                              alt=""
                              loading="lazy"
                              className="w-full h-full object-cover"
                            />
                          </span>
                        ) : (
                          <span className="w-[36px] h-[36px] rounded-[10px] flex items-center justify-center shrink-0 bg-[var(--lg-inset-bg)]">
                            <AmPlaylistIcon
                              className="w-4 h-4"
                              style={{
                                color: active
                                  ? "var(--accent)"
                                  : "var(--text-tertiary)",
                              }}
                            />
                          </span>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-medium truncate leading-snug">
                            {pl.name}
                          </div>
                          <div
                            className="text-[11px] truncate tabular-nums mt-0.5"
                            style={{ color: "var(--text-tertiary)" }}
                          >
                            {t("common.songsCount", { count: pl.trackCount })}
                          </div>
                        </div>
                        {playingThis && (
                          <span
                            aria-label={t("common.playing")}
                            className="flex items-end gap-[2px] h-3 shrink-0"
                          >
                            <span
                              className="w-[2px] h-full rounded-full am-eq-bar"
                              style={{ backgroundColor: "var(--accent)", animationDelay: "0ms" }}
                            />
                            <span
                              className="w-[2px] h-full rounded-full am-eq-bar"
                              style={{ backgroundColor: "var(--accent)", animationDelay: "200ms" }}
                            />
                            <span
                              className="w-[2px] h-full rounded-full am-eq-bar"
                              style={{ backgroundColor: "var(--accent)", animationDelay: "380ms" }}
                            />
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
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
              className="am-pressable flex items-center gap-2.5 min-w-0 flex-1 px-2 py-1.5 rounded-[14px] hover:bg-[var(--lg-inset-bg)] text-left cursor-pointer"
            >
              <img
                src={resizeCover(user.avatarUrl, 96)}
                alt={user.nickname}
                className="w-7 h-7 rounded-full object-cover shrink-0 bg-[var(--bg-card)] ring-1 ring-black/10"
              />
              <div className="min-w-0 flex-1 text-[13px] font-semibold truncate leading-tight">
                {user.nickname}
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
              <span>{t("nav.signInAccount")}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            aria-label={t("nav.settings")}
            title={t("nav.settings")}
            className="am-pressable w-8 h-8 rounded-full flex items-center justify-center shrink-0 hover:bg-[var(--lg-inset-bg)] cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
          </>
        )}
      </LiquidGlass>
    </aside>
  );
}

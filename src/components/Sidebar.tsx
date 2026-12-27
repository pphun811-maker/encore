import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type PointerEvent,
  type ReactNode,
  type SetStateAction,
} from "react";
import {
  ChevronDown,
  ChevronUp,
  Disc3,
  FolderOpen,
  LogIn,
  Plus,
  Search,
  Settings,
} from "lucide-react";
import { useI18n } from "../i18n";
import { useAnimatedPresence } from "../hooks/useAnimatedPresence";
import { MOTION_EXIT_BUFFER_MS, MOTION_MS } from "../lib/motion";
import { sortPlaylists } from "../lib/playlistOrder";
import { resizeCover } from "../lib/format";
import type { PlaylistSummary } from "../types/music";
import { useScrollEdges } from "../lib/useScrollEdges";
import { useAuthStore } from "../store/useAuthStore";
import { guardManualNextList } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import {
  AmDailyIcon,
  AmHeartIcon,
  AmListenNowIcon,
  AmPlaylistIcon,
  AmRadioIcon,
} from "./AppleMusicIcons";
import { LiquidGlass } from "./LiquidGlass";
import { SidebarAura } from "./SidebarAura";
import { SidebarSearchBox } from "./SidebarSearchBox";

/** Must match --dur-slower in index.css (the geometry transition below). */
const SIDEBAR_MORPH_MS = 400;

/**
 * Collapsible playlist list with a measured grid-row transition. The list is
 * unmounted once the collapse finishes so hidden rows keep no DOM work alive.
 * `initiallyVisible` avoids an open-on-mount animation for the default state.
 */
function SidebarPlaylistList({
  open,
  children,
}: {
  open: boolean;
  children: ReactNode;
}) {
  const presence = useAnimatedPresence(
    open,
    MOTION_MS.base + MOTION_EXIT_BUFFER_MS,
    true,
  );
  if (!presence.mounted) return null;
  return (
    <div
      className="am-sidebar-collapsible"
      data-open={presence.visible ? "true" : "false"}
      aria-hidden={!presence.visible || undefined}
    >
      <div className="am-sidebar-collapsible-inner">{children}</div>
    </div>
  );
}

export function Sidebar() {
  const { t } = useI18n();
  const user = useAuthStore((s) => s.user);
  const playlists = useAuthStore((s) => s.playlists);
  const qqUser = useAuthStore((s) => s.qqUser);
  const qqPlaylists = useAuthStore((s) => s.qqPlaylists);
  const amUser = useAuthStore((s) => s.amUser);
  const amPlaylists = useAuthStore((s) => s.amPlaylists);

  const route = useUiStore((s) => s.route);
  const setRoute = useUiStore((s) => s.setRoute);
  const setLoginOpen = useUiStore((s) => s.setLoginOpen);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const setPlaylistCreateOpen = useUiStore((s) => s.setPlaylistCreateOpen);
  const openPlaylistMenu = useUiStore((s) => s.openPlaylistMenu);
  const showToast = useUiStore((s) => s.showToast);
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);
  const playlistSortMode = useUiStore((s) => s.settings.playlistSortMode);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const setSidebarCollapsed = useUiStore((s) => s.setSidebarCollapsed);
  const toggleSidebarCollapsed = useUiStore((s) => s.toggleSidebarCollapsed);

  const [createdCollapsed, setCreatedCollapsed] = useState(false);
  const [subscribedCollapsed, setSubscribedCollapsed] = useState(false);
  const [qqCreatedCollapsed, setQqCreatedCollapsed] = useState(false);
  const [qqSubscribedCollapsed, setQqSubscribedCollapsed] = useState(false);
  const [amCreatedCollapsed, setAmCreatedCollapsed] = useState(false);
  const [amSubscribedCollapsed, setAmSubscribedCollapsed] = useState(false);

  // While the panel morphs between sidebar and pill only the geometry can interpolate — the two
  // states render different trees — so the tree being left is kept for one short cross-dissolve
  // (`.am-sidebar-exit`, see index.css) while the destination tree is already mounted and live
  // underneath it. The same flag also holds the *material* still: the sidebar ⇄ pill identity switch
  // waits until the box is small instead of tearing down the glass on a still full-height panel.
  const [glassMorphing, setGlassMorphing] = useState(false);
  const [morphSeq, setMorphSeq] = useState(0);
  const [prevCollapsed, setPrevCollapsed] = useState(sidebarCollapsed);
  const asideRef = useRef<HTMLElement | null>(null);

  // Flag the morph during rendering, not in an effect: React re-renders immediately and discards
  // the first pass without running its effects, so the material never switches a frame late.
  if (prevCollapsed !== sidebarCollapsed) {
    setPrevCollapsed(sidebarCollapsed);
    setGlassMorphing(true);
    setMorphSeq((n) => n + 1);
  }

  // The pill material is only correct once the box is small. Collapsing keeps the sidebar material
  // for the whole shrink (switching it on a still full-height panel makes the elevation, tint and
  // refraction graph jump in one frame); expanding switches back while the box is still 112×34.
  const pillMode = sidebarCollapsed && !glassMorphing;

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
      // A rapid second Ctrl+B ends the first transition's run early, and the end of a morph is now
      // also the frame the tree swaps — so only accept the event once the box actually sits at the
      // width its state asks for. A stale event mid-flight is ignored and the new morph keeps going.
      const targetWidth = useUiStore.getState().sidebarCollapsed ? 112 : 256;
      if (Math.abs(aside.offsetWidth - targetWidth) > 1) return;
      setGlassMorphing(false);
    };
    aside.addEventListener("transitionend", onTransitionEnd);
    return () => aside.removeEventListener("transitionend", onTransitionEnd);
  }, []);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const navRef = useRef<HTMLElement | null>(null);
  const navBottomPinUntilRef = useRef(0);
  const navBottomPinRafRef = useRef(0);

  // 展开/收起歌单分组前如果导航栏已经滚到底部，则在这段过渡期间持续把
  // scrollTop 钉在底部，避免上方分组展开后视图离开底部。
  const pinNavToBottomIfAtBottom = () => {
    const el = navRef.current;
    if (!el) return;
    const max = el.scrollHeight - el.clientHeight;
    const atBottom = max <= 1 || el.scrollTop >= max - 1;
    if (!atBottom) return;
    navBottomPinUntilRef.current = performance.now() + 420;
    if (navBottomPinRafRef.current) return;
    const tick = () => {
      const node = navRef.current;
      if (!node) {
        navBottomPinRafRef.current = 0;
        return;
      }
      const maxNow = Math.max(0, node.scrollHeight - node.clientHeight);
      if (Math.abs(maxNow - node.scrollTop) > 0.5) {
        node.scrollTop = maxNow;
      }
      if (performance.now() < navBottomPinUntilRef.current) {
        navBottomPinRafRef.current = window.requestAnimationFrame(tick);
      } else {
        navBottomPinRafRef.current = 0;
      }
    };
    navBottomPinRafRef.current = window.requestAnimationFrame(tick);
  };

  const togglePlaylistGroup = (
    setCollapsed: Dispatch<SetStateAction<boolean>>,
  ) => {
    pinNavToBottomIfAtBottom();
    setCollapsed((v) => !v);
  };

  useEffect(
    () => () => {
      if (navBottomPinRafRef.current) {
        window.cancelAnimationFrame(navBottomPinRafRef.current);
        navBottomPinRafRef.current = 0;
      }
    },
    [],
  );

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

  // 歌单列表统一遵循设置：保留网易云默认顺序，或按创建时间从新到旧排列。
  // Memoized so unrelated Sidebar re-renders (playback state, morphs, etc.) do
  // not re-filter and re-sort every playlist on every commit.
  const { likedPlaylist, createdPlaylists, subscribedPlaylists } = useMemo(() => {
    if (!user) {
      return {
        likedPlaylist: undefined,
        createdPlaylists: [] as PlaylistSummary[],
        subscribedPlaylists: [] as PlaylistSummary[],
      };
    }
    const liked = playlists.find(
      (p) =>
        p.specialType === 5 || (!p.subscribed && p.creatorId === user.userId),
    );
    return {
      likedPlaylist: liked,
      createdPlaylists: sortPlaylists(
        playlists.filter(
          (p) =>
            !p.subscribed &&
            p.creatorId === user.userId &&
            p.id !== liked?.id,
        ),
        playlistSortMode,
      ),
      subscribedPlaylists: sortPlaylists(
        playlists.filter(
          (p) => p.subscribed || p.creatorId !== user.userId,
        ),
        playlistSortMode,
      ),
    };
  }, [playlists, user, playlistSortMode]);

  const { qqLikedPlaylist, qqCreatedPlaylists, qqSubscribedPlaylists } =
    useMemo(() => {
      if (!qqUser) {
        return {
          qqLikedPlaylist: undefined as PlaylistSummary | undefined,
          qqCreatedPlaylists: [] as PlaylistSummary[],
          qqSubscribedPlaylists: [] as PlaylistSummary[],
        };
      }
      const liked = qqPlaylists.find((p) => p.specialType === 5);
      return {
        qqLikedPlaylist: liked,
        qqCreatedPlaylists: qqPlaylists.filter(
          (p) => !p.subscribed && p.id !== liked?.id,
        ),
        qqSubscribedPlaylists: qqPlaylists.filter((p) => p.subscribed),
      };
    }, [qqPlaylists, qqUser]);

  const { amCreatedPlaylists, amSubscribedPlaylists } = useMemo(() => {
    if (!amUser) {
      return {
        amCreatedPlaylists: [] as PlaylistSummary[],
        amSubscribedPlaylists: [] as PlaylistSummary[],
      };
    }
    return {
      amCreatedPlaylists: amPlaylists.filter((p) => !p.subscribed),
      amSubscribedPlaylists: amPlaylists.filter((p) => p.subscribed),
    };
  }, [amPlaylists, amUser]);

  // Same edge-driven fade as the queue drawer (`.am-queue-mask`), not a second
  // gradient of our own. The revision has to carry every change the observed
  // element cannot see as a resize: the nav unmounts in the pill state, so the
  // collapsed flag forces a re-bind, and the group counts / disclosure states
  // cover content arriving without a scroll event. (During a morph the leaving
  // tree's copy also carries `navRef` — it is `aria-hidden`, inert and unmounted
  // with the morph, and the expanded tree re-binds through this same revision.)
  const navEdges = useScrollEdges(
    navRef,
    `${sidebarCollapsed}-${createdPlaylists.length}-${subscribedPlaylists.length}-${createdCollapsed}-${subscribedCollapsed}-${likedPlaylist ? 1 : 0}-${qqCreatedPlaylists.length}-${qqSubscribedPlaylists.length}-${qqCreatedCollapsed}-${qqSubscribedCollapsed}-${qqLikedPlaylist ? 1 : 0}-${amCreatedPlaylists.length}-${amSubscribedPlaylists.length}-${amCreatedCollapsed}-${amSubscribedCollapsed}`,
  );

  const handlePlaylistPointerDown = (
    e: PointerEvent<HTMLButtonElement>,
    pl: PlaylistSummary,
    kind: "created" | "subscribed",
    source: "ncm" | "qq" | "am" = "ncm",
    mid?: string,
  ) => {
    // Same press-and-hold gesture as the track rows: open while the right
    // button is still down so dragging onto an item and releasing activates it.
    if (e.button !== 2) return;
    e.preventDefault();
    e.stopPropagation();
    if (source === "am" && pl.specialType === 5) return;
    openPlaylistMenu({
      x: e.clientX,
      y: e.clientY,
      playlistId: pl.id,
      playlistName: pl.name,
      description: pl.description ?? "",
      coverImgUrl: pl.coverImgUrl,
      kind,
      source,
      mid,
      hold: true,
    });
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

  // Both trees live in these two constants so either of them can be rendered twice: the
  // destination is mounted *immediately* (the toggle on the other side has to exist, and be
  // clickable, on the very frame of the click — otherwise a rapid Ctrl+B cannot be repeated until
  // the morph lands), and the tree being left is kept for one short cross-dissolve on top of it.
  const pillBody = (
    <div className="h-[34px] flex items-center px-1 gap-0.5">
      <button
        type="button"
        onClick={() => setSidebarCollapsed(false)}
        aria-label={t("nav.expandSidebar")}
        data-tooltip={t("nav.expandSidebarTitle")}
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
        data-tooltip={t("nav.search")}
        className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] cursor-pointer shrink-0"
        style={{ color: "var(--text-secondary)" }}
      >
        <Search className="w-3.5 h-3.5" />
      </button>
    </div>
  );

  const sidebarBody = (
    <>
      {/* Collapse toggle, then the search capsule (brand icon & name removed) */}
      <div
        data-tauri-drag-region
        className="pt-3 px-3 pb-3 flex items-center gap-1.5 shrink-0"
      >
        <button
          type="button"
          onClick={toggleSidebarCollapsed}
          aria-label={t("nav.collapseSidebar")}
          data-tooltip={t("nav.collapseSidebarTitle")}
          className="am-pressable w-[32px] h-[32px] rounded-full flex items-center justify-center shrink-0 hover:bg-[var(--lg-inset-bg-hover)] cursor-pointer"
          style={{
            backgroundColor: "var(--lg-inset-bg)",
            color: "var(--text-secondary)",
          }}
        >
          <ChevronUp className="w-4 h-4" strokeWidth={2.2} />
        </button>

        <SidebarSearchBox
          inputRef={searchInputRef}
          isCollapsed={sidebarCollapsed}
        />
      </div>

      {/* Scrollable Apple Music Source List. Carries the drawer's own
          `.am-queue-mask` fade. No scrollbar at all: the native gutter is
          hidden and no overlay rail is mounted, so the list keeps its full
          width and the fade is the only edge affordance. */}
      <nav
        ref={navRef}
        aria-label={t("nav.mainNavAria")}
        data-at-top={navEdges.atTop ? "true" : "false"}
        data-at-bottom={navEdges.atBottom ? "true" : "false"}
        className="am-queue-mask flex-1 min-h-0 overflow-y-auto am-hide-native-scrollbar pl-2.5 pr-1.5 mr-1 pb-3 space-y-4"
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
              onClick={() => {
                if (guardManualNextList(() => setRoute({ kind: "fm" }))) {
                  return;
                }
                setRoute({ kind: "fm" });
              }}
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
            onClick={() => setRoute({ kind: "albums" })}
            className={navBtnClass(route.kind === "albums")}
            style={navBtnStyle(route.kind === "albums")}
          >
            <Disc3
              className="w-[17px] h-[17px] shrink-0"
              style={{ color: "var(--accent)" }}
            />
            <span className="truncate flex-1">{t("nav.albums")}</span>
          </button>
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
          </button>
          {likedPlaylist && (
            <button
              type="button"
              onClick={() =>
                setRoute({ kind: "playlist", id: likedPlaylist.id, source: "ncm" })
              }
              className={navBtnClass(
                route.kind === "playlist" &&
                  (route.source ?? "ncm") === "ncm" &&
                  route.id === likedPlaylist.id,
              )}
              style={navBtnStyle(
                route.kind === "playlist" &&
                  (route.source ?? "ncm") === "ncm" &&
                  route.id === likedPlaylist.id,
              )}
            >
              <AmHeartIcon
                filled
                className="w-[17px] h-[17px] shrink-0"
                style={{ color: "var(--accent)" }}
              />
              <span className="truncate flex-1">{t("nav.likedSongs")}</span>
            </button>
          )}
          {qqLikedPlaylist && (
            <button
              type="button"
              onClick={() =>
                setRoute({
                  kind: "playlist",
                  id: qqLikedPlaylist.id,
                  source: "qq",
                })
              }
              className={navBtnClass(
                route.kind === "playlist" &&
                  route.source === "qq" &&
                  route.id === qqLikedPlaylist.id,
              )}
              style={navBtnStyle(
                route.kind === "playlist" &&
                  route.source === "qq" &&
                  route.id === qqLikedPlaylist.id,
              )}
            >
              <AmHeartIcon
                filled
                className="w-[17px] h-[17px] shrink-0"
                style={{ color: "var(--accent)" }}
              />
              <span className="truncate flex-1">{t("nav.qqLikedSongs")}</span>
            </button>
          )}
        </div>

        {/* Created playlists (collapsible Apple Music sidebar group). Shown whenever the
            account is signed in, even with zero playlists, so the + entry stays reachable. */}
        {user && (
          <div>
            <div
              className="w-full pl-2.5 pr-1 pb-1.5 flex items-center gap-0.5 text-[11.5px] font-semibold tracking-[-0.01em]"
              style={{ color: "var(--text-tertiary)" }}
            >
              <button
                type="button"
                onClick={() => togglePlaylistGroup(setCreatedCollapsed)}
                aria-expanded={!createdCollapsed}
                className="flex-1 min-w-0 text-left hover:opacity-90 cursor-pointer"
              >
                <span>{t("nav.createdPlaylists")}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!user) {
                    setLoginOpen(true);
                    showToast(t("auth.signInRequired"));
                    return;
                  }
                  pinNavToBottomIfAtBottom();
                  setCreatedCollapsed(false);
                  setPlaylistCreateOpen(true);
                }}
                aria-label={t("playlist.createTitle")}
                data-tooltip={t("playlist.createTitle")}
                className="w-5 h-5 rounded-full flex items-center justify-center shrink-0 hover:bg-[var(--lg-inset-bg)] hover:text-[var(--text-primary)] cursor-pointer transition-colors duration-150"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => togglePlaylistGroup(setCreatedCollapsed)}
                aria-label={t("nav.createdPlaylists")}
                aria-expanded={!createdCollapsed}
                className="w-5 h-5 rounded-full flex items-center justify-center shrink-0 hover:bg-[var(--lg-inset-bg)] hover:text-[var(--text-primary)] cursor-pointer transition-colors duration-150"
              >
                <ChevronDown
                  className={`w-3.5 h-3.5 transition-transform duration-200 ${
                    createdCollapsed ? "-rotate-90" : "rotate-0"
                  }`}
                />
              </button>
            </div>
            <SidebarPlaylistList
              open={!createdCollapsed && createdPlaylists.length > 0}
            >
              <div className="space-y-1">
                {createdPlaylists.map((pl) => {
                  const active =
                    route.kind === "playlist" &&
                    (route.source ?? "ncm") === "ncm" &&
                    route.id === pl.id;
                  return (
                    <button
                      key={`ncm-${pl.id}`}
                      type="button"
                      onClick={() =>
                        setRoute({ kind: "playlist", id: pl.id, source: "ncm" })
                      }
                      onPointerDown={(e) =>
                        handlePlaylistPointerDown(e, pl, "created")
                      }
                      onContextMenu={(e) => e.preventDefault()}
                      className={playlistBtnClass(active)}
                      style={navBtnStyle(active)}
                    >
                      {pl.coverImgUrl ? (
                        <span className="am-cover-hairline block w-[36px] h-[36px] rounded-[10px] overflow-hidden shrink-0 bg-[var(--bg-card)] shadow-[0_3px_8px_-2px_rgba(0,0,0,0.28)]">
                          <img
                            src={resizeCover(pl.coverImgUrl, 96)}
                            alt=""
                            loading="lazy"
                            decoding="async"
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
                    </button>
                  );
                })}
              </div>
            </SidebarPlaylistList>
          </div>
        )}

        {/* Subscribed playlists (collapsible Apple Music sidebar group) */}
        {subscribedPlaylists.length > 0 && (
          <div>
            <button
              type="button"
              onClick={() => togglePlaylistGroup(setSubscribedCollapsed)}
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
            <SidebarPlaylistList open={!subscribedCollapsed}>
              <div className="space-y-1">
                {subscribedPlaylists.map((pl) => {
                  const active =
                    route.kind === "playlist" &&
                    (route.source ?? "ncm") === "ncm" &&
                    route.id === pl.id;
                  return (
                    <button
                      key={`ncm-${pl.id}`}
                      type="button"
                      onClick={() =>
                        setRoute({ kind: "playlist", id: pl.id, source: "ncm" })
                      }
                      onPointerDown={(e) =>
                        handlePlaylistPointerDown(e, pl, "subscribed")
                      }
                      onContextMenu={(e) => e.preventDefault()}
                      className={playlistBtnClass(active)}
                      style={navBtnStyle(active)}
                    >
                      {pl.coverImgUrl ? (
                        <span className="am-cover-hairline block w-[36px] h-[36px] rounded-[10px] overflow-hidden shrink-0 bg-[var(--bg-card)] shadow-[0_3px_8px_-2px_rgba(0,0,0,0.28)]">
                          <img
                            src={resizeCover(pl.coverImgUrl, 96)}
                            alt=""
                            loading="lazy"
                            decoding="async"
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
                    </button>
                  );
                })}
              </div>
            </SidebarPlaylistList>
          </div>
        )}

        {/* QQ Music Created Playlists */}
        {qqUser && qqCreatedPlaylists.length > 0 && (
          <div>
            <button
              type="button"
              onClick={() => togglePlaylistGroup(setQqCreatedCollapsed)}
              aria-expanded={!qqCreatedCollapsed}
              className="w-full px-2.5 pb-1.5 flex items-center justify-between text-[11.5px] font-semibold tracking-[-0.01em] hover:opacity-90 cursor-pointer"
              style={{ color: "var(--text-tertiary)" }}
            >
              <span>QQ 音乐歌单</span>
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform duration-200 ${
                  qqCreatedCollapsed ? "-rotate-90" : "rotate-0"
                }`}
              />
            </button>
            <SidebarPlaylistList open={!qqCreatedCollapsed}>
              <div className="space-y-1">
                {qqCreatedPlaylists.map((pl) => {
                  const active =
                    route.kind === "playlist" &&
                    route.source === "qq" &&
                    route.id === pl.id;
                  return (
                    <button
                      key={`qq-${pl.id}`}
                      type="button"
                      onClick={() =>
                        setRoute({ kind: "playlist", id: pl.id, source: "qq" })
                      }
                      onPointerDown={(e) =>
                        handlePlaylistPointerDown(e, pl, "created", "qq")
                      }
                      onContextMenu={(e) => e.preventDefault()}
                      className={playlistBtnClass(active)}
                      style={navBtnStyle(active)}
                    >
                      {pl.coverImgUrl ? (
                        <span className="am-cover-hairline block w-[36px] h-[36px] rounded-[10px] overflow-hidden shrink-0 bg-[var(--bg-card)] shadow-[0_3px_8px_-2px_rgba(0,0,0,0.28)]">
                          <img
                            src={resizeCover(pl.coverImgUrl, 96)}
                            alt=""
                            loading="lazy"
                            decoding="async"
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
                    </button>
                  );
                })}
              </div>
            </SidebarPlaylistList>
          </div>
        )}

        {/* QQ Music Subscribed Playlists */}
        {qqUser && qqSubscribedPlaylists.length > 0 && (
          <div>
            <button
              type="button"
              onClick={() => togglePlaylistGroup(setQqSubscribedCollapsed)}
              aria-expanded={!qqSubscribedCollapsed}
              className="w-full px-2.5 pb-1.5 flex items-center justify-between text-[11.5px] font-semibold tracking-[-0.01em] hover:opacity-90 cursor-pointer"
              style={{ color: "var(--text-tertiary)" }}
            >
              <span>QQ 收藏歌单</span>
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform duration-200 ${
                  qqSubscribedCollapsed ? "-rotate-90" : "rotate-0"
                }`}
              />
            </button>
            <SidebarPlaylistList open={!qqSubscribedCollapsed}>
              <div className="space-y-1">
                {qqSubscribedPlaylists.map((pl) => {
                  const active =
                    route.kind === "playlist" &&
                    route.source === "qq" &&
                    route.id === pl.id;
                  return (
                    <button
                      key={`qq-sub-${pl.id}`}
                      type="button"
                      onClick={() =>
                        setRoute({ kind: "playlist", id: pl.id, source: "qq" })
                      }
                      onPointerDown={(e) =>
                        handlePlaylistPointerDown(e, pl, "subscribed", "qq")
                      }
                      onContextMenu={(e) => e.preventDefault()}
                      className={playlistBtnClass(active)}
                      style={navBtnStyle(active)}
                    >
                      {pl.coverImgUrl ? (
                        <span className="am-cover-hairline block w-[36px] h-[36px] rounded-[10px] overflow-hidden shrink-0 bg-[var(--bg-card)] shadow-[0_3px_8px_-2px_rgba(0,0,0,0.28)]">
                          <img
                            src={resizeCover(pl.coverImgUrl, 96)}
                            alt=""
                            loading="lazy"
                            decoding="async"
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
                    </button>
                  );
                })}
              </div>
            </SidebarPlaylistList>
          </div>
        )}
        {/* Apple Music Created Playlists */}
        {amUser && amCreatedPlaylists.length > 0 && (
          <div>
            <button
              type="button"
              onClick={() => togglePlaylistGroup(setAmCreatedCollapsed)}
              aria-expanded={!amCreatedCollapsed}
              className="w-full px-2.5 pb-1.5 flex items-center justify-between text-[11.5px] font-semibold tracking-[-0.01em] hover:opacity-90 cursor-pointer"
              style={{ color: "var(--text-tertiary)" }}
            >
              <span>{t("sidebar.amPlaylists")}</span>
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform duration-200 ${
                  amCreatedCollapsed ? "-rotate-90" : "rotate-0"
                }`}
              />
            </button>
            <SidebarPlaylistList open={!amCreatedCollapsed}>
              <div className="space-y-1">
                {amCreatedPlaylists.map((pl) => {
                  const active =
                    route.kind === "playlist" &&
                    route.source === "am" &&
                    route.id === pl.id;
                  return (
                    <button
                      key={`am-${pl.mid || pl.id}`}
                      type="button"
                      onClick={() =>
                        setRoute({
                          kind: "playlist",
                          id: pl.id,
                          source: "am",
                          mid: pl.mid || String(pl.id),
                        })
                      }
                      onPointerDown={(e) =>
                        handlePlaylistPointerDown(
                          e,
                          pl,
                          "created",
                          "am",
                          pl.mid || String(pl.id),
                        )
                      }
                      onContextMenu={(e) => e.preventDefault()}
                      className={playlistBtnClass(active)}
                      style={navBtnStyle(active)}
                    >
                      {pl.coverImgUrl ? (
                        <span className="am-cover-hairline block w-[36px] h-[36px] rounded-[10px] overflow-hidden shrink-0 bg-[var(--bg-card)] shadow-[0_3px_8px_-2px_rgba(0,0,0,0.28)]">
                          <img
                            src={resizeCover(pl.coverImgUrl, 96)}
                            alt=""
                            loading="lazy"
                            decoding="async"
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
                    </button>
                  );
                })}
              </div>
            </SidebarPlaylistList>
          </div>
        )}

        {/* Apple Music Subscribed Playlists */}
        {amUser && amSubscribedPlaylists.length > 0 && (
          <div>
            <button
              type="button"
              onClick={() => togglePlaylistGroup(setAmSubscribedCollapsed)}
              aria-expanded={!amSubscribedCollapsed}
              className="w-full px-2.5 pb-1.5 flex items-center justify-between text-[11.5px] font-semibold tracking-[-0.01em] hover:opacity-90 cursor-pointer"
              style={{ color: "var(--text-tertiary)" }}
            >
              <span>{t("sidebar.amSubscribedPlaylists")}</span>
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform duration-200 ${
                  amSubscribedCollapsed ? "-rotate-90" : "rotate-0"
                }`}
              />
            </button>
            <SidebarPlaylistList open={!amSubscribedCollapsed}>
              <div className="space-y-1">
                {amSubscribedPlaylists.map((pl) => {
                  const active =
                    route.kind === "playlist" &&
                    route.source === "am" &&
                    route.id === pl.id;
                  return (
                    <button
                      key={`am-sub-${pl.mid || pl.id}`}
                      type="button"
                      onClick={() =>
                        setRoute({
                          kind: "playlist",
                          id: pl.id,
                          source: "am",
                          mid: pl.mid || String(pl.id),
                        })
                      }
                      onPointerDown={(e) =>
                        handlePlaylistPointerDown(
                          e,
                          pl,
                          "subscribed",
                          "am",
                          pl.mid || String(pl.id),
                        )
                      }
                      onContextMenu={(e) => e.preventDefault()}
                      className={playlistBtnClass(active)}
                      style={navBtnStyle(active)}
                    >
                      {pl.coverImgUrl ? (
                        <span className="am-cover-hairline block w-[36px] h-[36px] rounded-[10px] overflow-hidden shrink-0 bg-[var(--bg-card)] shadow-[0_3px_8px_-2px_rgba(0,0,0,0.28)]">
                          <img
                            src={resizeCover(pl.coverImgUrl, 96)}
                            alt=""
                            loading="lazy"
                            decoding="async"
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
                    </button>
                  );
                })}
              </div>
            </SidebarPlaylistList>
          </div>
        )}
      </nav>

      {/* Account & Settings Footer — a single row two avatars tall (28px each,
          so h-14) with everything on its vertical centre. No divider: the
          nav's own bottom fade is what separates it from the list. */}
      <div className="h-14 px-2.5 shrink-0 flex items-center justify-between gap-1.5">
        {(() => {
          const primaryUser = user ?? qqUser ?? amUser;
          const activePlatforms = [
            user ? t("search.platformNcm") : null,
            qqUser ? t("search.platformQq") : null,
            amUser ? t("sidebar.amPlatformLabel") : null,
          ].filter(Boolean);
          if (!primaryUser) return null;
          return (
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="am-pressable flex items-center gap-2.5 min-w-0 flex-1 px-2 py-1.5 rounded-[14px] hover:bg-[var(--lg-inset-bg)] text-left cursor-pointer"
            >
              {primaryUser.avatarUrl ? (
                <img
                  src={resizeCover(primaryUser.avatarUrl, 96)}
                  alt={primaryUser.nickname}
                  className="w-7 h-7 rounded-full object-cover shrink-0 bg-[var(--bg-card)] ring-1 ring-black/10"
                />
              ) : (
                <span
                  className="w-7 h-7 rounded-full shrink-0 flex items-center justify-center text-[11px] font-bold"
                  style={{
                    backgroundColor: "var(--lg-inset-bg)",
                    color: "var(--text-primary)",
                  }}
                >
                  {user ? "N" : qqUser ? "QQ" : "AM"}
                </span>
              )}
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-semibold truncate leading-tight">
                  {primaryUser.nickname}
                </div>
                {activePlatforms.length > 1 && (
                  <div
                    className="text-[10.5px] truncate leading-tight mt-0.5"
                    style={{ color: "var(--text-tertiary)" }}
                  >
                    {activePlatforms.join(" / ")}
                  </div>
                )}
              </div>
            </button>
          );
        })()}
        {!(user || qqUser || amUser) && (
          <button
            type="button"
            onClick={() => setLoginOpen(true)}
            className="am-pressable flex items-center justify-center gap-2 flex-1 h-[36px] px-3 rounded-full text-[13px] font-semibold text-[var(--accent-ink)] cursor-pointer"
            style={{
              background:
                "linear-gradient(180deg, var(--accent-top) 0%, var(--accent) 100%)",
              boxShadow:
                "inset 0 1px 0 rgba(255,255,255,0.28), 0 6px 14px -4px var(--accent-glow-soft)",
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
          data-tooltip={t("nav.settings")}
          className="am-pressable w-8 h-8 rounded-full flex items-center justify-center shrink-0 hover:bg-[var(--lg-inset-bg)] cursor-pointer"
          style={{ color: "var(--text-secondary)" }}
        >
          <Settings className="w-4 h-4" />
        </button>
      </div>
    </>
  );

  return (
    <aside
      aria-label={t("nav.sidebarAria")}
      ref={asideRef}
      className="am-sidebar absolute z-30 select-none transition-[width,height,left,top]"
      style={{
        // One inset for both states: the collapsed pill keeps the same 8px gap to the window
        // edge as the expanded sidebar (it used to be 12/11, which read as 4px/3px looser than
        // everything else once the title bar's pills moved onto the same 8px line).
        left: "8px",
        top: "8px",
        width: sidebarCollapsed ? "112px" : "256px",
        height: sidebarCollapsed ? "34px" : "calc(100vh - 16px)",
        transitionDuration: `${SIDEBAR_MORPH_MS}ms`,
        transitionTimingFunction: "var(--ease-standard)",
      }}
    >
      <SidebarAura />
      <LiquidGlass
        variant={pillMode ? "pill" : "sidebar"}
        // One radius for every state. 999px here would be re-clamped to min(w, h) / 2 on each
        // animation frame, so a still-tall box renders as a giant capsule on its way down; a flat
        // 20px stays a rounded rect while the box shrinks and is clamped to 17px (a true capsule)
        // once it is 34px tall.
        radius={20}
        pressSquish={pillMode}
        reducedTransparency={reducedTransparency}
        gaussianGlass={gaussianGlass}
        suspendRefraction={glassMorphing}
        className="h-full w-full"
      >
        <div className="relative flex h-full min-h-0 w-full flex-col overflow-hidden">
          {sidebarCollapsed ? pillBody : sidebarBody}
          {glassMorphing && (
            <div
              key={sidebarCollapsed ? "leaving-sidebar" : "leaving-pill"}
              aria-hidden="true"
              inert
              className="am-sidebar-exit pointer-events-none absolute inset-0 flex min-h-0 flex-col overflow-hidden"
            >
              {sidebarCollapsed ? sidebarBody : pillBody}
            </div>
          )}
        </div>
      </LiquidGlass>
    </aside>
  );
}

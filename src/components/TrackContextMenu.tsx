import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  Copy,
  Disc3,
  Heart,
  ListEnd,
  ListPlus,
  Plus,
  Trash2,
  UserRound,
} from "lucide-react";
import { useI18n } from "../i18n";
import { formatArtists } from "../lib/format";
import { isLocalTrack } from "../lib/track";
import { useAuthStore } from "../store/useAuthStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import { LiquidGlass } from "./LiquidGlass";

export function TrackContextMenu() {
  const { t } = useI18n();
  const menu = useUiStore((s) => s.contextMenu);
  const closeTrackMenu = useUiStore((s) => s.closeTrackMenu);
  const setRoute = useUiStore((s) => s.setRoute);
  const setAddToPlaylistTrack = useUiStore((s) => s.setAddToPlaylistTrack);
  const showToast = useUiStore((s) => s.showToast);
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);

  const likedIds = useAuthStore((s) => s.likedIds);
  const toggleLike = useAuthStore((s) => s.toggleLike);

  const playNextInQueue = usePlayerStore((s) => s.playNextInQueue);
  const appendToInsertedNext = usePlayerStore((s) => s.appendToInsertedNext);
  // "最后一首" only makes sense once a hand-made 下一首 block exists — it simply
  // extends that list, so the entry stays hidden until there is one.
  const hasManualNext = usePlayerStore((s) => s.insertedNextIds.length > 0);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);

  const menuRef = useRef<HTMLDivElement | null>(null);
  /** Mirrors `pos.flipped` for the key handler without re-binding listeners. */
  const flippedRef = useRef(false);
  const [pos, setPos] = useState<{
    left: number;
    top: number;
    origin: string;
    flipped: boolean;
  }>({
    left: -9999,
    top: -9999,
    origin: "top left",
    flipped: false,
  });

  useLayoutEffect(() => {
    if (!menu) return;
    const el = menuRef.current;
    const width = el?.offsetWidth ?? 236;
    const height = el?.offsetHeight ?? 340;
    const margin = 12;

    // The pointer is anchored on the vertical centre of the primary row rather
    // than on the menu's edge: the first row when the menu opens downwards, the
    // last row when it opens upwards (rows are mirrored in that case, so the
    // primary actions land at the bottom, right under the cursor). Measured from
    // the DOM so the hero row's taller height and separators stay in the maths.
    const rect = el?.getBoundingClientRect();
    const items = el
      ? Array.from(el.querySelectorAll<HTMLElement>('[role="menuitem"]'))
      : [];
    const centerFromTop = (node?: HTMLElement) => {
      if (!node || !rect) return 0;
      const r = node.getBoundingClientRect();
      return r.top - rect.top + r.height / 2;
    };
    const firstCenter = centerFromTop(items[0]);
    const lastCenter = centerFromTop(items[items.length - 1]);

    const flipX = menu.x + width + margin > window.innerWidth;
    const flipY = menu.y - firstCenter + height + margin > window.innerHeight;

    const left = Math.min(
      Math.max(margin, flipX ? menu.x - width : menu.x),
      Math.max(margin, window.innerWidth - width - margin),
    );
    const top = Math.min(
      Math.max(margin, flipY ? menu.y - lastCenter : menu.y - firstCenter),
      Math.max(margin, window.innerHeight - height - margin),
    );
    const origin = `${flipY ? "bottom" : "top"} ${flipX ? "right" : "left"}`;
    flippedRef.current = flipY;
    setPos({ left, top, origin, flipped: flipY });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;

    const handlePointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        closeTrackMenu();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeTrackMenu();
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const items = Array.from(
          menuRef.current?.querySelectorAll<HTMLButtonElement>(
            '[role="menuitem"]',
          ) ?? [],
        );
        if (items.length === 0) return;
        const curIdx = items.indexOf(
          document.activeElement as HTMLButtonElement,
        );
        // A flipped menu renders its rows in reverse, so DOM order and visual
        // order point in opposite directions.
        const dir = e.key === "ArrowDown" ? 1 : -1;
        const step = flippedRef.current ? -dir : dir;
        const nextIdx = (curIdx + step + items.length) % items.length;
        items[nextIdx]?.focus();
      }
    };
    const handleDismiss = () => closeTrackMenu();

    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", handleDismiss, true);
    window.addEventListener("blur", handleDismiss);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", handleDismiss, true);
      window.removeEventListener("blur", handleDismiss);
    };
  }, [menu, closeTrackMenu]);

  // Press-and-hold gesture: the row opened this menu while the right button was
  // still down. Dragging over an item and releasing the button activates it.
  // Releasing anywhere else keeps the menu open, so a plain right-click still
  // works like a normal menu.
  useEffect(() => {
    if (!menu?.hold) return;

    let activated = false;
    const originX = menu.x;
    const originY = menu.y;
    const activateUnder = (clientX: number, clientY: number) => {
      if (activated) return false;
      // A press without any drag is a plain right-click: never fire whatever
      // item happens to sit under the cursor (the menu can flip upwards and
      // land on the pointer). Only a deliberate drag onto an item activates.
      if (Math.hypot(clientX - originX, clientY - originY) < 10) return false;
      const el = document.elementFromPoint(clientX, clientY);
      const item = el?.closest<HTMLElement>('[role="menuitem"]');
      if (!item || !menuRef.current?.contains(item)) return false;
      activated = true;
      item.click();
      return true;
    };

    const handlePointerUp = (e: PointerEvent) => {
      if (e.button !== 2) return;
      activateUnder(e.clientX, e.clientY);
    };
    // Some Windows builds deliver the release through the contextmenu event
    // instead of a pointerup, so fall back to the same handler there.
    const handleContextMenu = (e: MouseEvent) => {
      if (activateUnder(e.clientX, e.clientY)) e.preventDefault();
    };

    window.addEventListener("pointerup", handlePointerUp, true);
    window.addEventListener("contextmenu", handleContextMenu, true);
    return () => {
      window.removeEventListener("pointerup", handlePointerUp, true);
      window.removeEventListener("contextmenu", handleContextMenu, true);
    };
  }, [menu]);

  if (!menu) return null;

  const { track, queueIndex, onRemoveFromPlaylist } = menu;
  const local = isLocalTrack(track);
  const liked = !local && likedIds.has(track.id);
  const clickableArtists = local
    ? []
    : track.artists.filter((a) => a.id > 0);

  const itemClass =
    "am-pressable w-full flex items-center gap-2.5 px-2.5 h-[32px] rounded-[14px] text-[13px] font-medium text-left hover:bg-[var(--lg-inset-bg-hover)] focus:bg-[var(--lg-inset-bg-hover)] cursor-pointer";
  // The queue action is the first row now that the track header is gone, so it
  // gets ~1.4× the normal row height and a bit more weight to read as primary.
  const primaryItemClass = `${itemClass} h-[45px] rounded-[16px]`;

  const handleCopy = () => {
    const text = `${track.name} - ${formatArtists(track)}`;
    void navigator.clipboard
      ?.writeText(text)
      .then(() => showToast(t("menu.copiedToast")))
      .catch(() => showToast(t("menu.copyFailedToast")));
    closeTrackMenu();
  };

  // Rows are collected in reading order, then mirrored when the menu had to open
  // upwards: the pointer then sits at the bottom-right corner, so the primary
  // queue actions belong at the bottom, right under it, mirroring how a menu
  // that opens downwards keeps them at the top.
  const rows: ReactNode[] = [];
  const separator = (key: string) => (
    <div
      key={key}
      className="my-1 mx-1.5 h-px"
      style={{ backgroundColor: "var(--border-subtle)" }}
    />
  );

  if (hasManualNext) {
    rows.push(
      <button
        key="append-last"
        type="button"
        role="menuitem"
        onClick={() => {
          appendToInsertedNext(track);
          closeTrackMenu();
        }}
        className={primaryItemClass}
      >
        <ListEnd className="w-4 h-4 shrink-0" />
        <span>{t("menu.playLast")}</span>
      </button>,
    );
  }

  rows.push(
    <button
      key="play-next"
      type="button"
      role="menuitem"
      onClick={() => {
        playNextInQueue(track);
        closeTrackMenu();
      }}
      className={primaryItemClass}
    >
      <ListPlus className="w-4 h-4 shrink-0" />
      <span>{t("menu.playNext")}</span>
    </button>,
  );

  if (!local) {
    rows.push(separator("sep-library"));
    rows.push(
      <button
        key="like"
        type="button"
        role="menuitem"
        onClick={() => {
          void toggleLike(track.id);
          closeTrackMenu();
        }}
        className={itemClass}
      >
        <Heart
          className="w-4 h-4 shrink-0"
          fill={liked ? "currentColor" : "none"}
          style={{ color: liked ? "var(--accent)" : undefined }}
        />
        <span>{liked ? t("menu.unlike") : t("menu.like")}</span>
      </button>,
    );
    rows.push(
      <button
        key="add-to-playlist"
        type="button"
        role="menuitem"
        onClick={() => {
          setAddToPlaylistTrack(track);
          closeTrackMenu();
        }}
        className={itemClass}
      >
        <Plus className="w-4 h-4 shrink-0" />
        <span>{t("menu.addToPlaylist")}</span>
      </button>,
    );
  }

  if (clickableArtists.length > 0 || track.album.id > 0) {
    rows.push(separator("sep-links"));
    for (const artist of clickableArtists.slice(0, 3)) {
      rows.push(
        <button
          key={`artist-${artist.id}`}
          type="button"
          role="menuitem"
          onClick={() => {
            setRoute({ kind: "artist", id: artist.id });
            closeTrackMenu();
          }}
          className={itemClass}
        >
          <UserRound className="w-4 h-4 shrink-0" />
          <span className="truncate">
            {clickableArtists.length > 1
              ? t("menu.artist", { name: artist.name })
              : t("menu.viewArtist", { name: artist.name })}
          </span>
        </button>,
      );
    }
    if (track.album.id > 0) {
      rows.push(
        <button
          key="album"
          type="button"
          role="menuitem"
          onClick={() => {
            setRoute({ kind: "album", id: track.album.id });
            closeTrackMenu();
          }}
          className={itemClass}
        >
          <Disc3 className="w-4 h-4 shrink-0" />
          <span className="truncate">
            {t("menu.viewAlbum", { name: track.album.name })}
          </span>
        </button>,
      );
    }
  }

  rows.push(separator("sep-copy"));
  rows.push(
    <button
      key="copy"
      type="button"
      role="menuitem"
      onClick={handleCopy}
      className={itemClass}
    >
      <Copy className="w-4 h-4 shrink-0" />
      <span>{t("menu.copyTrackInfo")}</span>
    </button>,
  );

  if (queueIndex !== undefined) {
    const index = queueIndex;
    rows.push(
      <button
        key="remove-from-queue"
        type="button"
        role="menuitem"
        onClick={() => {
          removeFromQueue(index);
          closeTrackMenu();
        }}
        className={itemClass}
        style={{ color: "var(--accent)" }}
      >
        <Trash2 className="w-4 h-4 shrink-0" />
        <span>{t("menu.removeFromQueue")}</span>
      </button>,
    );
  }

  if (onRemoveFromPlaylist) {
    rows.push(
      <button
        key="remove-from-playlist"
        type="button"
        role="menuitem"
        onClick={() => {
          closeTrackMenu();
          void onRemoveFromPlaylist();
        }}
        className={itemClass}
        style={{ color: "var(--accent)" }}
      >
        <Trash2 className="w-4 h-4 shrink-0" />
        <span>{t("menu.removeFromPlaylist")}</span>
      </button>,
    );
  }

  const visibleRows = pos.flipped ? [...rows].reverse() : rows;

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={t("menu.aria")}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-[70] min-w-[232px] max-w-[272px] select-none am-glass-menu-pop"
      style={{
        left: pos.left,
        top: pos.top,
        transformOrigin: pos.origin,
      }}
    >
      <LiquidGlass
        variant="dock"
        radius={16}
        reducedTransparency={reducedTransparency}
        gaussianGlass={gaussianGlass}
        className="w-full"
      >
        <div className="p-1.5" style={{ color: "var(--text-primary)" }}>
          {visibleRows}
        </div>
      </LiquidGlass>
    </div>
  );
}

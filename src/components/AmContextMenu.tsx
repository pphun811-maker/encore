import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useI18n } from "../i18n";
import { useUiStore } from "../store/useUiStore";
import { LiquidGlass } from "./LiquidGlass";

export interface AmContextMenuState {
  x: number;
  y: number;
  hold?: boolean;
  /** Optional trigger button element so a second click on the same button toggles the menu closed. */
  triggerEl?: HTMLElement | null;
}

interface AmContextMenuProps {
  menu: AmContextMenuState | null;
  ariaLabel: string;
  /** Rows in reading order; the shell mirrors them when it has to open upwards. */
  rows: ReactNode[];
  onClose: () => void;
  /** True while the menu is playing its reverse-pop exit before unmount. */
  closing?: boolean;
}

/**
 * 歌曲右键菜单与歌单右键菜单共用的玻璃菜单壳：负责定位/翻转、键盘上下、
 * 点击外部/滚动/失焦关闭以及「按住右键拖动松手激活」手势。内容行由调用方
 * 按阅读顺序传入，壳在向上翻转时自动倒序，两者因此长得一模一样。
 */
export function AmContextMenu({
  menu,
  ariaLabel,
  rows,
  onClose,
  closing = false,
}: AmContextMenuProps) {
  const { t } = useI18n();
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);
  const liquidGlassStyle = useUiStore((s) => s.liquidGlassStyle);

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
    if (!menu || closing) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (menuRef.current && (!target || !menuRef.current.contains(target))) {
        const triggerEl = menu.triggerEl;
        if (triggerEl && target && triggerEl.contains(target)) {
          // Clicking the same trigger button while the menu is open must toggle
          // it closed instead of closing on pointerdown and immediately
          // reopening on the button's click handler.
          const suppressClick = (clickEvent: MouseEvent) => {
            window.removeEventListener("click", suppressClick, true);
            window.clearTimeout(cleanupTimer);
            const clickTarget = clickEvent.target as Node | null;
            if (clickTarget && triggerEl.contains(clickTarget)) {
              clickEvent.stopPropagation();
              clickEvent.preventDefault();
            }
          };
          const cleanupTimer = window.setTimeout(() => {
            window.removeEventListener("click", suppressClick, true);
          }, 400);
          window.addEventListener("click", suppressClick, true);
        }
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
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
    const handleDismiss = () => onClose();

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
  }, [menu, closing, onClose]);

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

  const visibleRows = pos.flipped ? [...rows].reverse() : rows;

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={ariaLabel || t("menu.aria")}
      onContextMenu={(e) => e.preventDefault()}
      aria-hidden={closing || undefined}
      className={`fixed z-[70] min-w-[232px] max-w-[272px] select-none ${
        closing ? "am-glass-menu-close" : "am-glass-menu-pop"
      }`}
      style={{
        left: pos.left,
        top: pos.top,
        transformOrigin: pos.origin,
      }}
    >
      <LiquidGlass
        variant={liquidGlassStyle === "classic" ? "dock" : "menu"}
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

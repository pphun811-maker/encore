import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { ImagePlus, Loader2 } from "lucide-react";
import { useDialogTransition } from "../hooks/useDialogTransition";
import { useI18n } from "../i18n";
import { api, isTauriRuntime } from "../lib/tauri";
import { toSquareJpegDataUrl } from "../lib/squareCover";
import { useAuthStore } from "../store/useAuthStore";
import { useUiStore } from "../store/useUiStore";
import { AmPlaylistIcon } from "./AppleMusicIcons";
import { GlassCloseButton } from "./GlassCloseButton";
import { LiquidGlass } from "./LiquidGlass";

const MAX_COVER_BYTES = 8 * 1024 * 1024;

export interface PlaylistCoverInput {
  dataUrl: string;
  fileName: string;
}

export interface PlaylistInfoValues {
  name: string;
  description: string;
  cover: PlaylistCoverInput | null;
}

interface PlaylistInfoDialogProps {
  open: boolean;
  title: string;
  submitLabel: string;
  initialName?: string;
  initialDescription?: string;
  initialCoverUrl?: string;
  /** 新建时只要名字 + 可选封面；编辑歌单信息时多一个简介输入框。 */
  showDescription?: boolean;
  /** 名称输入框下方显示可选的上传封面。 */
  showCover?: boolean;
  onSubmit: (values: PlaylistInfoValues) => Promise<void>;
  onClose: () => void;
}

/**
 * 新建歌单与编辑歌单信息共用的表单弹窗：原生 `<dialog>` + 与主页歌词/待播
 * 面板同一套 `LiquidGlass variant="drawer"` 玻璃背景（直接复用，不另写一套），
 * 空白处的弹窗遮罩模糊（`dialog.am-dialog::backdrop`）保持不变。
 * 字段包含歌单名称（必填）、可选上传封面与（编辑时）可选简介。失败时保持
 * 打开并在表单内显示原因。
 */
export function PlaylistInfoDialog(props: PlaylistInfoDialogProps) {
  if (!props.open) return null;
  return <PlaylistInfoDialogContent {...props} />;
}

function PlaylistInfoDialogContent({
  open,
  title,
  submitLabel,
  initialName = "",
  initialDescription = "",
  initialCoverUrl = "",
  showDescription = false,
  showCover = false,
  onSubmit,
  onClose,
}: PlaylistInfoDialogProps) {
  const { t } = useI18n();
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);
  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState(initialDescription);
  const [cover, setCover] = useState<PlaylistCoverInput | null>(null);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const wasOpenRef = useRef(false);
  const { dialogProps, requestClose } = useDialogTransition(open, onClose);

  // 只在「关闭 → 打开」的边沿重置表单，避免提交成功后父组件回写详情导致
  // 正在播放退场动画的弹窗被重新清空/抢焦点。
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      setName(initialName);
      setDescription(initialDescription ?? "");
      setCover(null);
      setError("");
      setSubmitting(false);
      if (fileRef.current) fileRef.current.value = "";
      const timer = window.setTimeout(() => {
        nameRef.current?.focus();
        nameRef.current?.select();
      }, 60);
      return () => window.clearTimeout(timer);
    }
    if (!open) {
      wasOpenRef.current = false;
    }
  }, [open, initialName, initialDescription]);

  const handleCoverChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setError(t("playlist.coverInvalidType"));
      return;
    }
    if (file.size > MAX_COVER_BYTES) {
      setError(t("playlist.coverTooLarge"));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      if (!result) {
        setError(t("playlist.coverInvalidType"));
        return;
      }
      setCover({ dataUrl: result, fileName: file.name });
      if (error) setError("");
    };
    reader.onerror = () => setError(t("playlist.coverInvalidType"));
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError(t("playlist.nameRequired"));
      nameRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      await onSubmit({
        name: trimmedName,
        description: description.trim(),
        cover,
      });
      requestClose();
    } catch (err) {
      setError(String(err));
      setSubmitting(false);
    }
  };

  const coverPreview = cover?.dataUrl || initialCoverUrl;

  return (
    <dialog
      aria-labelledby="playlist-info-title"
      {...dialogProps}
      className={`${dialogProps.className} am-dialog-glass`}
    >
      <LiquidGlass
        variant="drawer"
        radius={20}
        reducedTransparency={reducedTransparency}
        gaussianGlass={gaussianGlass}
        className="w-full"
      >
        <form className="p-6" onSubmit={handleSubmit}>
          <div className="flex items-center justify-between mb-4 gap-4">
            <h1
              id="playlist-info-title"
              className="text-[17px] font-bold min-w-0 truncate"
            >
              {title}
            </h1>
            <GlassCloseButton
              onClick={requestClose}
              disabled={submitting}
              ariaLabel={t("common.close")}
            />
          </div>

          <div className="space-y-4">
            <input
              ref={nameRef}
              type="text"
              value={name}
              maxLength={40}
              aria-label={t("playlist.nameLabel")}
              placeholder={t("playlist.namePlaceholderCreate")}
              onChange={(event) => {
                setName(event.target.value);
                if (error) setError("");
              }}
              className="w-full h-10 rounded-[14px] px-3 text-[13.5px] outline-none select-text focus:ring-2 focus:ring-[var(--accent)]/40"
              style={{
                backgroundColor: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />

            {showCover && (
              <div>
                <div className="flex items-center gap-3">
                  <div
                    className="w-24 h-24 rounded-[16px] overflow-hidden shrink-0 bg-[var(--lg-inset-bg)] flex items-center justify-center"
                    style={{ border: "1px solid var(--border-subtle)" }}
                  >
                    {coverPreview ? (
                      <img
                        src={coverPreview}
                        alt=""
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <AmPlaylistIcon
                        className="w-8 h-8"
                        style={{ color: "var(--text-tertiary)" }}
                      />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => fileRef.current?.click()}
                        disabled={submitting}
                        className="am-pressable inline-flex items-center gap-1.5 px-3 h-8 rounded-full text-[12.5px] font-semibold cursor-pointer disabled:opacity-50"
                        style={{
                          backgroundColor: "var(--bg-input)",
                          color: "var(--text-primary)",
                        }}
                      >
                        <ImagePlus className="w-3.5 h-3.5" />
                        <span>
                          {coverPreview
                            ? t("playlist.coverChange")
                            : t("playlist.coverUpload")}
                        </span>
                      </button>
                      {cover && (
                        <button
                          type="button"
                          onClick={() => setCover(null)}
                          disabled={submitting}
                          className="am-pressable px-2.5 h-8 rounded-full text-[12.5px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {t("playlist.coverRemove")}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={handleCoverChange}
                />
              </div>
            )}

            {showDescription && (
              <textarea
                rows={4}
                value={description}
                aria-label={t("playlist.descLabel")}
                placeholder={t("playlist.descPlaceholder")}
                onChange={(event) => setDescription(event.target.value)}
                className="w-full rounded-[14px] p-3 text-[13.5px] outline-none resize-none select-text focus:ring-2 focus:ring-[var(--accent)]/40"
                style={{
                  backgroundColor: "var(--bg-input)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              />
            )}

            {error && (
              <p
                className="text-[12.5px] leading-snug"
                style={{ color: "var(--accent)" }}
              >
                {error}
              </p>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={requestClose}
                disabled={submitting}
                className="am-pressable px-4 h-9 rounded-full text-[13px] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                disabled={submitting || !name.trim()}
                className="am-pressable inline-flex items-center justify-center gap-2 px-5 h-9 rounded-full text-[13px] font-semibold text-[var(--accent-ink)] disabled:opacity-50 cursor-pointer"
                style={{ backgroundColor: "var(--accent)" }}
              >
                {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{submitLabel}</span>
              </button>
            </div>
          </div>
        </form>
      </LiquidGlass>
    </dialog>
  );
}

/**
 * 侧栏「创建的歌单」+ 号打开的全局新建弹窗。成功后刷新侧栏歌单列表并直接进入新歌单。
 */
export function PlaylistCreateDialog() {
  const open = useUiStore((s) => s.playlistCreateOpen);
  if (!open) return null;
  return <PlaylistCreateDialogContent />;
}

function PlaylistCreateDialogContent() {
  const { t } = useI18n();
  const open = useUiStore((s) => s.playlistCreateOpen);
  const setOpen = useUiStore((s) => s.setPlaylistCreateOpen);
  const setRoute = useUiStore((s) => s.setRoute);
  const showToast = useUiStore((s) => s.showToast);
  const refreshPlaylists = useAuthStore((s) => s.refreshPlaylists);

  const handleSubmit = async ({ name, cover }: PlaylistInfoValues) => {
    if (!isTauriRuntime()) {
      throw new Error(t("playlist.desktopOnly"));
    }
    const id = await api.ncmPlaylistCreate(name);
    if (cover) {
      // 歌单已创建成功：封面上传失败不回滚歌单，仅提示，仍进入新歌单。
      try {
        await api.ncmPlaylistSetCover(id, cover.dataUrl, cover.fileName);
      } catch (err) {
        showToast(t("playlist.coverFailed", { error: String(err) }));
      }
    }
    await refreshPlaylists().catch(() => {});
    showToast(t("playlist.createdToast", { name }));
    setRoute({ kind: "playlist", id });
  };

  return (
    <PlaylistInfoDialog
      open={open}
      title={t("playlist.createTitle")}
      submitLabel={t("playlist.createSubmit")}
      showCover
      onSubmit={handleSubmit}
      onClose={() => setOpen(false)}
    />
  );
}

/**
 * 全局编辑歌单信息弹窗：歌单页的分段按钮与侧栏右键菜单的「编辑」都打开它。
 * 保存后同步侧栏摘要，并通过 `playlistInfoPatch` 通知正在显示该歌单的页面。
 */
export function PlaylistEditDialog() {
  const target = useUiStore((s) => s.playlistEditTarget);
  if (!target) return null;
  return <PlaylistEditDialogContent />;
}

function PlaylistEditDialogContent() {
  const { t } = useI18n();
  const target = useUiStore((s) => s.playlistEditTarget);
  const setTarget = useUiStore((s) => s.setPlaylistEditTarget);
  const notifyPlaylistInfoUpdated = useUiStore(
    (s) => s.notifyPlaylistInfoUpdated,
  );
  const showToast = useUiStore((s) => s.showToast);
  const refreshPlaylists = useAuthStore((s) => s.refreshPlaylists);
  const refreshQqPlaylists = useAuthStore((s) => s.refreshQqPlaylists);
  const refreshAmPlaylists = useAuthStore((s) => s.refreshAmPlaylists);
  const patchPlaylist = useAuthStore((s) => s.patchPlaylist);
  const source = target?.source ?? "ncm";
  const isQq = source === "qq";
  const isAm = source === "am";

  const handleSubmit = async ({
    name,
    description,
    cover,
  }: PlaylistInfoValues) => {
    if (!target) return;
    const id = target.id;
    if (isAm) {
      const playlistId = target.mid || String(target.id);
      try {
        await api.amPlaylistUpdate(playlistId, name, description);
      } catch (err) {
        // 交给表单弹窗在内部显示失败原因并保持打开。
        throw new Error(String(err));
      }
      await refreshAmPlaylists().catch(() => {});
      notifyPlaylistInfoUpdated({ id, name, description });
      showToast(t("playlist.updatedToast"));
      return;
    }
    if (isQq) {
      let newCoverUrl: string | null = null;
      try {
        const coverDataUrl = cover
          ? await toSquareJpegDataUrl(cover.dataUrl)
          : null;
        newCoverUrl = await api.qqPlaylistUpdate(
          id,
          name,
          description,
          coverDataUrl,
        );
      } catch (err) {
        // 交给表单弹窗在内部显示失败原因并保持打开。
        throw new Error(String(err));
      }
      await refreshQqPlaylists().catch(() => {});
      notifyPlaylistInfoUpdated({
        id,
        name,
        description,
        ...(newCoverUrl ? { coverImgUrl: newCoverUrl } : {}),
        ...(newCoverUrl ? { coverChanged: true } : {}),
      });
      showToast(t("playlist.updatedToast"));
      return;
    }
    try {
      await api.ncmPlaylistUpdate(id, name, description);
      if (cover) {
        await api.ncmPlaylistSetCover(id, cover.dataUrl, cover.fileName);
      }
    } catch (err) {
      // 交给表单弹窗在内部显示失败原因并保持打开。
      throw new Error(String(err));
    }
    await refreshPlaylists().catch(() => {});
    const summary = useAuthStore
      .getState()
      .playlists.find((p) => p.id === id);
    const coverImgUrl = cover ? summary?.coverImgUrl || undefined : undefined;
    patchPlaylist(id, { name, description });
    notifyPlaylistInfoUpdated({
      id,
      name,
      description,
      ...(coverImgUrl ? { coverImgUrl } : {}),
      ...(cover ? { coverChanged: true } : {}),
    });
    showToast(t("playlist.updatedToast"));
  };

  return (
    <PlaylistInfoDialog
      open={Boolean(target)}
      title={t("playlist.editTitle")}
      submitLabel={t("common.save")}
      initialName={target?.name ?? ""}
      initialDescription={target?.description ?? ""}
      initialCoverUrl={target?.coverImgUrl ?? ""}
      showDescription
      showCover={!isAm}
      onSubmit={handleSubmit}
      onClose={() => setTarget(null)}
    />
  );
}

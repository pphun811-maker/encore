import { useEffect, useRef, useState } from "react";
import { ListMusic, X } from "lucide-react";
import { resizeCover } from "../lib/format";
import { api } from "../lib/tauri";
import { useAuthStore } from "../store/useAuthStore";
import { useUiStore } from "../store/useUiStore";

export function AddToPlaylistDialog() {
  const track = useUiStore((s) => s.addToPlaylistTrack);
  const setTrack = useUiStore((s) => s.setAddToPlaylistTrack);
  const setLoginOpen = useUiStore((s) => s.setLoginOpen);
  const showToast = useUiStore((s) => s.showToast);

  const user = useAuthStore((s) => s.user);
  const playlists = useAuthStore((s) => s.playlists);

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [submittingId, setSubmittingId] = useState<number | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (track && !dialog.open) {
      dialog.showModal();
    } else if (!track && dialog.open) {
      dialog.close();
    }
  }, [track]);

  const ownedPlaylists = user
    ? playlists.filter((p) => !p.subscribed && p.creatorId === user.userId)
    : [];

  const handleSelect = async (playlistId: number, playlistName: string) => {
    if (!track) return;
    setSubmittingId(playlistId);
    try {
      await api.ncmPlaylistAddTrack(playlistId, track.id);
      showToast(`已将《${track.name}》添加到「${playlistName}」`);
      setTrack(null);
    } catch (err) {
      showToast(`收藏失败: ${String(err)}`);
    } finally {
      setSubmittingId(null);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="add-pl-title"
      onClose={() => setTrack(null)}
      className="am-dialog"
      {...({ closedby: "any" } as Record<string, string>)}
    >
      <div className="p-6">
        <div className="flex items-center justify-between mb-4">
          <div className="min-w-0 pr-4">
            <h1 id="add-pl-title" className="text-[17px] font-bold">
              收藏到歌单
            </h1>
            {track && (
              <p
                className="text-[12.5px] truncate mt-0.5"
                style={{ color: "var(--text-secondary)" }}
              >
                {track.name}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => setTrack(null)}
            aria-label="关闭"
            className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{
              backgroundColor: "var(--bg-card)",
              color: "var(--text-secondary)",
            }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {!user ? (
          <div className="py-8 text-center space-y-3">
            <p
              className="text-[13.5px]"
              style={{ color: "var(--text-secondary)" }}
            >
              请先登录网易云账号后收藏歌曲
            </p>
            <button
              type="button"
              onClick={() => {
                setTrack(null);
                setLoginOpen(true);
              }}
              className="am-pressable px-5 py-2 rounded-full text-[13px] font-semibold text-white cursor-pointer"
              style={{ backgroundColor: "var(--accent)" }}
            >
              前往登录
            </button>
          </div>
        ) : (
          <div className="max-h-[320px] overflow-y-auto am-scroll space-y-1">
            {ownedPlaylists.map((pl) => (
              <button
                key={pl.id}
                type="button"
                disabled={submittingId !== null}
                onClick={() => void handleSelect(pl.id, pl.name)}
                className="w-full flex items-center gap-3 p-2 rounded-[10px] hover:bg-[var(--bg-hover)] transition-colors duration-150 text-left disabled:opacity-50 cursor-pointer"
              >
                {pl.coverImgUrl ? (
                  <span className="am-cover-hairline block w-10 h-10 rounded-[7px] overflow-hidden shrink-0 bg-[var(--bg-card)]">
                    <img
                      src={resizeCover(pl.coverImgUrl, 96)}
                      alt=""
                      className="w-full h-full object-cover"
                    />
                  </span>
                ) : (
                  <div className="w-10 h-10 rounded-[7px] bg-[var(--bg-card)] flex items-center justify-center shrink-0">
                    <ListMusic className="w-4 h-4" />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="text-[14px] font-medium truncate">
                    {pl.name}
                  </div>
                  <div
                    className="text-[12px] tabular-nums"
                    style={{ color: "var(--text-tertiary)" }}
                  >
                    {pl.trackCount} 首歌曲
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </dialog>
  );
}

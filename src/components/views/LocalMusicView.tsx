import { useEffect, useMemo, useState } from "react";
import {
  FolderOpen,
  Loader2,
  Music2,
  RefreshCw,
  Shuffle,
} from "lucide-react";
import { useRouteAmbient } from "../../hooks/useRouteAmbient";
import { useI18n } from "../../i18n";
import {
  formatArtists,
  formatBytes,
  formatHoursMinutes,
  resizeCover,
} from "../../lib/format";
import { SOLID_CAPSULE_GLOSS } from "../../lib/solidCapsuleGloss";
import { getTrackUid } from "../../lib/track";
import { useLocalStore } from "../../store/useLocalStore";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useUiStore } from "../../store/useUiStore";
import type { TrackOrigin } from "../../types/music";
import { AmPlayIcon } from "../AppleMusicIcons";
import { ListSearchBox } from "../ListSearchBox";
import { TrackList } from "../TrackList";

const LOCAL_ORIGIN: TrackOrigin = { kind: "local" };

export function LocalMusicView() {
  const { t, locale } = useI18n();
  const snapshot = useLocalStore((s) => s.snapshot);
  const loaded = useLocalStore((s) => s.loaded);
  const loading = useLocalStore((s) => s.loading);
  const scanning = useLocalStore((s) => s.scanning);
  const error = useLocalStore((s) => s.error);
  const bootstrap = useLocalStore((s) => s.bootstrap);
  const chooseFolder = useLocalStore((s) => s.chooseFolder);
  const refresh = useLocalStore((s) => s.refresh);

  const playTrackList = usePlayerStore((s) => s.playTrackList);
  const playShuffled = usePlayerStore((s) => s.playShuffled);
  const setPageHeader = useUiStore((s) => s.setPageHeader);
  const showToast = useUiStore((s) => s.showToast);
  const matchingLocate = useUiStore((s) =>
    s.pendingLocate?.origin.kind === "local" ? s.pendingLocate : null,
  );

  const [query, setQuery] = useState("");

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  const tracks = snapshot?.tracks ?? [];
  const leadCover = tracks[0]?.album.picUrl;
  const covers = useMemo(() => {
    const byAlbum = new Map<string, string>();
    for (const track of tracks) {
      if (!track.album.picUrl) continue;
      const key = `${track.album.name}|${formatArtists(track)}`;
      if (!byAlbum.has(key)) byAlbum.set(key, track.album.picUrl);
    }
    return Array.from(byAlbum.values()).slice(0, 4);
  }, [tracks]);
  const totalDurationMs = useMemo(
    () =>
      tracks.reduce((sum, track) => sum + Math.max(0, track.durationMs), 0),
    [tracks],
  );
  const filteredTracks = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return tracks;
    return tracks.filter((track) => {
      const haystack = [
        track.name,
        formatArtists(track),
        track.album.name,
        track.localPath ?? "",
        track.fileFormat ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(keyword);
    });
  }, [query, tracks]);

  useRouteAmbient(leadCover);

  useEffect(() => {
    if (!matchingLocate) return;
    if (!loaded || (loading && !snapshot)) return;
    if (!snapshot?.root || tracks.length === 0) {
      useUiStore.getState().clearPendingLocate(matchingLocate.nonce);
      showToast(t("menu.locateSourceUnavailable"));
      return;
    }
    const exists = tracks.some(
      (tr) =>
        getTrackUid(tr) === matchingLocate.trackUid ||
        tr.id === matchingLocate.trackId,
    );
    if (!exists) {
      useUiStore.getState().clearPendingLocate(matchingLocate.nonce);
      showToast(t("menu.locateTrackNotFound"));
      return;
    }
    if (query.trim()) {
      const inFiltered = filteredTracks.some(
        (tr) =>
          getTrackUid(tr) === matchingLocate.trackUid ||
          tr.id === matchingLocate.trackId,
      );
      if (!inFiltered) {
        setQuery("");
      }
    }
  }, [
    matchingLocate,
    loaded,
    loading,
    snapshot,
    tracks,
    query,
    filteredTracks,
    showToast,
    t,
  ]);

  useEffect(() => {
    if (!snapshot?.root) {
      setPageHeader(null);
      return;
    }
    setPageHeader({
      title: t("nav.local"),
      coverUrl: leadCover,
      onPlay:
        tracks.length > 0
          ? () => playTrackList(tracks, 0, false, null, null, LOCAL_ORIGIN)
          : undefined,
    });
    return () => setPageHeader(null);
  }, [leadCover, locale, playTrackList, setPageHeader, snapshot?.root, tracks]);

  if (loading && !snapshot) {
    return (
      <div className="max-w-[1360px] mx-auto px-8 pt-3 pb-10 animate-pulse">
        <div className="flex items-end gap-8">
          <div className="w-[228px] h-[228px] rounded-[18px] bg-[var(--bg-card)]" />
          <div className="flex-1 space-y-3 pb-2">
            <div className="h-8 w-[280px] rounded-lg bg-[var(--bg-card)]" />
            <div className="h-4 w-[420px] rounded bg-[var(--bg-card)]" />
            <div className="h-10 w-64 rounded-full bg-[var(--bg-card)]" />
          </div>
        </div>
      </div>
    );
  }

  const hasLibrary = Boolean(snapshot?.root);

  return (
    <div className="pb-6">
      <div className="relative px-8 pt-3 pb-8">
        <div className="relative z-10 max-w-[1360px] mx-auto flex flex-col sm:flex-row sm:items-end gap-8">
          <div className="relative w-[228px] h-[228px] shrink-0">
            {leadCover && (
              <img
                src={resizeCover(leadCover, 500)}
                alt=""
                aria-hidden="true"
                className="absolute inset-0 w-full h-full object-cover rounded-[20px] translate-y-4 scale-[0.92] blur-xl opacity-48 pointer-events-none"
              />
            )}
            <div className="am-cover-hairline relative z-10 w-full h-full rounded-[18px] overflow-hidden bg-[var(--bg-card)] shadow-[0_14px_34px_-12px_rgba(0,0,0,0.42)]">
              {covers.length > 0 ? (
                <div className="grid grid-cols-2 grid-rows-2 w-full h-full gap-0.5 bg-black/10">
                  {Array.from({ length: 4 }).map((_, index) => {
                    const cover = covers[index];
                    return cover ? (
                      <img
                        key={`${cover}-${index}`}
                        src={resizeCover(cover, 320)}
                        alt=""
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div
                        key={`empty-${index}`}
                        className="w-full h-full"
                        style={{
                          background:
                            "linear-gradient(145deg, color-mix(in srgb, var(--accent) 28%, transparent), rgba(24,24,28,.6))",
                        }}
                      />
                    );
                  })}
                </div>
              ) : (
                <div
                  className="w-full h-full flex items-center justify-center text-white/80"
                  style={{
                    background:
                      "linear-gradient(145deg, var(--accent-top) 0%, color-mix(in srgb, var(--accent) 72%, black) 58%, #2a2023 100%)",
                  }}
                >
                  <Music2 className="w-16 h-16 opacity-75" />
                </div>
              )}
            </div>
          </div>

          <div className="min-w-0 flex-1 space-y-2.5 pb-1">
            <div className="flex items-center gap-2">
              <h1 className="text-[34px] font-bold tracking-[-0.032em] leading-tight">
                {t("nav.local")}
              </h1>
              {scanning && (
                <span
                  className="inline-flex items-center gap-1.5 text-[12px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  {t("local.scanning")}
                </span>
              )}
            </div>

            {snapshot?.root && (
              <button
                type="button"
                onClick={() => void chooseFolder()}
                disabled={scanning}
                data-tooltip={snapshot.root}
                data-tooltip-anchor="cursor"
                className="am-pressable inline-flex items-center gap-2 max-w-full px-3 h-8 rounded-full text-[12.5px] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
                style={{
                  backgroundColor: "var(--bg-card)",
                  color: "var(--text-secondary)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate max-w-[520px]">{snapshot.root}</span>
              </button>
            )}

            <div
              className="flex flex-wrap items-center gap-4 text-[13px] tabular-nums"
              style={{ color: "var(--text-secondary)" }}
            >
              <span>{t("common.songsCount", { count: tracks.length })}</span>
              {tracks.length > 0 && (
                <span>
                  {t("album.totalDuration", {
                    duration: formatHoursMinutes(Math.max(60000, totalDurationMs)),
                  })}
                </span>
              )}
              {snapshot && snapshot.totalBytes > 0 && (
                <span>{formatBytes(snapshot.totalBytes)}</span>
              )}
              {snapshot && snapshot.skippedFiles > 0 && (
                <span>
                  {t("local.skippedFiles", { count: snapshot.skippedFiles })}
                </span>
              )}
            </div>

            <p
              className="text-[13px] leading-relaxed max-w-[680px]"
              style={{ color: "var(--text-tertiary)" }}
            >
              {t("local.formatsNote")}
            </p>

            {error && (
              <p className="text-[12.5px]" style={{ color: "var(--accent)" }}>
                {error}
              </p>
            )}

            <div className="flex items-center gap-3 pt-2.5">
              <button
                type="button"
                disabled={tracks.length === 0 || scanning}
                onClick={() =>
                  playTrackList(tracks, 0, false, null, null, LOCAL_ORIGIN)
                }
                className="am-pressable inline-flex items-center gap-2 px-6 h-[40px] rounded-full text-[14px] font-semibold text-[var(--accent-ink)] disabled:opacity-40 cursor-pointer"
                style={{
                  background:
                    "linear-gradient(180deg, var(--accent-top) 0%, var(--accent) 100%)",
                  boxShadow:
                    "inset 0 1px 0 rgba(255,255,255,0.26), 0 8px 18px -6px var(--accent-glow)",
                }}
              >
                <AmPlayIcon className="w-4 h-4" />
                <span>{t("common.playAll")}</span>
              </button>
              <button
                type="button"
                disabled={tracks.length === 0 || scanning}
                onClick={() => playShuffled(tracks, null, null, LOCAL_ORIGIN)}
                className="am-pressable inline-flex items-center gap-2 px-6 h-[40px] rounded-full text-[14px] font-semibold hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
                style={{
                  ...SOLID_CAPSULE_GLOSS,
                  color: "var(--accent)",
                }}
              >
                <Shuffle className="w-4 h-4" />
                <span>{t("common.shuffle")}</span>
              </button>
              <button
                type="button"
                onClick={() => void (hasLibrary ? refresh() : chooseFolder())}
                disabled={scanning}
                aria-label={
                  hasLibrary ? t("local.rescan") : t("local.selectFolderShort")
                }
                data-tooltip={
                  hasLibrary ? t("local.rescan") : t("local.selectFolderShort")
                }
                className="am-pressable w-[40px] h-[40px] rounded-full flex items-center justify-center hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
                style={{
                  ...SOLID_CAPSULE_GLOSS,
                  color: "var(--text-secondary)",
                }}
              >
                {hasLibrary ? (
                  <RefreshCw
                    className={`w-4 h-4 ${scanning ? "animate-spin" : ""}`}
                  />
                ) : (
                  <FolderOpen className="w-4 h-4" />
                )}
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="px-6 max-w-[1360px] mx-auto">
        {!hasLibrary || tracks.length === 0 ? (
          <div
            className="mt-1 px-8 py-16 rounded-[20px] flex flex-col items-center justify-center text-center"
            style={{
              backgroundColor: "var(--bg-input)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div
              className="w-16 h-16 rounded-[20px] flex items-center justify-center mb-4"
              style={{
                background:
                  "linear-gradient(145deg, color-mix(in srgb, var(--accent) 20%, transparent), color-mix(in srgb, var(--accent) 6%, transparent))",
                color: "var(--accent)",
              }}
            >
              {scanning ? (
                <Loader2 className="w-7 h-7 animate-spin" />
              ) : (
                <FolderOpen className="w-7 h-7" />
              )}
            </div>
            <h2 className="text-[18px] font-bold tracking-[-0.02em]">
              {scanning ? t("local.scanningTitle") : t("local.emptyTitle")}
            </h2>
            <p
              className="text-[13px] mt-1.5 max-w-[440px]"
              style={{ color: "var(--text-secondary)" }}
            >
              {t("local.emptyDesc")}
            </p>
            <button
              type="button"
              onClick={() => void chooseFolder()}
              disabled={scanning}
              className="am-pressable mt-5 inline-flex items-center gap-2 px-6 h-[40px] rounded-full text-[14px] font-semibold text-[var(--accent-ink)] disabled:opacity-40 cursor-pointer"
              style={{
                background:
                  "linear-gradient(180deg, var(--accent-top) 0%, var(--accent) 100%)",
                boxShadow:
                  "inset 0 1px 0 rgba(255,255,255,0.26), 0 8px 18px -6px var(--accent-glow)",
              }}
            >
              <FolderOpen className="w-4 h-4" />
              <span>{t("local.chooseFolder")}</span>
            </button>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between gap-4 px-3.5 pb-3">
              <ListSearchBox
                value={query}
                onChange={setQuery}
                placeholder={t("local.filterPlaceholder")}
                ariaLabel={t("local.filterPlaceholder")}
              />
            </div>
            <TrackList
              tracks={filteredTracks}
              mode="local"
              trackOrigin={LOCAL_ORIGIN}
              locateRequest={matchingLocate}
            />
          </>
        )}
      </div>
    </div>
  );
}

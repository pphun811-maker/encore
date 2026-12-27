import { useEffect, useMemo, useRef, useState } from "react";
import { Check, FolderOpen, ImagePlus, Plus, Shuffle } from "lucide-react";
import { useI18n } from "../../i18n";
import {
  extractCoverPalette,
  type CoverPalette,
} from "../../lib/coverPalette";
import { formatHoursMinutes, resizeCover } from "../../lib/format";
import { SOLID_CAPSULE_GLOSS } from "../../lib/solidCapsuleGloss";
import { useRouteAmbient } from "../../hooks/useRouteAmbient";
import { api, isTauriRuntime } from "../../lib/tauri";
import { getTrackUid } from "../../lib/track";
import { useAlbumWallStore } from "../../store/useAlbumWallStore";
import { useAuthStore } from "../../store/useAuthStore";
import { useLocalStore } from "../../store/useLocalStore";
import { useCoverOverrideStore } from "../../store/useCoverOverrideStore";
import {
  getOriginalNcmAlbumCover,
  usePlayerStore,
} from "../../store/usePlayerStore";
import { useUiStore } from "../../store/useUiStore";
import type { AlbumDetail, Track, TrackOrigin } from "../../types/music";
import { AmPlayIcon } from "../AppleMusicIcons";
import { ArtistLinks } from "../ArtistLinks";
import { ClampedText } from "../ClampedText";
import { DescriptionDialog } from "../DescriptionDialog";
import { TrackList } from "../TrackList";

interface AlbumViewProps {
  albumId?: number;
  source?: "ncm" | "qq" | "am";
  albumMid?: string;
  localAlbumKey?: string;
}

function formatTotalRuntime(tracks: AlbumDetail["tracks"]): string {
  const totalMs = tracks.reduce((sum, t) => sum + Math.max(0, t.durationMs), 0);
  return formatHoursMinutes(Math.max(60000, totalMs));
}

function DetailSkeleton() {
  return (
    <div className="px-8 pt-3 pb-10 max-w-[1360px] mx-auto animate-pulse">
      <div className="flex flex-col sm:flex-row sm:items-end gap-8 pb-8">
        <div className="w-[228px] h-[228px] rounded-[18px] bg-[var(--bg-card)] shrink-0" />
        <div className="flex-1 space-y-3 pb-1">
          <div className="h-8 w-2/5 rounded-lg bg-[var(--bg-card)]" />
          <div className="h-5 w-1/4 rounded-md bg-[var(--bg-card)]" />
          <div className="h-4 w-1/3 rounded-md bg-[var(--bg-card)]" />
          <div className="flex gap-3 pt-2">
            <div className="h-10 w-28 rounded-full bg-[var(--bg-card)]" />
            <div className="h-10 w-32 rounded-full bg-[var(--bg-card)]" />
          </div>
        </div>
      </div>
      <div className="space-y-2 mt-4">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="h-12 rounded-[14px] bg-[var(--bg-card)]/65" />
        ))}
      </div>
    </div>
  );
}

export function AlbumView({
  albumId,
  source = "ncm",
  albumMid,
  localAlbumKey,
}: AlbumViewProps) {
  const { t } = useI18n();
  const isLocalMode = Boolean(localAlbumKey);
  const isQqMode = !isLocalMode && source === "qq";
  const isAmMode = !isLocalMode && source === "am";
  const [ncmDetail, setNcmDetail] = useState<AlbumDetail | null>(null);
  const [palette, setPalette] = useState<CoverPalette | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [descOpen, setDescOpen] = useState(false);

  const localSnapshot = useLocalStore((s) => s.snapshot);
  const localLoaded = useLocalStore((s) => s.loaded);
  const bootstrapLocal = useLocalStore((s) => s.bootstrap);

  // Narrow wall selectors so background metaCache/colorCache writes never re-render AlbumView.
  const wallNcmSyncedAt = useAlbumWallStore((s) => s.wall.ncmSyncedAt);
  const wallNcmSyncedUserId = useAlbumWallStore((s) => s.wall.ncmSyncedUserId);
  const bootstrapWall = useAlbumWallStore((s) => s.bootstrap);
  const syncNcm = useAlbumWallStore((s) => s.syncNcm);
  const toggleNcmAlbumSaved = useAlbumWallStore((s) => s.toggleNcmAlbumSaved);
  const toggleQqAlbumOnWall = useAlbumWallStore((s) => s.toggleQqAlbumOnWall);
  const toggleAmAlbumOnWall = useAlbumWallStore((s) => s.toggleAmAlbumOnWall);
  const toggleLocalAlbumOnWall = useAlbumWallStore((s) => s.toggleLocalAlbumOnWall);
  const recordAlbumMeta = useAlbumWallStore((s) => s.recordAlbumMeta);
  const authUser = useAuthStore((s) => s.user);

  const proxyPort = usePlayerStore((s) => s.proxyPort);
  const playTrackList = usePlayerStore((s) => s.playTrackList);
  const playShuffled = usePlayerStore((s) => s.playShuffled);
  const setPageHeader = useUiStore((s) => s.setPageHeader);
  const openAlbumMenu = useUiStore((s) => s.openAlbumMenu);
  const showToast = useUiStore((s) => s.showToast);
  const coverEnrichMode = useUiStore((s) => s.settings.coverEnrichMode);
  const openCoverPicker = useCoverOverrideStore((s) => s.openPicker);
  const triggerAutoEnrich = useCoverOverrideStore((s) => s.triggerAutoEnrich);
  const overrideCover = useCoverOverrideStore((s) =>
    !isLocalMode && !isQqMode && !isAmMode && albumId && albumId > 0
      ? s.overrides[albumId]
      : undefined,
  );

  useEffect(() => {
    void bootstrapWall();
  }, [bootstrapWall]);

  useEffect(() => {
    if (!isLocalMode) return;
    void bootstrapLocal();
  }, [isLocalMode, bootstrapLocal]);

  const localResolved = useMemo(() => {
    if (!isLocalMode || !localAlbumKey || !localSnapshot) return null;
    const summary = localSnapshot.albums?.find((a) => a.key === localAlbumKey);
    if (!summary) return null;
    const byId = new Map(localSnapshot.tracks.map((tr) => [tr.id, tr]));
    const tracks = summary.trackIds
      .map((id) => byId.get(id))
      .filter((tr): tr is Track => Boolean(tr));
    const detail: AlbumDetail = {
      id: 0,
      name: summary.name,
      picUrl: summary.picUrl,
      artists: summary.artists,
      publishTime: summary.year ? Date.UTC(summary.year, 0, 1) : 0,
      company: summary.fileFormat || t("album.localBadge"),
      description: "",
      tracks,
    };
    return { detail, summary };
  }, [isLocalMode, localAlbumKey, localSnapshot, t]);

  useEffect(() => {
    if (isLocalMode) {
      setLoading(!localLoaded);
      setError("");
      setPalette(null);
      return;
    }
    if (isAmMode) {
      if (!albumMid || !isTauriRuntime()) {
        setLoading(false);
        return;
      }
      let cancelled = false;
      setLoading(true);
      setError("");
      setPalette(null);
      void api
        .amAlbumDetail(albumMid)
        .then((res) => {
          if (!cancelled) {
            setNcmDetail(res);
            setLoading(false);
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setError(String(err));
            setLoading(false);
          }
        });
      return () => {
        cancelled = true;
      };
    }
    if (isQqMode) {
      if (!albumMid || !isTauriRuntime()) {
        setLoading(false);
        return;
      }
      let cancelled = false;
      setLoading(true);
      setError("");
      setPalette(null);
      void api
        .qqAlbumDetail(albumMid)
        .then((res) => {
          if (!cancelled) {
            setNcmDetail(res);
            setLoading(false);
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setError(String(err));
            setLoading(false);
          }
        });
      return () => {
        cancelled = true;
      };
    }
    if (!albumId || !isTauriRuntime()) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    setPalette(null);
    void api
      .ncmAlbumDetail(albumId)
      .then((res) => {
        if (!cancelled) {
          setNcmDetail(res);
          setLoading(false);
          recordAlbumMeta(res.id, {
            publishTime: res.publishTime > 0 ? res.publishTime : -1,
            size: res.tracks.length > 0 ? res.tracks.length : null,
          });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(String(err));
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [albumId, albumMid, isQqMode, isAmMode, isLocalMode, localLoaded, recordAlbumMeta]);

  // 打开网易云专辑页时轻量校验收藏状态（未登录或无变化时不会重新拉取）
  useEffect(() => {
    if (isLocalMode || isQqMode || isAmMode || !albumId || !authUser) return;
    const elapsed = Date.now() - wallNcmSyncedAt;
    if (
      wallNcmSyncedUserId !== authUser.userId ||
      elapsed > 60_000
    ) {
      void syncNcm(authUser.userId, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLocalMode, isQqMode, isAmMode, albumId, authUser?.userId, wallNcmSyncedUserId, wallNcmSyncedAt, syncNcm]);

  const detail = isLocalMode ? (localResolved?.detail ?? null) : ncmDetail;
  const effectivePicUrl = overrideCover || detail?.picUrl || "";
  const localSummary = localResolved?.summary ?? null;
  const wallKey = isLocalMode
    ? (localAlbumKey ?? "")
    : isAmMode
      ? (detail?.mid || albumMid ? `am:${detail?.mid || albumMid}` : "")
      : isQqMode
        ? (detail?.mid || albumMid ? `qq:${detail?.mid || albumMid}` : "")
        : detail && detail.id > 0
          ? `ncm:${detail.id}`
          : "";
  const customAlbumTitle = useAlbumWallStore((s) =>
    wallKey ? s.wall.customTitles?.[wallKey] ?? "" : "",
  );
  const onAlbumWall = useAlbumWallStore((s) => {
    if (isLocalMode) {
      return localAlbumKey ? s.isLocalAlbumOnWall(localAlbumKey) : false;
    }
    if (isAmMode) {
      const mid = detail?.mid || albumMid || "";
      return mid ? s.isAmAlbumSaved(mid) : false;
    }
    if (isQqMode) {
      const mid = detail?.mid || albumMid || "";
      return mid ? s.isQqAlbumSaved(mid) : false;
    }
    return detail && detail.id > 0 ? s.isNcmAlbumSaved(detail.id) : false;
  });
  const displayAlbumName = customAlbumTitle.trim() || detail?.name || "";

  const albumOrigin = useMemo<TrackOrigin | null>(() => {
    if (isLocalMode) {
      return localAlbumKey ? { kind: "local-album", key: localAlbumKey } : null;
    }
    if (isAmMode) {
      const mid = detail?.mid || albumMid;
      return mid
        ? { kind: "album", id: detail?.id ?? albumId ?? 0, source: "am", mid }
        : null;
    }
    if (isQqMode) {
      const mid = detail?.mid || albumMid;
      return mid
        ? { kind: "album", id: detail?.id ?? albumId ?? 0, source: "qq", mid }
        : null;
    }
    const id = detail?.id ?? albumId ?? 0;
    return id > 0 ? { kind: "album", id, source: "ncm" } : null;
  }, [albumId, albumMid, detail?.id, detail?.mid, isAmMode, isLocalMode, isQqMode, localAlbumKey]);

  const matchingLocate = useUiStore((s) => {
    const req = s.pendingLocate;
    if (!req) return null;
    if (isLocalMode) {
      return req.origin.kind === "local-album" &&
        req.origin.key === localAlbumKey
        ? req
        : null;
    }
    if (req.origin.kind !== "album") return null;
    if ((req.origin.source ?? "ncm") !== source) return null;
    if (isAmMode || isQqMode) {
      return (req.origin.mid || "") === (albumMid || "") ? req : null;
    }
    return req.origin.id === albumId ? req : null;
  });

  useEffect(() => {
    if (!matchingLocate || loading) return;
    if (error || !detail) {
      useUiStore.getState().clearPendingLocate(matchingLocate.nonce);
      showToast(t("menu.locateSourceUnavailable"));
      return;
    }
    const exists = detail.tracks.some(
      (tr) =>
        getTrackUid(tr) === matchingLocate.trackUid ||
        tr.id === matchingLocate.trackId,
    );
    if (!exists) {
      useUiStore.getState().clearPendingLocate(matchingLocate.nonce);
      showToast(t("menu.locateTrackNotFound"));
    }
  }, [matchingLocate, loading, error, detail, showToast, t]);

  const previousOverrideStateRef = useRef<{
    albumId: number | undefined;
    cover: string | undefined;
  }>({ albumId: undefined, cover: undefined });
  useEffect(() => {
    const previous = previousOverrideStateRef.current;
    previousOverrideStateRef.current = {
      albumId,
      cover: overrideCover,
    };
    if (
      previous.albumId === albumId &&
      previous.cover &&
      !overrideCover &&
      !isLocalMode &&
      !isQqMode &&
      !isAmMode &&
      albumId &&
      albumId > 0 &&
      isTauriRuntime()
    ) {
      let cancelled = false;
      void api
        .ncmAlbumDetail(albumId)
        .then((res) => {
          if (!cancelled) {
            setNcmDetail(res);
            setLoading(false);
          }
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    }
  }, [overrideCover, isLocalMode, isQqMode, isAmMode, albumId]);

  useEffect(() => {
    if (isLocalMode || isQqMode || isAmMode || !ncmDetail || ncmDetail.id <= 0) return;
    if (coverEnrichMode === "off") return;
    const artistName = ncmDetail.artists
      .map((artist) => artist.name)
      .filter(Boolean)
      .join(" / ");
    void triggerAutoEnrich({
      albumId: ncmDetail.id,
      albumName: ncmDetail.name,
      artistName,
      originalPicUrl:
        getOriginalNcmAlbumCover(ncmDetail.id) ?? ncmDetail.picUrl,
    });
  }, [
    ncmDetail,
    coverEnrichMode,
    isLocalMode,
    isQqMode,
    isAmMode,
    triggerAutoEnrich,
  ]);

  useEffect(() => {
    if (!effectivePicUrl) return;
    let cancelled = false;
    void extractCoverPalette(effectivePicUrl, proxyPort).then((pal) => {
      if (!cancelled) setPalette(pal);
    });
    return () => {
      cancelled = true;
    };
  }, [effectivePicUrl, proxyPort]);

  // Never leave the reader open across an album change.
  useEffect(() => {
    setDescOpen(false);
  }, [detail?.id, localAlbumKey]);

  useEffect(() => {
    if (!detail) {
      setPageHeader(null);
      return;
    }
    setPageHeader({
      title: displayAlbumName || detail.name,
      coverUrl: effectivePicUrl,
      onPlay:
        detail.tracks.length > 0
          ? () =>
              playTrackList(
                detail.tracks,
                0,
                false,
                null,
                !isLocalMode && detail.id > 0
                  ? { type: "album", id: detail.id }
                  : null,
                albumOrigin,
              )
          : undefined,
    });
    return () => setPageHeader(null);
  }, [
    albumOrigin,
    detail,
    displayAlbumName,
    effectivePicUrl,
    isLocalMode,
    playTrackList,
    setPageHeader,
  ]);

  useRouteAmbient(effectivePicUrl, palette?.fromImage ? palette.deep : null);

  if (loading) {
    return <DetailSkeleton />;
  }

  if (error || !detail) {
    return (
      <div className="py-20 text-center text-[14px] text-[var(--text-secondary)]">
        {error || (isLocalMode ? t("album.localNotFound") : t("album.loadFailed"))}
      </div>
    );
  }

  const cover = resizeCover(effectivePicUrl, 500);
  const ambientThumb = resizeCover(effectivePicUrl, 64);
  const publishDate =
    !isLocalMode && detail.publishTime > 0
      ? new Date(detail.publishTime).toISOString().slice(0, 10)
      : "";
  const publishYear = isLocalMode
    ? (localSummary?.year ?? null)
    : detail.publishTime > 0
      ? new Date(detail.publishTime).getFullYear()
      : null;

  const openCoverContextMenu = (x: number, y: number, hold: boolean) => {
    const resolvedSource = isLocalMode ? "local" : source;
    const originalPicUrl =
      !isLocalMode && !isQqMode && !isAmMode && detail.id > 0
        ? (getOriginalNcmAlbumCover(detail.id) ?? detail.picUrl)
        : detail.picUrl;
    openAlbumMenu({
      x,
      y,
      key:
        wallKey ||
        (isLocalMode
          ? (localAlbumKey ?? "local-cover")
          : detail.id > 0
            ? `ncm:${detail.id}`
            : `album:${detail.name}`),
      source: resolvedSource,
      ncmId:
        !isLocalMode && !isQqMode && !isAmMode && detail.id > 0
          ? detail.id
          : undefined,
      qqMid: isQqMode ? (detail.mid || albumMid) : undefined,
      amMid: isAmMode ? (detail.mid || albumMid) : undefined,
      localKey: isLocalMode ? localAlbumKey : undefined,
      name: displayAlbumName || detail.name,
      originalName: detail.name,
      artists: detail.artists,
      picUrl: originalPicUrl,
      size: detail.tracks.length,
      publishTime: detail.publishTime > 0 ? detail.publishTime : null,
      folderPath: localSummary?.folderPath ?? null,
      surface: "cover",
      hold,
    });
  };

  return (
    <div className="pb-6">
      {/* Apple Music Seamless Album Hero */}
      <div className="relative px-8 pt-3 pb-8">
        <div className="relative z-10 max-w-[1360px] mx-auto flex flex-col sm:flex-row sm:items-end gap-8">
          <div className="relative w-[228px] h-[228px] shrink-0">
            {ambientThumb && (
              <img
                src={ambientThumb}
                alt=""
                aria-hidden="true"
                className="absolute inset-0 w-full h-full object-cover rounded-[20px] translate-y-4 scale-[0.92] blur-xl opacity-48 pointer-events-none"
              />
            )}
            <div
              onPointerDown={(e) => {
                if (e.button !== 2) return;
                e.preventDefault();
                e.stopPropagation();
                openCoverContextMenu(e.clientX, e.clientY, true);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (e.button === 0 && !useUiStore.getState().albumMenu) {
                  const rect = e.currentTarget.getBoundingClientRect();
                  openCoverContextMenu(
                    e.clientX || rect.left + rect.width / 2,
                    e.clientY || rect.top + rect.height / 2,
                    false,
                  );
                }
              }}
              className="am-cover-hairline group/cover relative z-10 w-full h-full rounded-[18px] overflow-hidden bg-[var(--bg-card)] shadow-[0_14px_34px_-12px_rgba(0,0,0,0.42)]"
            >
              <img
                src={cover}
                alt={detail.name}
                className="w-full h-full object-cover"
              />
              {!isLocalMode && !isQqMode && !isAmMode && detail.id > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    openCoverPicker({
                      albumId: detail.id,
                      albumName: detail.name,
                      artistName: detail.artists
                        .map((artist) => artist.name)
                        .filter(Boolean)
                        .join(" / "),
                      originalPicUrl:
                        getOriginalNcmAlbumCover(detail.id) ?? detail.picUrl,
                      currentPicUrl: effectivePicUrl,
                    })
                  }
                  aria-label={t("coverPicker.title")}
                  data-tooltip={t("coverPicker.title")}
                  className="am-pressable absolute right-2.5 bottom-2.5 z-20 inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full text-white text-[11.5px] font-medium bg-black/60 backdrop-blur-md opacity-0 group-hover/cover:opacity-100 focus-visible:opacity-100 transition-opacity cursor-pointer"
                >
                  <ImagePlus className="w-3.5 h-3.5" />
                  <span>{t("coverPicker.matchButton")}</span>
                </button>
              )}
            </div>
          </div>

          <div className="min-w-0 flex-1 space-y-2.5 pb-1">
            <h1 className="text-[32px] font-bold tracking-[-0.03em] leading-tight line-clamp-2 select-text cursor-text">
              {displayAlbumName}
            </h1>

            <div
              className="text-[17px] font-semibold"
              style={{ color: "var(--accent)" }}
            >
              <ArtistLinks
                artists={detail.artists}
                source={isLocalMode ? "local" : source}
              />
            </div>

            <div
              className="flex flex-wrap items-center gap-4 text-[13px] tabular-nums"
              style={{ color: "var(--text-secondary)" }}
            >
              {publishDate ? (
                <span>{t("album.releasedOn", { date: publishDate })}</span>
              ) : publishYear ? (
                <span>{publishYear}</span>
              ) : null}
              <span>{t("common.songsCount", { count: detail.tracks.length })}</span>
              {detail.company && <span>{detail.company}</span>}
            </div>

            {detail.description && (
              <ClampedText
                text={detail.description}
                onMore={() => setDescOpen(true)}
                className="max-w-[680px]"
                textClassName="text-[13.5px] leading-relaxed select-text cursor-text overflow-hidden"
                color="var(--text-secondary)"
              />
            )}

            <div className="flex flex-wrap items-center gap-3 pt-2.5">
              <button
                type="button"
                disabled={detail.tracks.length === 0}
                onClick={() =>
                  playTrackList(
                    detail.tracks,
                    0,
                    false,
                    null,
                    !isLocalMode && detail.id > 0
                      ? { type: "album", id: detail.id }
                      : null,
                    albumOrigin,
                  )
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
                <span>{t("common.play")}</span>
              </button>
              <button
                type="button"
                disabled={detail.tracks.length === 0}
                onClick={() =>
                  playShuffled(
                    detail.tracks,
                    null,
                    !isLocalMode && detail.id > 0
                      ? { type: "album", id: detail.id }
                      : null,
                    albumOrigin,
                  )
                }
                className="am-pressable inline-flex items-center gap-2 px-6 h-[40px] rounded-full text-[14px] font-semibold hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
                style={{
                  ...SOLID_CAPSULE_GLOSS,
                  backgroundColor: "var(--bg-card)",
                  color: "var(--accent)",
                }}
              >
                <Shuffle className="w-4 h-4" />
                <span>{t("common.shuffle")}</span>
              </button>
              {((!isLocalMode && (detail.id > 0 || Boolean(detail.mid || albumMid))) || (isLocalMode && localAlbumKey)) && (
                <button
                  type="button"
                  onClick={() => {
                    if (isLocalMode && localAlbumKey) {
                      toggleLocalAlbumOnWall(localAlbumKey, displayAlbumName);
                    } else if (isAmMode) {
                      const mid = detail.mid || albumMid || "";
                      if (mid) {
                        toggleAmAlbumOnWall({
                          id: detail.id,
                          name: detail.name,
                          picUrl: detail.picUrl,
                          artists: detail.artists,
                          size: detail.tracks.length,
                          publishTime:
                            detail.publishTime > 0 ? detail.publishTime : null,
                          source: "am",
                          mid,
                        });
                      }
                    } else if (isQqMode) {
                      const mid = detail.mid || albumMid || "";
                      if (mid) {
                        toggleQqAlbumOnWall({
                          id: detail.id,
                          name: detail.name,
                          picUrl: detail.picUrl,
                          artists: detail.artists,
                          size: detail.tracks.length,
                          publishTime:
                            detail.publishTime > 0 ? detail.publishTime : null,
                          source: "qq",
                          mid,
                        });
                      }
                    } else if (detail.id > 0) {
                      void toggleNcmAlbumSaved({
                        id: detail.id,
                        name: detail.name,
                        picUrl: detail.picUrl,
                        artists: detail.artists,
                        size: detail.tracks.length,
                        publishTime:
                          detail.publishTime > 0 ? detail.publishTime : null,
                      });
                    }
                  }}
                  className="am-pressable inline-flex items-center gap-2 px-5 h-[40px] rounded-full text-[14px] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={
                    onAlbumWall
                      ? {
                          ...SOLID_CAPSULE_GLOSS,
                          backgroundColor: "var(--bg-card)",
                          color: "var(--text-primary)",
                        }
                      : {
                          ...SOLID_CAPSULE_GLOSS,
                          backgroundColor: "var(--bg-card)",
                          color: "var(--accent)",
                        }
                  }
                >
                  {onAlbumWall ? (
                    <Check
                      className="w-4 h-4"
                      style={{ color: "var(--accent)" }}
                    />
                  ) : (
                    <Plus className="w-4 h-4" />
                  )}
                  <span>
                    {onAlbumWall ? t("album.inWall") : t("album.addToWall")}
                  </span>
                </button>
              )}
              {isLocalMode && localSummary?.folderPath && (
                <button
                  type="button"
                  onClick={() =>
                    void api
                      .revealInExplorer(localSummary.folderPath!)
                      .catch((err) =>
                        showToast(
                          t("albumWall.openFolderFailed", {
                            error: String(err),
                          }),
                        ),
                      )
                  }
                  className="am-pressable inline-flex items-center gap-2 px-5 h-[40px] rounded-full text-[14px] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{
                    ...SOLID_CAPSULE_GLOSS,
                    backgroundColor: "var(--bg-card)",
                    color: "var(--text-primary)",
                  }}
                >
                  <FolderOpen className="w-4 h-4" />
                  <span>{t("albumWall.openFolder")}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="px-6 max-w-[1360px] mx-auto">
        <TrackList
          tracks={detail.tracks}
          variant="album"
          hideAlbum
          playSource={
            !isLocalMode && detail.id > 0
              ? { type: "album", id: detail.id }
              : null
          }
          trackOrigin={albumOrigin}
          locateRequest={matchingLocate}
        />

        {/* Apple Music Album Release & Copyright Footer (zero middle-dot separators) */}
        {detail.tracks.length > 0 && (
          <footer
            className="mt-1 pt-5 px-3.5 space-y-1 text-[12px] tabular-nums select-text"
            style={{
              color: "var(--text-tertiary)",
              borderTop: "1px solid var(--border-subtle)",
            }}
          >
            {publishDate && (
              <div>{t("album.releaseDate", { date: publishDate })}</div>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <span>{t("common.songsCount", { count: detail.tracks.length })}</span>
              <span>
                {t("album.totalDuration", {
                  duration: formatTotalRuntime(detail.tracks),
                })}
              </span>
            </div>
            {(detail.company || publishYear) && (
              <div>
                ℗ {publishYear ? `${publishYear} ` : ""}
                {detail.company || detail.artists.map((a) => a.name).join(" / ")}
              </div>
            )}
          </footer>
        )}
      </div>

      <DescriptionDialog
        open={descOpen}
        text={detail.description}
        onClose={() => setDescOpen(false)}
      />
    </div>
  );
}

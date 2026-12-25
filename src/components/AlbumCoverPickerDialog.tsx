import { useEffect, useRef, useState, type FormEvent } from "react";
import { Disc3, ImagePlus, RotateCcw, Search } from "lucide-react";
import { useDialogTransition } from "../hooks/useDialogTransition";
import { useI18n } from "../i18n";
import { resizeCover } from "../lib/format";
import { api } from "../lib/tauri";
import { useScrollEdges } from "../lib/useScrollEdges";
import {
  type AlbumCoverPickerTarget,
  useCoverOverrideStore,
} from "../store/useCoverOverrideStore";
import { useUiStore } from "../store/useUiStore";
import type {
  CoverCandidate,
  CoverOverrideEntry,
} from "../types/music";
import { GlassCloseButton } from "./GlassCloseButton";
import { LiquidGlass } from "./LiquidGlass";

export function AlbumCoverPickerDialog() {
  const target = useCoverOverrideStore((s) => s.pickerTarget);
  if (!target) return null;
  return <AlbumCoverPickerDialogContent target={target} />;
}

function AlbumCoverPickerDialogContent({
  target,
}: {
  target: AlbumCoverPickerTarget;
}) {
  const { t } = useI18n();
  const closePicker = useCoverOverrideStore((s) => s.closePicker);
  const overrideCoverUrl = useCoverOverrideStore(
    (s) => s.overrides[target.albumId],
  );
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);
  const showToast = useUiStore((s) => s.showToast);

  const { dialogProps, requestClose } = useDialogTransition(true, () => {
    closePicker();
  });

  const [query, setQuery] = useState(
    `${target.albumName} ${target.artistName}`.trim(),
  );
  const [overrideInfo, setOverrideInfo] = useState<
    CoverOverrideEntry | null | undefined
  >(undefined);
  const [candidates, setCandidates] = useState<CoverCandidate[]>([]);
  const [searching, setSearching] = useState(true);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const scrollEdges = useScrollEdges(
    scrollRef,
    `${candidates.length}-${searching}-${searchError ?? ""}-${busy ?? ""}`,
  );

  useEffect(() => {
    let cancelled = false;
    setQuery(`${target.albumName} ${target.artistName}`.trim());
    setOverrideInfo(undefined);
    setCandidates([]);
    setSearching(true);
    setSearchError(null);
    setActionError(null);
    setBusy(null);

    void api
      .getAlbumCoverOverrideInfo(target.albumId)
      .then((info) => {
        if (!cancelled) setOverrideInfo(info);
      })
      .catch(() => {
        if (!cancelled) setOverrideInfo(null);
      });
    void api
      .searchAlbumCoverCandidates({
        albumName: target.albumName,
        artistName: target.artistName,
      })
      .then((items) => {
        if (cancelled) return;
        setCandidates(items);
        setSearching(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setSearchError(String(err));
        setSearching(false);
      });

    return () => {
      cancelled = true;
    };
  }, [target.albumId, target.albumName, target.artistName]);

  const sourceLabel = (source: string): string => {
    switch (source) {
      case "itunes":
        return t("coverPicker.sourceAppleMusic");
      case "deezer":
        return t("coverPicker.sourceDeezer");
      case "qq":
        return t("coverPicker.sourceQqMusic");
      case "kugou":
        return t("coverPicker.sourceKugouMusic");
      case "caa":
        return t("coverPicker.sourceCoverArtArchive");
      default:
        return source;
    }
  };

  const currentStatus = (() => {
    if (overrideInfo === undefined) return t("coverPicker.loadingCurrent");
    if (!overrideInfo) return t("coverPicker.statusOriginal");
    if (overrideInfo.kind === "pinned-original") {
      return t("coverPicker.statusOriginalPinned");
    }
    if (overrideInfo.kind === "manual") {
      return overrideInfo.source === "local"
        ? t("coverPicker.statusLocalManual")
        : t("coverPicker.statusManual");
    }
    if (overrideInfo.kind === "auto") {
      return t("coverPicker.statusAuto", {
        source: sourceLabel(overrideInfo.source),
      });
    }
    return t("coverPicker.statusOriginal");
  })();

  const hasActiveOverride = overrideInfo
    ? overrideInfo.kind !== "pinned-original"
    : Boolean(overrideCoverUrl);
  const canReset = hasActiveOverride && !busy;
  const summaryCover =
    overrideCoverUrl || target.currentPicUrl || target.originalPicUrl;
  const summaryCoverSrc = resizeCover(summaryCover, 96);

  const runSearch = async () => {
    if (searching) return;
    const searchQuery =
      query.trim() || `${target.albumName} ${target.artistName}`.trim();
    setSearching(true);
    setSearchError(null);
    setActionError(null);
    try {
      const items = await api.searchAlbumCoverCandidates({
        albumName: target.albumName,
        artistName: target.artistName,
        queryOverride: searchQuery,
      });
      setCandidates(items);
    } catch (err) {
      setCandidates([]);
      setSearchError(String(err));
    } finally {
      setSearching(false);
    }
  };

  const handleSearchSubmit = (event: FormEvent) => {
    event.preventDefault();
    void runSearch();
  };

  const handleSelectCandidate = async (candidate: CoverCandidate) => {
    if (busy) return;
    setBusy(`candidate:${candidate.coverUrl}`);
    setActionError(null);
    try {
      const entry = await api.setAlbumCoverOverride({
        albumId: target.albumId,
        coverUrl: candidate.coverUrl,
        source: candidate.source,
      });
      useCoverOverrideStore
        .getState()
        .applyLocalUpdate(entry.albumId, entry.coverUrl);
      showToast(
        t("coverPicker.appliedToast", {
          source: sourceLabel(candidate.source),
        }),
      );
      requestClose();
    } catch (err) {
      setActionError(t("coverPicker.applyFailed", { error: String(err) }));
    } finally {
      setBusy(null);
    }
  };

  const handlePickLocal = async () => {
    if (busy) return;
    setBusy("local");
    setActionError(null);
    try {
      const entry = await api.pickAndSetLocalAlbumCover(target.albumId);
      if (!entry) return;
      useCoverOverrideStore
        .getState()
        .applyLocalUpdate(entry.albumId, entry.coverUrl);
      showToast(t("coverPicker.localAppliedToast"));
      requestClose();
    } catch (err) {
      setActionError(t("coverPicker.localFailed", { error: String(err) }));
    } finally {
      setBusy(null);
    }
  };

  const handleReset = async () => {
    if (!canReset) return;
    setBusy("reset");
    setActionError(null);
    try {
      await api.resetAlbumCoverOverride(target.albumId, true);
      useCoverOverrideStore.getState().applyLocalUpdate(target.albumId, null);
      showToast(t("coverPicker.restoredToast"));
      requestClose();
    } catch (err) {
      setActionError(t("coverPicker.resetFailed", { error: String(err) }));
    } finally {
      setBusy(null);
    }
  };

  const candidateBusy = Boolean(busy?.startsWith("candidate:"));

  return (
    <dialog
      aria-labelledby="album-cover-picker-title"
      {...dialogProps}
      className={`${dialogProps.className} am-dialog-glass`}
      style={{ width: "min(92vw, 720px)", maxWidth: "min(92vw, 720px)" }}
    >
      <LiquidGlass
        variant="drawer"
        radius={20}
        reducedTransparency={reducedTransparency}
        gaussianGlass={gaussianGlass}
        className="w-full"
      >
        <div className="p-6 space-y-4 max-h-[min(84vh,640px)] flex flex-col overflow-hidden select-none">
          <div className="flex items-start justify-between gap-4 shrink-0">
            <h1
              id="album-cover-picker-title"
              className="text-[18px] font-bold tracking-[-0.02em]"
            >
              {t("coverPicker.title")}
            </h1>
            <GlassCloseButton
              onClick={requestClose}
              ariaLabel={t("common.close")}
            />
          </div>

          <div
            className="flex items-center gap-3 p-2.5 rounded-[14px] shrink-0"
            style={{
              backgroundColor: "var(--bg-input)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <span
              className="am-cover-hairline block w-12 h-12 rounded-[9px] overflow-hidden shrink-0 flex items-center justify-center"
              style={{
                backgroundColor: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              {summaryCoverSrc ? (
                <img
                  src={summaryCoverSrc}
                  alt=""
                  className="w-full h-full object-cover"
                />
              ) : (
                <Disc3
                  className="w-4 h-4"
                  style={{ color: "var(--text-tertiary)" }}
                />
              )}
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[13.5px] font-semibold truncate">
                {target.albumName || t("coverPicker.unknownAlbum")}
              </div>
              <div
                className="text-[12px] truncate"
                style={{ color: "var(--text-secondary)" }}
              >
                {target.artistName || t("common.unknownArtist")}
              </div>
              <div
                className="text-[11px] mt-0.5 truncate"
                style={{ color: "var(--text-tertiary)" }}
              >
                {currentStatus}
              </div>
            </div>
          </div>

          <form
            className="flex items-center gap-2 shrink-0"
            onSubmit={handleSearchSubmit}
          >
            <input
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("coverPicker.searchPlaceholder")}
              aria-label={t("coverPicker.searchPlaceholder")}
              className="flex-1 min-w-0 h-[40px] px-3.5 rounded-[12px] text-[13.5px] outline-none placeholder:text-[var(--text-tertiary)] focus:ring-2 focus:ring-[var(--accent)]"
              style={{
                backgroundColor: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />
            <button
              type="submit"
              disabled={searching}
              className="am-pressable inline-flex items-center gap-1.5 h-[40px] px-4 rounded-full text-[13px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer shrink-0 disabled:opacity-45"
              style={{
                backgroundColor: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              <Search className="w-3.5 h-3.5" />
              <span>{t("coverPicker.search")}</span>
            </button>
          </form>

          <div
            ref={scrollRef}
            data-at-top={scrollEdges.atTop ? "true" : "false"}
            data-at-bottom={scrollEdges.atBottom ? "true" : "false"}
            className="am-queue-mask flex-1 min-h-[120px] max-h-[340px] overflow-y-auto am-hide-native-scrollbar pr-1"
          >
            {searching ? (
              <div
                className="h-full min-h-[160px] flex items-center justify-center text-[13px]"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("coverPicker.searching")}
              </div>
            ) : searchError ? (
              <div
                className="h-full min-h-[160px] flex items-center justify-center text-[13px] text-center px-4"
                style={{ color: "var(--accent)" }}
              >
                {t("coverPicker.searchFailed", { error: searchError })}
              </div>
            ) : candidates.length === 0 ? (
              <div
                className="h-full min-h-[160px] flex items-center justify-center text-[13px] text-center px-4"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("coverPicker.noResults")}
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 p-0.5">
                {candidates.map((candidate) => (
                  <button
                    key={`${candidate.source}-${candidate.coverUrl}`}
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => void handleSelectCandidate(candidate)}
                    className="am-pressable text-left rounded-[14px] overflow-hidden cursor-pointer disabled:opacity-60"
                    style={{
                      backgroundColor: "var(--bg-input)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div
                      className="relative aspect-square overflow-hidden"
                      style={{ backgroundColor: "var(--bg-input)" }}
                    >
                      {candidate.previewUrl ? (
                        <img
                          src={resizeCover(candidate.previewUrl, 300)}
                          alt={`${candidate.albumName} ${candidate.sourceLabel}`}
                          loading="lazy"
                          decoding="async"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div
                          className="w-full h-full flex items-center justify-center"
                          style={{ color: "var(--text-tertiary)" }}
                        >
                          <Disc3 className="w-1/3 h-1/3" />
                        </div>
                      )}
                      <span className="absolute top-1.5 left-1.5 px-2 h-5 rounded-full text-[10.5px] font-semibold text-white bg-black/68 inline-flex items-center">
                        {candidate.sourceLabel}
                      </span>
                      <span className="absolute top-1.5 right-1.5 px-2 h-5 rounded-full text-[10.5px] font-semibold text-white bg-black/68 inline-flex items-center tabular-nums">
                        {t("coverPicker.matchScore", {
                          score: candidate.score,
                        })}
                      </span>
                    </div>
                    <div className="p-2.5 space-y-1">
                      <div className="text-[12.5px] font-semibold truncate">
                        {candidate.albumName}
                      </div>
                      <div
                        className="text-[11px] truncate"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {candidate.artistName || t("common.unknownArtist")}
                      </div>
                      <div
                        className="text-[10.5px] tabular-nums"
                        style={{ color: "var(--text-tertiary)" }}
                      >
                        {candidate.resolution}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          {(actionError || candidateBusy) && (
            <div
              className="text-[12px] shrink-0"
              style={{
                color: actionError ? "var(--accent)" : "var(--text-secondary)",
              }}
            >
              {actionError || t("coverPicker.applying")}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 shrink-0">
            <button
              type="button"
              onClick={() => void handlePickLocal()}
              disabled={Boolean(busy)}
              className="am-pressable inline-flex items-center gap-1.5 h-8 px-3.5 rounded-full text-[12.5px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-45"
              style={{
                backgroundColor: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              <ImagePlus className="w-3.5 h-3.5" />
              <span>
                {busy === "local"
                  ? t("coverPicker.applying")
                  : t("coverPicker.pickLocal")}
              </span>
            </button>
            <button
              type="button"
              onClick={() => void handleReset()}
              disabled={!canReset}
              className="am-pressable inline-flex items-center gap-1.5 h-8 px-3.5 rounded-full text-[12.5px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-40"
              style={{
                backgroundColor: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>
                {busy === "reset"
                  ? t("coverPicker.applying")
                  : t("coverPicker.restoreOriginal")}
              </span>
            </button>
          </div>
        </div>
      </LiquidGlass>
    </dialog>
  );
}

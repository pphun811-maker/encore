import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { useI18n } from "../../i18n";
import { formatPlayCount, resizeCover } from "../../lib/format";
import { api, isTauriRuntime } from "../../lib/tauri";
import { useUiStore } from "../../store/useUiStore";
import type { SearchResult } from "../../types/music";
import { AmPlayIcon } from "../AppleMusicIcons";
import { TrackList } from "../TrackList";

interface SearchViewProps {
  keyword: string;
}

/**
 * A few searches are jokes rather than queries. Matched on the keyword with every whitespace
 * character dropped (half-width and full-width alike) and case folded, so "Nuru Po" and
 * "nurupo" land on the same entry.
 */
const SEARCH_EASTER_EGGS: Record<string, string> = {
  nurupo: "Ga!",
  ぬるぽ: "ガッ！",
};

function searchEasterEgg(keyword: string): string | null {
  return SEARCH_EASTER_EGGS[keyword.replace(/\s+/g, "").toLowerCase()] ?? null;
}

export function SearchView({ keyword }: SearchViewProps) {
  const { t } = useI18n();
  const [tab, setTab] = useState<"songs" | "artists" | "playlists">("songs");
  const [result, setResult] = useState<SearchResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const setRoute = useUiStore((s) => s.setRoute);
  // Every submitted search bumps this, a repeat of the same keyword included: the route itself
  // does not change then (so nothing above re-renders), but the query still has to run again.
  const searchNonce = useUiStore((s) => s.searchNonce);

  useEffect(() => {
    if (!keyword.trim() || !isTauriRuntime()) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    void api
      .ncmSearch(keyword, 50, 0)
      .then((res) => {
        if (!cancelled) {
          setResult(res);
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
    // `searchNonce` is the re-run trigger, not an input to the request.
  }, [keyword, searchNonce]);

  const egg = searchEasterEgg(keyword);

  const renderResults = () => {
    if (!result) return null;

    if (tab === "songs") {
      return <TrackList tracks={result.songs} playbackMode="insert-next" />;
    }

    if (tab === "artists") {
      if (result.artists.length === 0) {
        return (
          <div className="py-16 text-center text-[14px] text-[var(--text-tertiary)]">
            {t("search.noArtists")}
          </div>
        );
      }
      return (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-6">
          {result.artists.map((artist) => (
            <button
              key={artist.id}
              type="button"
              onClick={() => setRoute({ kind: "artist", id: artist.id })}
              className="group flex flex-col items-center text-center cursor-pointer"
            >
              <div className="relative aspect-square w-full rounded-full overflow-hidden bg-[var(--bg-card)] shadow-[0_10px_26px_-10px_rgba(0,0,0,0.32)] mb-3">
                {artist.picUrl ? (
                  <img
                    src={resizeCover(artist.picUrl, 400)}
                    alt={artist.name}
                    loading="lazy"
                    className="w-full h-full object-cover group-hover:scale-[1.035] transition-transform duration-300"
                  />
                ) : (
                  <div
                    className="w-full h-full flex items-center justify-center text-[40px] font-bold text-white"
                    style={{
                      background:
                        "linear-gradient(145deg, rgba(250,35,59,0.9), rgba(80,80,90,0.95))",
                    }}
                  >
                    {artist.name.slice(0, 1).toUpperCase()}
                  </div>
                )}
                <div className="absolute inset-0 bg-black/0 group-hover:bg-black/14 transition-colors duration-200" />
              </div>
              <div className="text-[14px] font-semibold truncate max-w-full group-hover:text-[var(--accent)] transition-colors duration-150">
                {artist.name}
              </div>
              {artist.aliases.length > 0 && (
                <div
                  className="text-[12px] mt-0.5 truncate max-w-full"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {artist.aliases.join(" / ")}
                </div>
              )}
            </button>
          ))}
        </div>
      );
    }

    if (result.playlists.length === 0) {
      return (
        <div className="py-16 text-center text-[14px] text-[var(--text-tertiary)]">
          {t("search.noPlaylists")}
        </div>
      );
    }

    return (
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-6">
        {result.playlists.map((pl) => (
          <button
            key={pl.id}
            type="button"
            onClick={() => setRoute({ kind: "playlist", id: pl.id })}
            className="group text-left cursor-pointer"
          >
            <div className="am-cover-hairline relative aspect-square rounded-[16px] overflow-hidden bg-[var(--bg-card)] shadow-[0_10px_26px_-10px_rgba(0,0,0,0.32)] mb-2.5">
              <img
                src={resizeCover(pl.coverImgUrl, 400)}
                alt={pl.name}
                loading="lazy"
                className="w-full h-full object-cover group-hover:scale-[1.035] transition-transform duration-300"
              />
              <div className="absolute inset-0 bg-black/0 group-hover:bg-black/18 transition-colors duration-200 flex items-end justify-end p-3">
                <span
                  className="w-9 h-9 rounded-full flex items-center justify-center text-white opacity-0 group-hover:opacity-100 translate-y-1.5 group-hover:translate-y-0 transition-[opacity,transform] duration-200 shadow-lg"
                  style={{ backgroundColor: "rgba(250, 35, 59, 0.92)" }}
                >
                  <AmPlayIcon className="w-4 h-4 ml-0.5" />
                </span>
              </div>
            </div>
            <div className="text-[13.5px] font-medium line-clamp-2 group-hover:text-[var(--accent)] transition-colors duration-150">
              {pl.name}
            </div>
            <div
              className="text-[12px] mt-0.5 truncate flex items-center gap-2"
              style={{ color: "var(--text-secondary)" }}
            >
              <span className="truncate">{pl.creatorName}</span>
              {pl.playCount > 0 && (
                <span className="shrink-0 tabular-nums">
                  {t("common.playCountShort", {
                    count: formatPlayCount(pl.playCount),
                  })}
                </span>
              )}
            </div>
          </button>
        ))}
      </div>
    );
  };

  return (
    <div className="px-8 pt-2 pb-0 max-w-[1360px] mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-[30px] font-bold tracking-[-0.03em]">
          {egg ?? t("search.heading", { keyword })}
        </h1>

        <div
          className="inline-grid grid-cols-3 p-1 rounded-full"
          style={{ backgroundColor: "var(--bg-input)" }}
          role="tablist"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "songs"}
            onClick={() => setTab("songs")}
            className={`px-5 h-[30px] text-[13px] font-semibold rounded-full transition-[background-color,color,box-shadow] duration-150 cursor-pointer ${
              tab === "songs"
                ? "bg-[var(--bg-window)] shadow-sm text-[var(--text-primary)]"
                : "text-[var(--text-secondary)]"
            }`}
          >
            {t("search.tabSongs")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "artists"}
            onClick={() => setTab("artists")}
            className={`px-5 h-[30px] text-[13px] font-semibold rounded-full transition-[background-color,color,box-shadow] duration-150 cursor-pointer ${
              tab === "artists"
                ? "bg-[var(--bg-window)] shadow-sm text-[var(--text-primary)]"
                : "text-[var(--text-secondary)]"
            }`}
          >
            {t("search.tabArtists")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "playlists"}
            onClick={() => setTab("playlists")}
            className={`px-5 h-[30px] text-[13px] font-semibold rounded-full transition-[background-color,color,box-shadow] duration-150 cursor-pointer ${
              tab === "playlists"
                ? "bg-[var(--bg-window)] shadow-sm text-[var(--text-primary)]"
                : "text-[var(--text-secondary)]"
            }`}
          >
            {t("search.tabPlaylists")}
          </button>
        </div>
      </div>

      {loading ? (
        <div className="py-20 flex items-center justify-center gap-2 text-[14px] text-[var(--text-secondary)]">
          <Loader2 className="w-5 h-5 animate-spin" />
          <span>{t("search.searching")}</span>
        </div>
      ) : error ? (
        <div className="py-16 text-center text-[14px] text-[var(--text-secondary)]">
          {t("search.failed", { error })}
        </div>
      ) : (
        renderResults()
      )}
    </div>
  );
}

import { Fragment } from "react";
import { useI18n } from "../i18n";
import { useUiStore } from "../store/useUiStore";
import type { ArtistBrief, TrackSource } from "../types/music";

interface ArtistLinksProps {
  artists: ArtistBrief[];
  source?: TrackSource;
  className?: string;
  linkClassName?: string;
}

export function ArtistLinks({
  artists,
  source,
  className = "",
  linkClassName = "hover:text-[var(--text-primary)] transition-colors duration-150 cursor-pointer",
}: ArtistLinksProps) {
  const { t } = useI18n();
  if (!artists || artists.length === 0) {
    return <span className={className}>{t("common.unknownArtist")}</span>;
  }

  return (
    <span className={className}>
      {artists.map((artist, idx) => {
        const resolvedSource =
          artist.source ?? (source === "am" || source === "qq" ? source : undefined);
        const isAm = resolvedSource === "am";
        const isQq = resolvedSource === "qq" || (!resolvedSource && Boolean(artist.mid));
        const canNavigate = isAm ? Boolean(artist.mid) : isQq ? Boolean(artist.mid) : artist.id > 0;
        return (
          <Fragment key={`${resolvedSource ?? "ncm"}-${artist.mid || artist.id}-${idx}`}>
            {idx > 0 && <span className="opacity-70"> / </span>}
            {canNavigate ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  useUiStore.getState().setRoute(
                    isAm
                      ? {
                          kind: "artist",
                          id: artist.id,
                          source: "am",
                          mid: artist.mid,
                        }
                      : isQq
                        ? {
                            kind: "artist",
                            id: artist.id,
                            source: "qq",
                            mid: artist.mid,
                          }
                        : { kind: "artist", id: artist.id },
                  );
                }}
                className={`inline text-left ${linkClassName}`}
              >
                {artist.name}
              </button>
            ) : (
              <span>{artist.name}</span>
            )}
          </Fragment>
        );
      })}
    </span>
  );
}

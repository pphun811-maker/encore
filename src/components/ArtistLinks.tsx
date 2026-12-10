import { Fragment } from "react";
import { useUiStore } from "../store/useUiStore";
import type { ArtistBrief } from "../types/music";

interface ArtistLinksProps {
  artists: ArtistBrief[];
  className?: string;
  linkClassName?: string;
}

export function ArtistLinks({
  artists,
  className = "",
  linkClassName = "hover:text-[var(--text-primary)] transition-colors duration-150 cursor-pointer",
}: ArtistLinksProps) {
  const setRoute = useUiStore((s) => s.setRoute);

  if (!artists || artists.length === 0) {
    return <span className={className}>未知艺人</span>;
  }

  return (
    <span className={className}>
      {artists.map((artist, idx) => (
        <Fragment key={`${artist.id}-${idx}`}>
          {idx > 0 && <span className="opacity-70"> / </span>}
          {artist.id > 0 ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setRoute({ kind: "artist", id: artist.id });
              }}
              className={`inline text-left ${linkClassName}`}
            >
              {artist.name}
            </button>
          ) : (
            <span>{artist.name}</span>
          )}
        </Fragment>
      ))}
    </span>
  );
}

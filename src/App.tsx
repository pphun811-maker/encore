import { useEffect } from "react";
import { AddToPlaylistDialog } from "./components/AddToPlaylistDialog";
import { LoginDialog } from "./components/LoginDialog";
import { LyricsOverlay } from "./components/LyricsOverlay";
import { PlayerBar } from "./components/PlayerBar";
import { QueueDrawer } from "./components/QueueDrawer";
import { SettingsDialog } from "./components/SettingsDialog";
import { Sidebar } from "./components/Sidebar";
import { TitleBar } from "./components/TitleBar";
import { Toast } from "./components/Toast";
import { TrackContextMenu } from "./components/TrackContextMenu";
import { AlbumView } from "./components/views/AlbumView";
import { ArtistView } from "./components/views/ArtistView";
import { DailySongsView } from "./components/views/DailySongsView";
import { DiscoverView } from "./components/views/DiscoverView";
import { PersonalFmView } from "./components/views/PersonalFmView";
import { PlaylistView } from "./components/views/PlaylistView";
import { SearchView } from "./components/views/SearchView";
import { useAudioEngine } from "./hooks/useAudioEngine";
import { useAuthStore } from "./store/useAuthStore";
import { usePlayerStore } from "./store/usePlayerStore";
import { useUiStore } from "./store/useUiStore";

export function App() {
  const route = useUiStore((s) => s.route);
  const loadSettings = useUiStore((s) => s.loadSettings);
  const bootstrapAuth = useAuthStore((s) => s.bootstrap);
  const initPlayer = usePlayerStore((s) => s.initPlayer);

  const { audioRef, handlers } = useAudioEngine();

  useEffect(() => {
    void Promise.all([loadSettings(), bootstrapAuth(), initPlayer()]);
  }, [loadSettings, bootstrapAuth, initPlayer]);

  // Disable browser default context menu on blank UI (keep native menu inside inputs)
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
    };
    window.addEventListener("contextmenu", onContextMenu);
    return () => window.removeEventListener("contextmenu", onContextMenu);
  }, []);

  // Spacebar toggles play/pause when not typing in an input
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "Space") return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        tag === "BUTTON"
      ) {
        return;
      }
      e.preventDefault();
      usePlayerStore.getState().togglePlay();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const titleLabel =
    route.kind === "discover"
      ? "现在就听"
      : route.kind === "daily"
        ? "每日推荐"
        : route.kind === "fm"
          ? "私人 FM"
          : route.kind === "artist"
            ? "艺人"
            : route.kind === "album"
              ? "专辑"
              : route.kind === "search"
                ? `搜索：${route.keyword}`
                : "歌单";

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden">
      {/* Hidden native audio element backed by Rust HTTP Range proxy + LRU cache */}
      <audio ref={audioRef} preload="auto" {...handlers} />

      {/* Main Split Workspace */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        <Sidebar />

        <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
          <TitleBar title={titleLabel} />
          <main className="flex-1 min-h-0 overflow-y-auto am-scroll">
            {route.kind === "discover" && <DiscoverView />}
            {route.kind === "daily" && <DailySongsView />}
            {route.kind === "fm" && <PersonalFmView />}
            {route.kind === "playlist" && (
              <PlaylistView playlistId={route.id} />
            )}
            {route.kind === "artist" && <ArtistView artistId={route.id} />}
            {route.kind === "album" && <AlbumView albumId={route.id} />}
            {route.kind === "search" && <SearchView keyword={route.keyword} />}
          </main>
        </div>
      </div>

      {/* Bottom Apple Music Frosted Player Bar */}
      <PlayerBar />

      {/* Overlays & Native Dialogs */}
      <QueueDrawer />
      <LyricsOverlay />
      <LoginDialog />
      <AddToPlaylistDialog />
      <SettingsDialog />
      <TrackContextMenu />
      <Toast />
    </div>
  );
}
export default App;

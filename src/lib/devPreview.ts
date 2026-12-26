import { parseLyrics } from "./lyrics";
import { useAuthStore } from "../store/useAuthStore";
import { useLocalStore } from "../store/useLocalStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import type { PlaylistSummary, Track } from "../types/music";

function svgCover(c1: string, c2: string, c3: string, label: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400">
    <defs>
      <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${c1}"/>
        <stop offset="52%" stop-color="${c2}"/>
        <stop offset="100%" stop-color="${c3}"/>
      </linearGradient>
      <radialGradient id="r" cx="72%" cy="28%" r="55%">
        <stop offset="0%" stop-color="#ffffff" stop-opacity="0.48"/>
        <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <rect width="400" height="400" fill="url(#g)"/>
    <circle cx="290" cy="110" r="140" fill="url(#r)"/>
    <circle cx="110" cy="295" r="110" fill="${c1}" fill-opacity="0.45"/>
    <text x="32" y="352" fill="#ffffff" fill-opacity="0.92" font-family="system-ui,sans-serif" font-size="36" font-weight="700">${label}</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * Dev-only browser preview fixture (`?preview=1` outside Tauri).
 * Never runs in Tauri or production builds (tree-shaken behind import.meta.env.DEV).
 */
export function hydrateDevPreview(): void {
  const covers = [
    svgCover("#ff375f", "#ff9f0a", "#5e5ce6", "MIDNIGHT"),
    svgCover("#0a84ff", "#30d158", "#00c7be", "AURORA"),
    svgCover("#bf5af2", "#ff2d55", "#ff9f0a", "VELVET"),
    svgCover("#32ade6", "#5856d6", "#ff375f", "HORIZON"),
    svgCover("#ff9f0a", "#ff3b30", "#af52de", "SOLSTICE"),
    svgCover("#30d158", "#00c7be", "#0a84ff", "DRIFT"),
    svgCover("#ff2d55", "#5856d6", "#1c1c1e", "NOCTURNE"),
    svgCover("#ffd60a", "#ff375f", "#bf5af2", "PRISM"),
    svgCover("#64d2ff", "#0a84ff", "#5e5ce6", "OCEAN"),
    svgCover("#ff6961", "#ff9f0a", "#30d158", "BLOOM"),
  ];

  const tracks: Track[] = covers.map((picUrl, idx) => ({
    id: 900001 + idx,
    name: [
      "Midnight City Lights",
      "Aurora Over Pacific",
      "Velvet Echoes",
      "Horizon Line",
      "Summer Solstice",
      "Coastal Drift",
      "Nocturne in Glass",
      "Prism Reflections",
      "Deep Ocean Pulse",
      "Neon Bloom",
    ][idx],
    artists: [{ id: 8001 + idx, name: ["Luna Park", "Koji Sato", "Mira Chen", "Solstice"][idx % 4] }],
    album: { id: 7001 + idx, name: `Liquid Sessions Vol.${idx + 1}`, picUrl },
    durationMs: (195 + idx * 17) * 1000,
    fee: 8,
    reason: idx % 2 === 0 ? "根据你的红心偏好推荐" : undefined,
    origin: { kind: "daily" },
  }));

  const playlists: PlaylistSummary[] = covers.map((coverImgUrl, idx) => ({
    id: 600001 + idx,
    name: [
      "我喜欢的音乐",
      "深夜液态合成器",
      "海风与 City Pop",
      "苹果风极简纯音",
      "无损发烧试音碟",
      "晨间咖啡爵士",
      "午夜霓虹节拍",
      "雨天独立民谣",
      "电影原声精选",
      "空间音频沉浸感",
    ][idx],
    coverImgUrl,
    trackCount: 32 + idx * 14,
    playCount: 185000 + idx * 94000,
    creatorId: 1001,
    creatorName: "Encore",
    subscribed: idx >= 4,
    specialType: idx === 0 ? 5 : 0,
    createTime: 1_760_000_000_000 + idx * 86_400_000,
    updateTime: 1_765_000_000_000 + idx * 86_400_000,
  }));

  useAuthStore.setState({
    initializing: false,
    user: {
      userId: 1001,
      nickname: "Apple Music Preview",
      avatarUrl: covers[0],
      vipType: 11,
      signature: "Liquid Glass Preview",
    },
    playlists,
    dailySongs: tracks,
    recommendPlaylists: playlists.slice(1),
    likedIds: new Set([tracks[0].id, tracks[2].id]),
  });

  const sampleYrc = [
    "[5000,3600](5000,520,0)Mid(5520,640,0)night (6160,540,0)ci(6700,480,0)ty (7180,680,0)lights (7860,740,0)glow",
    "[9000,3400](9000,560,0)Drift(9560,520,0)ing (10080,620,0)through (10700,640,0)the (11340,1060,0)glass",
    "[18400,3800](18400,600,0)Eve(19000,580,0)ry (19580,720,0)note (20300,720,0)re(21020,1180,0)mains",
  ].join("\n");

  const sampleTlyric = [
    "[00:05.00]午夜霓虹在窗外微亮",
    "[00:09.00]穿过液态玻璃悄然流淌",
    "[00:18.40]每一个音符仍在回响",
  ].join("\n");

  usePlayerStore.setState({
    hydrated: true,
    queue: tracks,
    currentIndex: 0,
    isPlaying: true,
    currentTime: 6.4,
    duration: tracks[0].durationMs / 1000,
    lyrics: parseLyrics({ lrc: "", tlyric: sampleTlyric, yrc: sampleYrc }),
    lyricsTrackId: tracks[0].id,
  });

  if (new URLSearchParams(window.location.search).get("preview") === "local") {
    const localTracks: Track[] = tracks.slice(0, 7).map((track, index) => ({
      ...track,
      id: 1_000_000_000_000_100 + index,
      album: { ...track.album, id: 0 },
      source: "local",
      localPath: `E:\\maybe i will use sometime\\Preview\\${String(index + 1).padStart(2, "0")} ${track.name}.m4a`,
      fileFormat: index < 4 ? "ALAC" : index === 4 ? "FLAC" : index === 5 ? "MP3" : "WAV",
      bitDepth: index < 4 ? 24 : 16,
      sampleRate: index % 2 === 0 ? 96_000 : 44_100,
      sizeBytes: 45_000_000 + index * 12_000_000,
      fee: 0,
      reason: undefined,
      origin: { kind: "local" },
    }));

    useLocalStore.setState({
      snapshot: {
        root: "E:\\maybe i will use sometime",
        scannedAt: Math.floor(Date.now() / 1000),
        tracks: localTracks,
        totalBytes: localTracks.reduce(
          (sum, track) => sum + (track.sizeBytes ?? 0),
          0,
        ),
        skippedFiles: 1,
      },
      loading: false,
      scanning: false,
      loaded: true,
      error: "",
    });

    usePlayerStore.setState({
      queue: localTracks,
      currentIndex: 0,
      duration: localTracks[0].durationMs / 1000,
      lyricsTrackId: localTracks[0].id,
    });

    useUiStore.setState({
      route: { kind: "local" },
      history: [{ kind: "discover" }, { kind: "local" }],
      historyIndex: 1,
      pageHeader: null,
    });
  }
}

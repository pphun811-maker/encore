import type { Track } from "../types/music";

export function isLocalTrack(track: Track | null | undefined): boolean {
  return track?.source === "local" || Boolean(track?.localPath);
}

export function localFormatLabel(track: Track | null | undefined): string {
  if (!track) return "本地";
  if (track.fileFormat?.trim()) return track.fileFormat.toUpperCase();
  const extension = track.localPath?.split(".").pop();
  return extension ? extension.toUpperCase() : "本地";
}

export function localFormatDetail(track: Track | null | undefined): string {
  const format = localFormatLabel(track);
  const bits = track?.bitDepth && track.bitDepth > 0 ? `${track.bitDepth}bit` : "";
  const rate = track?.sampleRate && track.sampleRate > 0
    ? `${(track.sampleRate / 1000).toFixed(track.sampleRate % 1000 === 0 ? 0 : 1)}kHz`
    : "";
  const spec = [bits, rate].filter(Boolean).join("/");
  return spec ? `${format} ${spec}` : format;
}

import type { AccentColor } from "../types/music";

interface AccentModePalette {
  accent: string;
  hover: string;
  top: string;
  active: string;
}

export interface AccentColorOption {
  id: AccentColor;
  swatch: string;
  light: AccentModePalette;
  dark: AccentModePalette;
}

export const ACCENT_COLOR_STORAGE_KEY = "encore:accent-color";

export const ACCENT_COLORS: readonly AccentColorOption[] = [
  {
    id: "red",
    swatch: "#fa233b",
    light: {
      accent: "#fa233b",
      hover: "#e31b32",
      top: "#ff475f",
      active: "rgba(250, 35, 59, 0.11)",
    },
    dark: {
      accent: "#fa2d48",
      hover: "#ff4760",
      top: "#ff475f",
      active: "rgba(250, 45, 72, 0.19)",
    },
  },
  {
    id: "orange",
    swatch: "#de5a1c",
    light: {
      accent: "#d95916",
      hover: "#bf470b",
      top: "#ff7b32",
      active: "rgba(217, 89, 22, 0.12)",
    },
    dark: {
      accent: "#ef6a24",
      hover: "#ff8140",
      top: "#ff8749",
      active: "rgba(239, 106, 36, 0.2)",
    },
  },
  {
    id: "green",
    swatch: "#1f9254",
    light: {
      accent: "#1c8b4d",
      hover: "#12763e",
      top: "#2cb66a",
      active: "rgba(28, 139, 77, 0.12)",
    },
    dark: {
      accent: "#2aa868",
      hover: "#3cc17c",
      top: "#49cf8b",
      active: "rgba(42, 168, 104, 0.2)",
    },
  },
  {
    id: "teal",
    swatch: "#0e858f",
    light: {
      accent: "#0e858f",
      hover: "#076c75",
      top: "#21a6b0",
      active: "rgba(14, 133, 143, 0.12)",
    },
    dark: {
      accent: "#1da4ae",
      hover: "#30b9c2",
      top: "#40c8d0",
      active: "rgba(29, 164, 174, 0.2)",
    },
  },
  {
    id: "blue",
    swatch: "#176ecb",
    light: {
      accent: "#176ecb",
      hover: "#0d5ab0",
      top: "#2d8be8",
      active: "rgba(23, 110, 203, 0.12)",
    },
    dark: {
      accent: "#2a86e5",
      hover: "#4699f2",
      top: "#58a8f8",
      active: "rgba(42, 134, 229, 0.2)",
    },
  },
  {
    id: "indigo",
    swatch: "#5557c9",
    light: {
      accent: "#5557c9",
      hover: "#4143b2",
      top: "#7275e3",
      active: "rgba(85, 87, 201, 0.12)",
    },
    dark: {
      accent: "#7173e3",
      hover: "#8b8df5",
      top: "#999cff",
      active: "rgba(113, 115, 227, 0.2)",
    },
  },
  {
    id: "purple",
    swatch: "#873fab",
    light: {
      accent: "#873fab",
      hover: "#6f2e90",
      top: "#a455c8",
      active: "rgba(135, 63, 171, 0.12)",
    },
    dark: {
      accent: "#a45bca",
      hover: "#b875dd",
      top: "#c88be8",
      active: "rgba(164, 91, 202, 0.2)",
    },
  },
  {
    id: "pink",
    swatch: "#c83273",
    light: {
      accent: "#c83273",
      hover: "#af2360",
      top: "#e14c8c",
      active: "rgba(200, 50, 115, 0.12)",
    },
    dark: {
      accent: "#e04a8c",
      hover: "#f168a4",
      top: "#f87eb2",
      active: "rgba(224, 74, 140, 0.2)",
    },
  },
  {
    id: "silver",
    swatch: "#d4d8df",
    light: {
      accent: "#68707e",
      hover: "#565e6c",
      top: "#838b9a",
      active: "rgba(104, 112, 126, 0.14)",
    },
    dark: {
      accent: "#d8dde5",
      hover: "#e8ebf0",
      top: "#f2f4f7",
      active: "rgba(216, 221, 229, 0.18)",
    },
  },
];

export function normalizeAccentColor(value: unknown): AccentColor {
  return ACCENT_COLORS.some((option) => option.id === value)
    ? (value as AccentColor)
    : "red";
}

export function readStoredAccentColor(): AccentColor {
  try {
    return normalizeAccentColor(
      window.localStorage.getItem(ACCENT_COLOR_STORAGE_KEY),
    );
  } catch {
    return "red";
  }
}

export function storeAccentColor(accent: AccentColor): void {
  try {
    window.localStorage.setItem(ACCENT_COLOR_STORAGE_KEY, accent);
  } catch {
    // Ignore storage failures
  }
}

export function applyAccentToDocument(rawAccent: AccentColor): void {
  const accent = normalizeAccentColor(rawAccent);
  const option =
    ACCENT_COLORS.find((candidate) => candidate.id === accent) ??
    ACCENT_COLORS[0];
  const root = document.documentElement;
  root.setAttribute("data-accent-color", accent);
  root.style.setProperty("--accent-light", option.light.accent);
  root.style.setProperty("--accent-hover-light", option.light.hover);
  root.style.setProperty("--accent-top-light", option.light.top);
  root.style.setProperty("--bg-active-light", option.light.active);
  root.style.setProperty("--accent-dark", option.dark.accent);
  root.style.setProperty("--accent-hover-dark", option.dark.hover);
  root.style.setProperty("--accent-top-dark", option.dark.top);
  root.style.setProperty("--bg-active-dark", option.dark.active);
  // Silver-white is bright in dark mode so filled controls use dark ink;
  // in light mode brushed-steel silver pairs cleanly with white ink (5.0:1).
  root.style.setProperty("--accent-ink-light", "#ffffff");
  root.style.setProperty(
    "--accent-ink-dark",
    accent === "silver" ? "#17191e" : "#ffffff",
  );
}

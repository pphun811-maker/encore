/* Material for solid-fill capsule buttons on the main page layer only (playlist hero
 * shuffle / subscribe / more, local music shuffle / folder / rescan). Keeps the solid
 * `--bg-card` fill and borrows the play button's actual gloss recipe: the same 1px inner
 * top highlight (`inset 0 1px 0 rgba(255,255,255,0.26)`) plus only a faint top-down
 * brightness fade, without the play button's colored gradient / accent glow. Never use on
 * overlays/dialogs/floating layers; those buttons use the flat `var(--bg-input)` fill. */
export const SOLID_CAPSULE_GLOSS = {
  backgroundColor: "var(--bg-card)",
  backgroundImage:
    "linear-gradient(180deg, light-dark(rgba(255,255,255,0.45), rgba(255,255,255,0.06)) 0%, rgba(255,255,255,0) 40%)",
  boxShadow:
    "inset 0 1px 0 rgba(255,255,255,0.26), 0 0 0 var(--am-hairline) light-dark(rgba(0,0,0,0.08), transparent)",
} as const;

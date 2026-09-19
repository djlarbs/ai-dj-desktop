// DJ-standard 12-step Camelot key colour wheel.
// Each number gets its own hue (evenly spaced, deliberately avoiding the
// red band ~340deg-20deg, since red is reserved for active/now-playing UI).
// The A (minor) and B (major) of the same number share a hue - they're
// relative keys and should visually cluster, differing only in
// saturation/lightness. Energy (star Rating, 0-5) further nudges
// saturation/lightness rather than introducing a second colour scale.

const HUE_START = 15;
const HUE_STEP = 28; // 12 steps of 28deg = 336deg, leaving a ~24deg gap at 0deg/red

const BASE = {
  A: { sat: 45, light: 40 }, // minor: slightly darker/muted
  B: { sat: 65, light: 55 }, // major: clearer/brighter
};

export function parseCamelot(key) {
  if (!key) return null;
  const m = /^\s*(\d{1,2})\s*([ABab])\s*$/.exec(String(key));
  if (!m) return null;
  const num = parseInt(m[1], 10);
  if (num < 1 || num > 12) return null;
  return { num, letter: m[2].toUpperCase() };
}

export function camelotHue(num) {
  return (HUE_START + (num - 1) * HUE_STEP) % 360;
}

// rating: 0-5 star rating used as an energy proxy, or null/undefined when unknown.
export function camelotColor(key, rating) {
  const parsed = parseCamelot(key);
  if (!parsed) {
    return { css: 'hsl(0, 0%, 35%)', hue: 0, sat: 0, light: 35 }; // neutral grey fallback
  }
  const { num, letter } = parsed;
  const hue = camelotHue(num);
  const base = BASE[letter];
  let { sat, light } = base;

  if (rating) {
    const centered = rating - 2.5; // -2.5..2.5
    sat = clamp(sat + centered * 3, 25, 85);
    light = clamp(light + centered * 4, 25, 70);
  }

  return { css: `hsl(${hue}, ${sat}%, ${light}%)`, hue, sat, light };
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

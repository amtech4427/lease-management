import { readFileSync } from 'node:fs';
import path from 'node:path';

const THEME_CSS = 'sap/ui/core/themes/lease_theme/library.css';
const BRAND = '#333a42';

function toHsl(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  if (!d) return { h: 0, s: 0, l };
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h, s: d / (1 - Math.abs(2 * l - 1)), l };
}

function toHex({ h, s, l }) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const [r, g, b] = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][Math.floor(h) % 6];
  const m = l - c / 2;
  return `#${[r, g, b].map((v) => Math.round((v + m) * 255).toString(16).padStart(2, '0')).join('')}`;
}

export function contrastWithWhite(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
}

/**
 * Brand shades used by the theme, and how each follows another brand color.
 * Dark shades step down from the brand color; tints have a fixed lightness.
 * The amber accent also becomes the client's color, so two brands never mix.
 */
const SHADES = {
  '#333a42': (c) => c,
  '#b87514': (c) => c,
  '#282d34': (c) => ({ ...c, l: Math.max(0, c.l - 0.05) }),
  '#1d2125': (c) => ({ ...c, l: Math.max(0, c.l - 0.1) }),
  '#e9ebee': (c) => ({ ...c, s: Math.min(c.s, 0.35), l: 0.93 }),
  '#f1f2f4': (c) => ({ ...c, s: Math.min(c.s, 0.36), l: 0.95 }),
  '#e2e5e9': (c) => ({ ...c, s: Math.min(c.s, 0.37), l: 0.9 }),
};

/** Style sheet that recolors the theme with the client's brand color. Empty when none is set. */
export function brandingCss(color, frameworkDir) {
  if (!color) return '';
  const brand = color.toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(brand)) throw new Error('BRAND_COLOR must look like #333a42');
  if (contrastWithWhite(brand) < 4.5)
    throw new Error(`BRAND_COLOR ${color} is too light: white button text would be hard to read. Choose a darker color.`);
  if (brand === BRAND) return '';

  const base = toHsl(brand);
  const replace = Object.fromEntries(Object.entries(SHADES).map(([from, shade]) => [from, toHex(shade(base))]));
  const css = readFileSync(path.join(frameworkDir, THEME_CSS), 'utf8');
  const pattern = new RegExp(Object.keys(SHADES).join('|'), 'gi');
  const rules = new Map();
  for (const [, name, value] of css.matchAll(/(--sap[A-Za-z0-9_]+):([^;}]+)/g)) {
    const next = value.replace(pattern, (hex) => replace[hex.toLowerCase()]);
    if (next !== value) rules.set(name, next);
  }
  // "html:root" outranks the ":root" used by the theme, whichever loads first.
  return `html:root{${[...rules].map(([name, value]) => `${name}:${value}`).join(';')}}`;
}

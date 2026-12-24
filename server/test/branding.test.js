import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { brandingCss } from '../src/branding.js';

const dir = mkdtempSync(path.join(os.tmpdir(), 'theme-'));
mkdirSync(path.join(dir, 'sap/ui/core/themes/lease_theme'), { recursive: true });
writeFileSync(
  path.join(dir, 'sap/ui/core/themes/lease_theme/library.css'),
  ':root{--sapBrandColor:#333a42;--sapHighlightColor:#282d34;--sapPositiveColor:#3f7d20}',
);

it('recolors brand shades and leaves status colors alone', () => {
  const css = brandingCss('#7A1F3D', dir);
  expect(css).toContain('--sapBrandColor:#7a1f3d');
  expect(css).toMatch(/--sapHighlightColor:#[0-9a-f]{6}/);
  expect(css).not.toContain('Positive');
});

it('refuses colors that would make buttons unreadable', () => {
  expect(() => brandingCss('#ffcc00', dir)).toThrow(/too light/);
  expect(() => brandingCss('green', dir)).toThrow(/look like/);
});

it('does nothing without a brand color', () => expect(brandingCss('', dir)).toBe(''));

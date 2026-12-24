import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Uploaded files in one flat folder, named by a random key. Names given by people never become paths. */
export function fileStore(folder) {
  const at = (key) => {
    if (!/^[0-9a-f-]{36}$/.test(key)) throw new Error('Bad storage key');
    return path.join(folder, key);
  };
  return {
    async save(content) {
      const key = randomUUID();
      await mkdir(folder, { recursive: true });
      // A half-written file never carries the final name.
      await writeFile(`${at(key)}.part`, content);
      await rename(`${at(key)}.part`, at(key));
      return key;
    },
    read: (key) => readFile(at(key)),
    remove: (key) => rm(at(key), { force: true }),
  };
}

const KINDS = [
  { mediaType: 'application/pdf', extension: '.pdf', starts: [0x25, 0x50, 0x44, 0x46, 0x2d] },
  { mediaType: 'image/jpeg', extension: '.jpg', starts: [0xff, 0xd8, 0xff] },
  { mediaType: 'image/png', extension: '.png', starts: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
];

/** What a file really is, from its first bytes. Undefined for anything but PDF, JPG and PNG. */
export const fileKind = (content) => KINDS.find(({ starts }) => content.length > starts.length && starts.every((byte, i) => content[i] === byte));

/** A name that is safe to show and to download, ending in what the file really is. */
export function cleanFileName(name, extension) {
  const base = name.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f"<>|:*?\u202a-\u202e\u2066-\u2069]/g, '').replace(/\.(pdf|jpe?g|png)$/i, '').trim().slice(0, 140);
  return `${base || 'document'}${extension}`;
}

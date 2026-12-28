/**
 * 6.2 LUT library: the managed folder behind the LUT browser.
 *
 * Security contract (renderer is untrusted):
 * - The renderer never sends or receives a filesystem path. It sees
 *   opaque ids (truncated SHA-256 of the file name) plus display names,
 *   and loads by id only.
 * - Main rescans the managed folder on every list/load, so a stale or
 *   fabricated id simply does not resolve.
 * - Only regular `.cube` files directly inside the folder are listed;
 *   symlinks are skipped, and load re-checks the real path stays inside
 *   the folder (defends against a swapped-in link between scan & read).
 * - Size is capped (32MB) and content must pass the strict parseCube
 *   validator before anything reaches the renderer.
 * - Applying a library LUT embeds the parsed LutData in the project
 *   (existing behaviour), so moving/deleting the library file later
 *   cannot break a saved project — the browser just stops listing it.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { parseCube, type LutData } from '../core/color.js';

export const LUT_LIBRARY_MAX_BYTES62 = 32 * 1024 * 1024;
export const LUT_ID_RE62 = /^[a-f0-9]{24}$/;

export interface LutLibraryEntry62 {
  id: string;
  /** Display name (file base name without extension). Never a path. */
  name: string;
  sizeBytes: number;
}

export function lutLibraryId62(fileName: string): string {
  return createHash('sha256').update(fileName, 'utf8').digest('hex').slice(0, 24);
}

export function assertLutId62(id: unknown): string {
  if (typeof id !== 'string' || !LUT_ID_RE62.test(id)) {
    throw new Error('معرّف LUT غير صالح (invalid LUT id)');
  }
  return id;
}

interface ScannedEntry extends LutLibraryEntry62 { fileName: string; }

async function scan(dir: string): Promise<ScannedEntry[]> {
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    return []; // folder not created yet = empty library, not an error
  }
  const out: ScannedEntry[] = [];
  for (const fileName of names.sort((a, b) => a.localeCompare(b))) {
    if (!/\.cube$/i.test(fileName)) continue;
    const full = path.join(dir, fileName);
    try {
      const lst = await fs.lstat(full);
      if (!lst.isFile() || lst.isSymbolicLink()) continue;
      if (lst.size === 0 || lst.size > LUT_LIBRARY_MAX_BYTES62) continue;
      out.push({
        id: lutLibraryId62(fileName),
        name: fileName.replace(/\.cube$/i, ''),
        sizeBytes: lst.size,
        fileName,
      });
    } catch { /* vanished between readdir and lstat: skip */ }
  }
  return out;
}

export async function listLutLibrary62(dir: string): Promise<LutLibraryEntry62[]> {
  const entries = await scan(dir);
  return entries.map(({ id, name, sizeBytes }) => ({ id, name, sizeBytes }));
}

export async function loadLutFromLibrary62(
  dir: string, id: unknown,
): Promise<{ lut: LutData; fileName: string; id: string }> {
  const wanted = assertLutId62(id);
  const entry = (await scan(dir)).find((e) => e.id === wanted);
  if (!entry) {
    throw new Error('ملف LUT غير موجود في المكتبة (ربما نُقل أو حُذف)');
  }
  const full = path.join(dir, entry.fileName);
  // Real-path containment: the resolved file must stay inside the
  // resolved library folder even if a link was swapped in after scan.
  const [realDir, realFile] = await Promise.all([fs.realpath(dir), fs.realpath(full)]);
  if (realFile !== realDir && !realFile.startsWith(realDir + path.sep)) {
    throw new Error('ملف LUT خارج مجلد المكتبة — رُفض');
  }
  const stat = await fs.stat(realFile);
  if (!stat.isFile() || stat.size === 0 || stat.size > LUT_LIBRARY_MAX_BYTES62) {
    throw new Error('ملف LUT أكبر من حد 32MB أو غير صالح');
  }
  const text = await fs.readFile(realFile, 'utf8');
  const lut = parseCube(text, entry.name); // strict content validation
  return { lut, fileName: entry.fileName, id: entry.id };
}

/**
 * Copy a validated .cube (from the native import dialog) into the
 * library so the browser can list it later. Content is parsed first;
 * a hostile or malformed file is never written. Name collisions with
 * different content get a numeric suffix; identical content dedupes.
 */
export async function addLutToLibrary62(
  dir: string, fileName: string, text: string,
): Promise<LutLibraryEntry62> {
  const base = path.basename(fileName).replace(/[^\p{L}\p{N} _.-]+/gu, '_');
  if (!/\.cube$/i.test(base) || base.replace(/\.cube$/i, '').trim() === '') {
    throw new Error('اسم ملف LUT يجب أن ينتهي بـ .cube');
  }
  if (Buffer.byteLength(text, 'utf8') > LUT_LIBRARY_MAX_BYTES62) {
    throw new Error('ملف LUT أكبر من حد 32MB');
  }
  parseCube(text, base.replace(/\.cube$/i, '')); // validate before writing
  await fs.mkdir(dir, { recursive: true });
  const stem = base.replace(/\.cube$/i, '');
  for (let attempt = 0; attempt < 100; attempt++) {
    const candidate = attempt === 0 ? `${stem}.cube` : `${stem}-${attempt + 1}.cube`;
    const full = path.join(dir, candidate);
    try {
      const existing = await fs.readFile(full, 'utf8');
      if (existing === text) {
        return {
          id: lutLibraryId62(candidate), name: stem,
          sizeBytes: Buffer.byteLength(text, 'utf8'),
        };
      }
      continue; // different content under this name: try next suffix
    } catch { /* does not exist yet: write below */ }
    const tmp = `${full}.tmp-${process.pid}`;
    await fs.writeFile(tmp, text, 'utf8');
    await fs.rename(tmp, full);
    return {
      id: lutLibraryId62(candidate),
      name: candidate.replace(/\.cube$/i, ''),
      sizeBytes: Buffer.byteLength(text, 'utf8'),
    };
  }
  throw new Error('تعذّر حفظ LUT في المكتبة (ازدحام أسماء)');
}

// Item photo storage on disk. Photos are checked by their file signature, not their name.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ValidationError } from './errors.js';

export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const NAME_RE = /^[a-f0-9]{32}\.(jpg|png|gif|webp)$/;

export const CONTENT_TYPES = { jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' };

export function detectImageType(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.subarray(0, 6).toString('latin1') === 'GIF87a' || buf.subarray(0, 6).toString('latin1') === 'GIF89a') return 'gif';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

/** Throws a ValidationError (field "photo") when the upload is not an acceptable image. */
export function checkPhoto(file) {
  if (!file || !file.data || file.data.length === 0) return null;
  if (file.data.length > MAX_PHOTO_BYTES) {
    throw new ValidationError({ photo: 'Photo must be 5 MB or smaller.' });
  }
  const ext = detectImageType(file.data);
  if (!ext) throw new ValidationError({ photo: 'Photo must be a JPEG, PNG, GIF or WebP image.' });
  return { data: file.data, ext };
}

export function createPhotoStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return {
    dir,
    save({ data, ext }) {
      const name = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
      fs.writeFileSync(path.join(dir, name), data);
      return name;
    },
    remove(name) {
      if (!NAME_RE.test(name)) return;
      try { fs.unlinkSync(path.join(dir, name)); } catch { /* already gone */ }
    },
    /** Returns { path, type } for a valid stored photo name, or null. */
    resolve(name) {
      if (!NAME_RE.test(name)) return null;
      const p = path.join(dir, name);
      if (!fs.existsSync(p)) return null;
      return { path: p, type: CONTENT_TYPES[name.split('.').pop()] };
    },
    clear() {
      for (const f of fs.readdirSync(dir)) if (NAME_RE.test(f)) fs.unlinkSync(path.join(dir, f));
    },
  };
}

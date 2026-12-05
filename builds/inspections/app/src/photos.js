'use strict';
// Private photo storage: files live under PHOTO_DIR/<inspection id>/<photo id>,
// outside any public folder, and are only served by the authorised
// /photos/:inspection/:photo route.
const fs = require('node:fs');
const path = require('node:path');
const { newId } = require('./util');

const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

function sniffImageType(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x89 && buf.subarray(1, 4).toString('ascii') === 'PNG') return 'image/png';
  if (buf.subarray(0, 4).toString('ascii') === 'GIF8') return 'image/gif';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii');
    if (/^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(brand)) return 'image/heic';
    if (/^avi[fs]$/.test(brand)) return 'image/avif';
  }
  return null;
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;

function photoFile(photoDir, inspectionId, photoId) {
  if (!SAFE_ID.test(inspectionId) || !SAFE_ID.test(photoId)) return null;
  return path.join(photoDir, inspectionId, photoId);
}

// Returns { ok, meta } or { ok:false, error }.
function savePhoto(photoDir, inspectionId, file, { by, at }) {
  if (!file || !file.data || !file.data.length) return { ok: false, error: 'Choose a photo to upload.' };
  if (file.data.length > MAX_PHOTO_BYTES) return { ok: false, error: 'Photos can be up to 10 MB.' };
  const type = sniffImageType(file.data);
  if (!type) return { ok: false, error: 'That file is not a photo (JPEG, PNG, GIF, WebP or HEIC).' };
  const id = newId('ph');
  const p = photoFile(photoDir, inspectionId, id);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, file.data, { mode: 0o600 });
  const name = String(file.filename || 'photo').replace(/[^\w.\- ]+/g, '_').slice(0, 100);
  return { ok: true, meta: { id, name, type, size: file.data.length, at, by } };
}

function deletePhotoFile(photoDir, inspectionId, photoId) {
  const p = photoFile(photoDir, inspectionId, photoId);
  if (p) { try { fs.unlinkSync(p); } catch { /* already gone */ } }
}

function wipePhotos(photoDir) {
  fs.rmSync(photoDir, { recursive: true, force: true });
  fs.mkdirSync(photoDir, { recursive: true });
}

module.exports = { MAX_PHOTO_BYTES, sniffImageType, photoFile, savePhoto, deletePhotoFile, wipePhotos };

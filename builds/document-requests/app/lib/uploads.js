'use strict';
// Section 3 limits: up to 25 MB each; PDF, JPG, PNG, HEIC, CSV, XLSX and DOCX only.
const MAX_BYTES = 25 * 1024 * 1024;
const TYPES = ['pdf', 'jpg', 'jpeg', 'png', 'heic', 'csv', 'xlsx', 'docx'];
const UPLOAD_MESSAGE = 'Files can be up to 25 MB, and PDF, JPG, PNG, HEIC, CSV, XLSX or DOCX.';
function checkUpload(name, size) {
  const ext = String(name || '').toLowerCase().split('.').pop();
  if (!name || !String(name).includes('.') || !TYPES.includes(ext)) return UPLOAD_MESSAGE;
  if (size > MAX_BYTES) return UPLOAD_MESSAGE;
  if (size === 0) return 'That file is empty. Upload failed, please try again';
  return null;
}
module.exports = { MAX_BYTES, TYPES, UPLOAD_MESSAGE, checkUpload };

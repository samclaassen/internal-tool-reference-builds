'use strict';
// R1: tags are tag_prefix + the number zero-padded to 4 digits; never reused or changed.

function formatTag(prefix, n) {
  if (!Number.isInteger(n) || n < 1) throw new Error('Tag number must be a positive integer');
  return prefix + String(n).padStart(4, '0');
}

// Prefixes are kept URL-safe so a tag can appear in an item's URL (and QR code) as-is.
function isValidTagPrefix(prefix) {
  return typeof prefix === 'string' && /^[A-Za-z0-9._-]{1,10}$/.test(prefix);
}

module.exports = { formatTag, isValidTagPrefix };

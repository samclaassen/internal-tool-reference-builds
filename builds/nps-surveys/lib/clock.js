'use strict';
// Section 11: every "now" read goes through here and adds the development clock offset.
let getOffset = () => 0;
function init(db) {
  getOffset = () => {
    const row = db.prepare("SELECT value FROM dev_state WHERE key='clock_offset_ms'").get();
    return row ? Number(row.value) : 0;
  };
}
function now() { return new Date(Date.now() + getOffset()); }
module.exports = { init, now };

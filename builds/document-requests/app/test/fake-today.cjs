// Preloaded with `node -r` for the acceptance runs only: shifts the process clock so that
// "today" is the date the spec's worked examples assume (FAKE_NOW, default Thu 2026-10-15 15:00 UTC).
const target = Date.parse(process.env.FAKE_NOW || '2026-10-15T15:00:00Z');
const shift = target - Date.now();
const RealDate = Date;
class ShiftedDate extends RealDate {
  constructor(...a) { if (a.length === 0) super(RealDate.now() + shift); else super(...a); }
  static now() { return RealDate.now() + shift; }
}
globalThis.Date = ShiftedDate;

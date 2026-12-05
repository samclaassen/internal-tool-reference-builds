// Test harness only (not part of the build): start the process on Thursday, Oct 15, 2026, 09:00 in Chicago,
// so the spec's fixed-date checks hold for a seed whose dates are relative to today.
const RealDate = Date;
const target = RealDate.parse(process.env.FAKE_START || '2026-10-15T14:00:00Z');
const delta = target - RealDate.now();
class ShiftedDate extends RealDate {
  constructor(...a) { if (a.length === 0) super(RealDate.now() + delta); else super(...a); }
  static now() { return RealDate.now() + delta; }
}
globalThis.Date = ShiftedDate;

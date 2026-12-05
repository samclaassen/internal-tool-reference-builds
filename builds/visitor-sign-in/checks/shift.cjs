// Test harness only: makes "today" Thursday, October 15, 2026 12:00 in America/Chicago (17:00 UTC).
const RealDate = Date;
const delta = RealDate.UTC(2026, 9, 15, 17, 0, 0) - RealDate.now();
class ShiftedDate extends RealDate {
  constructor(...a) { if (a.length === 0) super(RealDate.now() + delta); else super(...a); }
  static now() { return RealDate.now() + delta; }
}
globalThis.Date = ShiftedDate;

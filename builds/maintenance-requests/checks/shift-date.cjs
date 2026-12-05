// Test harness only: makes "today" Thursday Oct 15, 2026 (09:00 America/Chicago) at server start; time keeps running.
const RealDate = Date;
const TARGET = RealDate.parse(process.env.FAKE_NOW || '2026-10-15T14:00:00Z');
const delta = TARGET - RealDate.now();
class FakeDate extends RealDate {
  constructor(...a) { if (a.length === 0) super(RealDate.now() + delta); else super(...a); }
  static now() { return RealDate.now() + delta; }
}
globalThis.Date = FakeDate;

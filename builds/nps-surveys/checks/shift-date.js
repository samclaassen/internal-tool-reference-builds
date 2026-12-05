// Preloaded with node -r for the acceptance checks only: the spec's examples assume
// today is Thursday, October 15, 2026. Shifts the process clock so that the server
// starts at FAKE_START (default 2026-10-15 10:00 America/New_York) and then runs normally.
const RealDate = Date;
const start = RealDate.parse(process.env.FAKE_START || '2026-10-15T14:00:00Z');
const delta = start - RealDate.now();
class FakeDate extends RealDate {
  constructor(...a) { if (a.length === 0) super(RealDate.now() + delta); else super(...a); }
  static now() { return RealDate.now() + delta; }
}
globalThis.Date = FakeDate;

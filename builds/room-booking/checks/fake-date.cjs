// Preloaded with node -r: shifts the process clock so that "now" starts at FAKE_START (an ISO instant).
// Used only by the test harness so fixed-date checks run on a seed that is relative to today.
const start = process.env.FAKE_START;
if (start) {
  const RealDate = Date;
  const delta = RealDate.parse(start) - RealDate.now();
  class FakeDate extends RealDate {
    constructor(...a) { if (a.length === 0) super(RealDate.now() + delta); else super(...a); }
    static now() { return RealDate.now() + delta; }
  }
  globalThis.Date = FakeDate;
}

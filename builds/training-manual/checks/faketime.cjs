// Test harness only: the server's clock starts at Thursday, Oct 15, 2026, 10:00 New York time
// (the day the spec's checks assume) and runs forward in real time.
const RealDate = Date;
const base = RealDate.parse(process.env.FAKE_NOW || '2026-10-15T14:00:00Z');
const start = RealDate.now();
class FakeDate extends RealDate {
  constructor(...a) { if (a.length === 0) super(base + (RealDate.now() - start)); else super(...a); }
  static now() { return base + (RealDate.now() - start); }
}
globalThis.Date = FakeDate;

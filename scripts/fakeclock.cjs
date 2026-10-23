/**
 * Test helper: make `Date` read a chosen UTC time of day (and optionally a number of days ahead), then keep ticking.
 *
 *   FAKE_UTC_HOUR=3.5 FAKE_DAYS=1 NODE_OPTIONS="--require ./scripts/fakeclock.cjs" npx vitest run
 *
 * The world runs on the REAL UTC clock now, so a fixture world starts at "now" and what residents are doing (asleep, at work, free)
 * depends on the hour the tests run at. CI runs the suite at night and by day (see .github/workflows/ci.yml) so a test that only
 * passes at certain hours fails there instead of intermittently.
 */
const hour = Number(process.env.FAKE_UTC_HOUR);
if (Number.isFinite(hour)) {
  const RealDate = Date;
  const real = RealDate.now();
  const midnight = new RealDate(real);
  midnight.setUTCHours(0, 0, 0, 0);
  const offset = midnight.getTime() + Number(process.env.FAKE_DAYS || 0) * 86_400_000 + hour * 3_600_000 - real;
  class FakeDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...args);
    }
    static now() {
      return RealDate.now() + offset;
    }
  }
  global.Date = FakeDate;
}

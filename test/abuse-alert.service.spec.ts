import { Test } from '@nestjs/testing';
import { AbuseAlertService } from '../src/modules/system-settings/abuse-alert.service';

describe('AbuseAlertService', () => {
  it('resolves through Nest DI without constructor dependencies', async () => {
    // Regression: a constructor parameter (previously `maxEntries = 50`)
    // makes Nest try to inject a `Number` token and aborts app bootstrap,
    // which surfaces as 500 on every route including /api/auth/sign-in.
    const moduleRef = await Test.createTestingModule({
      providers: [AbuseAlertService],
    }).compile();

    const alerts = moduleRef.get(AbuseAlertService);
    expect(alerts).toBeInstanceOf(AbuseAlertService);
    expect(alerts.countSinceBoot).toBe(0);
    await moduleRef.close();
  });

  it('records newest-first and caps the ring buffer', () => {
    const alerts = new AbuseAlertService();
    const entry = (limit: number) => ({
      at: new Date().toISOString(),
      ip: null,
      method: 'GET',
      path: '/test',
      userId: null,
      email: null,
      limit,
      ttlMs: 60000,
    });

    alerts.record(entry(1));
    alerts.record(entry(2));
    expect(alerts.countSinceBoot).toBe(2);
    expect(alerts.recent().map((e) => e.limit)).toEqual([2, 1]);
    expect(alerts.recent(1).map((e) => e.limit)).toEqual([2]);

    alerts.reset();
    expect(alerts.countSinceBoot).toBe(0);
    expect(alerts.recent()).toEqual([]);
  });
});

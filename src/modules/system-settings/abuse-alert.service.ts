import { Injectable } from '@nestjs/common';

/** One throttled request (429) recorded for the abuse alerts panel. */
export interface AbuseAlertEntry {
  at: string;
  ip: string | null;
  method: string | null;
  path: string | null;
  userId: string | null;
  email: string | null;
  limit: number;
  ttlMs: number;
}

/**
 * In-memory ring buffer of recent throttled requests + a monotonic counter
 * since process start. Kept tiny on purpose: the durable signal for admin
 * access denials lives in `audit_log` (ACCESS_DENIED); this captures Nest
 * throttler hits which are not written to the DB per request.
 */
@Injectable()
export class AbuseAlertService {
  private readonly maxEntries: number;
  private readonly entries: AbuseAlertEntry[] = [];
  private total = 0;

  constructor(maxEntries = 50) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  record(entry: AbuseAlertEntry): void {
    this.total += 1;
    this.entries.unshift(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.length = this.maxEntries;
    }
  }

  get countSinceBoot(): number {
    return this.total;
  }

  /** Newest first. */
  recent(limit = this.maxEntries): AbuseAlertEntry[] {
    return this.entries.slice(0, Math.max(1, limit));
  }

  reset(): void {
    this.entries.length = 0;
    this.total = 0;
  }
}

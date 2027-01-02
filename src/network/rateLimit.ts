/**
 * Rate limits (custom set uploads and submissions) and whose requests they count.
 */

/**
 * At most `limit` events per key in the last `windowMs`. Only the events let through are kept, and a key is forgotten
 * once its last event is out of the window (checked as the key is used, and for every key once per window): keys that
 * come and go (an address, a connection that closed) don't pile up. What is kept is bounded by the events let through
 * in two windows.
 */
export class SlidingWindowLimiter {
  private readonly times = new Map<string, number[]>();
  private lastSweep = -Infinity;

  constructor(
    readonly limit: number,
    readonly windowMs: number,
  ) {}

  /** Whether one more event for the key would be let through now. Nothing is recorded, and no key added. */
  allows(key: string, now = Date.now()): boolean {
    return this.recent(key, now).length < this.limit;
  }

  /** Records an event for the key (let through: see `allows`). */
  record(key: string, now = Date.now()): void {
    this.sweep(now);
    this.times.set(key, [...this.recent(key, now), now]);
  }

  /** Records an event for the key if it is let through; false, with nothing recorded, when it isn't. */
  take(key: string, now = Date.now()): boolean {
    if (!this.allows(key, now)) return false;
    this.record(key, now);
    return true;
  }

  /**
   * Gives back an event recorded at that time (a submission counted as it began, that didn't go through): what is
   * still in progress counts, so that several sent at once can't all pass before the first is recorded.
   */
  release(key: string, at: number): void {
    const times = this.times.get(key);
    const idx = times?.lastIndexOf(at) ?? -1;
    if (times === undefined || idx < 0) return;
    times.splice(idx, 1);
    if (times.length === 0) this.times.delete(key);
  }

  /** The keys kept. */
  get size(): number {
    return this.times.size;
  }

  clear(): void {
    this.times.clear();
  }

  /** The key's events still in the window; a key with none left is forgotten. */
  private recent(key: string, now: number): number[] {
    const times = this.times.get(key);
    if (times === undefined) return [];
    const kept = times.filter((t) => now - t < this.windowMs);
    if (kept.length === 0) this.times.delete(key);
    else if (kept.length < times.length) this.times.set(key, kept);
    return kept;
  }

  /** Forgets every key whose events are all out of the window, once per window. */
  private sweep(now: number): void {
    if (now - this.lastSweep < this.windowMs) return;
    this.lastSweep = now;
    for (const key of [...this.times.keys()]) this.recent(key, now);
  }
}

/**
 * Whose request it is, for a rate limit. Passed on by a proxy in front of the server (the connection comes from this
 * machine or a private network), the proxy's header says: X-Real-IP, which it sets, or the last address of
 * X-Forwarded-For, the one it added (those before it are the sender's own words). From anywhere else, those headers
 * are the sender's own words, which would make it anyone at each request: the connection's address is taken.
 * @param trusted whether a connection from that address is a proxy's: a private address by default. A proxy with a
 * public address (a CDN) is trusted with the server's TRUST_PROXY_HEADERS=true.
 */
export function senderAddress(headers: Headers, peer: string | undefined, trusted: (peer: string) => boolean = isPrivateAddress): string {
  if (peer !== undefined && !trusted(peer)) return peer;
  const forwarded = headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  return headers.get("x-real-ip")?.trim() || forwarded || peer || "unknown";
}

/** A loopback, private (RFC 1918, IPv6 unique local) or link-local address: a proxy in front of the server has one. */
export function isPrivateAddress(address: string): boolean {
  const lower = address.toLowerCase();
  const v4 = lower.startsWith("::ffff:") ? lower.slice("::ffff:".length) : lower;
  const octets = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(v4);
  if (octets) {
    const [a, b] = [Number(octets[1]), Number(octets[2])];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  return lower === "::1" || /^f[cd][0-9a-f]{0,2}:/.test(lower) || /^fe[89ab][0-9a-f]?:/.test(lower);
}

import { describe, expect, it } from "bun:test";
import { isPrivateAddress, senderAddress, SlidingWindowLimiter } from "@/network/rateLimit";

describe("SlidingWindowLimiter", () => {
  it("lets `limit` events a key through in the window, and more as the oldest leave it", () => {
    const limiter = new SlidingWindowLimiter(2, 1000);
    expect(limiter.take("a", 0)).toBe(true);
    expect(limiter.take("a", 100)).toBe(true);
    expect(limiter.take("a", 200)).toBe(false);
    expect(limiter.take("b", 200)).toBe(true); // each key has its own
    expect(limiter.take("a", 999)).toBe(false);
    expect(limiter.take("a", 1000)).toBe(true); // the one at 0 left the window
    expect(limiter.take("a", 1050)).toBe(false);
  });

  it("doesn't count what it refused", () => {
    const limiter = new SlidingWindowLimiter(1, 1000);
    expect(limiter.take("a", 0)).toBe(true);
    for (let t = 100; t < 1000; t += 100) expect(limiter.take("a", t)).toBe(false);
    expect(limiter.take("a", 1000)).toBe(true);
  });

  it("asked whether it allows one more, records nothing", () => {
    const limiter = new SlidingWindowLimiter(1, 1000);
    expect(limiter.allows("a", 0)).toBe(true);
    expect(limiter.allows("a", 0)).toBe(true);
    expect(limiter.size).toBe(0);
    limiter.record("a", 0);
    expect(limiter.allows("a", 10)).toBe(false);
  });

  it("gives back an event released", () => {
    const limiter = new SlidingWindowLimiter(2, 1000);
    limiter.record("a", 0);
    limiter.record("a", 5);
    expect(limiter.allows("a", 10)).toBe(false);
    limiter.release("a", 5);
    expect(limiter.allows("a", 10)).toBe(true);
    limiter.release("a", 0);
    expect(limiter.size).toBe(0);
    limiter.release("a", 0); // nothing left: nothing happens
    limiter.release("b", 0);
    expect(limiter.size).toBe(0);
  });

  it("forgets the keys whose events all left the window (connections and addresses come and go)", () => {
    const limiter = new SlidingWindowLimiter(3, 1000);
    for (let i = 0; i < 100; i++) expect(limiter.take(`k${i}`, i)).toBe(true);
    expect(limiter.size).toBe(100);
    limiter.take("late", 5000);
    expect(limiter.size).toBe(1);
    // A key refused, or only asked about, isn't kept either.
    const refusing = new SlidingWindowLimiter(0, 1000);
    expect(refusing.take("x", 0)).toBe(false);
    expect(refusing.size).toBe(0);
  });
});

describe("senderAddress", () => {
  const headers = (h: Record<string, string>) => new Headers(h);

  it("is the connection's address when it comes from a public one, whatever its headers say", () => {
    expect(senderAddress(headers({ "x-real-ip": "1.2.3.4", "x-forwarded-for": "5.6.7.8" }), "203.0.113.9")).toBe("203.0.113.9");
    expect(senderAddress(headers({ "x-forwarded-for": "5.6.7.8" }), "2001:db8::1")).toBe("2001:db8::1");
  });

  it("through a proxy on this machine or a private network: its X-Real-IP, or the address it added to X-Forwarded-For", () => {
    expect(senderAddress(headers({ "x-real-ip": "198.51.100.7", "x-forwarded-for": "6.6.6.6" }), "127.0.0.1")).toBe("198.51.100.7");
    // The sender wrote the first address itself: the proxy added the last one.
    expect(senderAddress(headers({ "x-forwarded-for": "6.6.6.6, 198.51.100.7" }), "::ffff:10.0.0.2")).toBe("198.51.100.7");
    expect(senderAddress(headers({}), "::1")).toBe("::1");
    expect(senderAddress(headers({ "x-forwarded-for": "6.6.6.6" }), undefined)).toBe("6.6.6.6");
    expect(senderAddress(headers({}), undefined)).toBe("unknown");
  });

  it("trusts the headers of a connection from a public address too when told to (a CDN in front: TRUST_PROXY_HEADERS)", () => {
    expect(senderAddress(headers({ "x-forwarded-for": "6.6.6.6, 198.51.100.7" }), "203.0.113.9", () => true)).toBe("198.51.100.7");
    expect(senderAddress(headers({ "x-real-ip": "198.51.100.7" }), "10.0.0.1", () => false)).toBe("10.0.0.1");
  });
});

describe("isPrivateAddress", () => {
  it("knows loopback, private and link-local addresses, IPv4 (mapped too) and IPv6", () => {
    for (const a of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.0.5", "::ffff:192.168.0.2", "::1", "fd12:3456::1", "fc00::1", "fe80::1", "FE80::abcd"])
      expect([a, isPrivateAddress(a)]).toEqual([a, true]);
    for (const a of ["8.8.8.8", "172.15.0.1", "172.32.0.1", "192.169.0.1", "::ffff:8.8.8.8", "2001:db8::1", "fe00::1", "fec0::1", "f::1"])
      expect([a, isPrivateAddress(a)]).toEqual([a, false]);
  });
});

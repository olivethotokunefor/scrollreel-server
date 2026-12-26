import dns from 'node:dns/promises';
import net from 'node:net';

export class UnsafeUrlError extends Error {
  readonly code: string;

  constructor(message: string, code = 'UNSAFE_URL') {
    super(message);
    this.name = 'UnsafeUrlError';
    this.code = code;
  }
}

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata.goog',
]);

const BLOCKED_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.home.arpa',
];

const DNS_CACHE_TTL_MS = 30_000;
const DNS_CACHE_MAX_ENTRIES = 500;

interface DnsCacheEntry {
  addresses: string[];
  expiresAt: number;
}

const dnsCache = new Map<string, DnsCacheEntry>();

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;

  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }

  return nums as [number, number, number, number];
}

function isBlockedIpv4(ip: string): boolean {
  const octets = parseIpv4Octets(ip);
  if (!octets) return true;

  const [a, b, c] = octets;

  if (a === 0) return true; // 0.0.0.0/8 (unspecified / current network)
  if (a === 10) return true; // 10.0.0.0/8 (RFC 1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local + cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 (IETF protocol)
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC 1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmark)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast

  return false;
}

function expandIpv6(raw: string): number[] | null {
  const withoutZone = raw.split('%')[0].toLowerCase();
  const [leftRaw, rightRaw, extra] = withoutZone.split('::');
  if (extra !== undefined) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const out: number[] = [];

    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (token.includes('.')) {
        // Embedded dotted IPv4 tail (e.g. ::ffff:127.0.0.1)
        if (i !== tokens.length - 1) return null;
        const octets = parseIpv4Octets(token);
        if (!octets) return null;
        out.push((octets[0] << 8) | octets[1]);
        out.push((octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        out.push(Number.parseInt(token, 16));
      }
    }

    return out;
  };

  const left = parseSide(leftRaw ?? '');
  if (!left) return null;

  if (rightRaw === undefined) {
    return left.length === 8 ? left : null;
  }

  const right = parseSide(rightRaw);
  if (!right) return null;

  const zerosNeeded = 8 - left.length - right.length;
  if (zerosNeeded < 1) return null;

  return [...left, ...new Array<number>(zerosNeeded).fill(0), ...right];
}

function isBlockedIpv6(ip: string): boolean {
  const groups = expandIpv6(ip);
  if (!groups) return true;

  const allZero = groups.every((g) => g === 0);
  if (allZero) return true; // ::

  const isLoopback =
    groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1;
  if (isLoopback) return true; // ::1

  // IPv4-mapped IPv6 (::ffff:0:0/96)
  const isIpv4Mapped =
    groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
  if (isIpv4Mapped) {
    const a = groups[6] >> 8;
    const b = groups[6] & 0xff;
    const c = groups[7] >> 8;
    const d = groups[7] & 0xff;
    return isBlockedIpv4(`${a}.${b}.${c}.${d}`);
  }

  // NAT64 well-known prefix (64:ff9b::/96)
  const isNat64 =
    groups[0] === 0x0064 &&
    groups[1] === 0xff9b &&
    groups.slice(2, 6).every((g) => g === 0);
  if (isNat64) {
    const a = groups[6] >> 8;
    const b = groups[6] & 0xff;
    const c = groups[7] >> 8;
    const d = groups[7] & 0xff;
    return isBlockedIpv4(`${a}.${b}.${c}.${d}`);
  }

  // Unique local addresses (fc00::/7)
  if ((groups[0] & 0xfe00) === 0xfc00) return true;

  // Link-local unicast (fe80::/10)
  if ((groups[0] & 0xffc0) === 0xfe80) return true;

  // Multicast (ff00::/8)
  if ((groups[0] & 0xff00) === 0xff00) return true;

  // Documentation (2001:db8::/32)
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) return true;

  return false;
}

/**
 * Returns true if an IPv4 or IPv6 literal is loopback, private, link-local,
 * multicast, reserved, or otherwise non-public.
 */
export function isBlockedIp(rawIp: string): boolean {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, '');
  const version = net.isIP(cleaned);
  if (version === 4) return isBlockedIpv4(cleaned);
  if (version === 6) return isBlockedIpv6(cleaned);
  return true;
}

function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, '');
  if (!lower) return true;
  if (BLOCKED_HOSTNAMES.has(lower)) return true;
  return BLOCKED_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

async function resolveAddresses(hostname: string): Promise<string[]> {
  const now = Date.now();
  const cached = dnsCache.get(hostname);
  if (cached && cached.expiresAt > now) {
    return cached.addresses;
  }

  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  const addresses = results.map((entry) => entry.address);

  if (dnsCache.size >= DNS_CACHE_MAX_ENTRIES) {
    const oldestKey = dnsCache.keys().next().value;
    if (oldestKey !== undefined) dnsCache.delete(oldestKey);
  }
  dnsCache.set(hostname, { addresses, expiresAt: now + DNS_CACHE_TTL_MS });

  return addresses;
}

/**
 * Validates that a URL uses http/https, has no embedded credentials,
 * does not target localhost/private/link-local hostnames or IP literals,
 * and does not resolve to any non-public IP address.
 */
export async function assertSafeUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UnsafeUrlError('Please provide a valid URL.', 'INVALID_URL');
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    throw new UnsafeUrlError(
      'Only http and https URLs are allowed.',
      'INVALID_PROTOCOL',
    );
  }

  if (parsed.username || parsed.password) {
    throw new UnsafeUrlError(
      'URLs with embedded credentials are not allowed.',
      'CREDENTIALS_BLOCKED',
    );
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();

  if (net.isIP(hostname) !== 0) {
    if (isBlockedIp(hostname)) {
      throw new UnsafeUrlError(
        'Private, local, and reserved IP addresses are not allowed.',
        'PRIVATE_IP',
      );
    }
    return parsed;
  }

  if (isBlockedHostname(hostname)) {
    throw new UnsafeUrlError(
      'Local and internal hostnames are not allowed.',
      'BLOCKED_HOST',
    );
  }

  let addresses: string[];
  try {
    addresses = await resolveAddresses(hostname);
  } catch {
    throw new UnsafeUrlError(
      'Could not resolve that domain name.',
      'DNS_FAILED',
    );
  }

  if (addresses.length === 0) {
    throw new UnsafeUrlError(
      'Could not resolve that domain name.',
      'DNS_FAILED',
    );
  }

  for (const addr of addresses) {
    if (isBlockedIp(addr)) {
      throw new UnsafeUrlError(
        'That domain resolves to a private or reserved address and cannot be captured.',
        'PRIVATE_IP',
      );
    }
  }

  return parsed;
}

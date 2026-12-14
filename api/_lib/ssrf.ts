import dns from 'node:dns/promises';
import net from 'node:net';

export const ALLOWED_IMAGE_HOSTS = new Set([
  'images.unsplash.com',
  'oss.exercisedb.dev',
  'static.exercisedb.dev',
  'v2.exercisedb.io',
  'cdn.exercisedb.dev',
]);

export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
]);

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const int = ipv4ToInt(ip);
  const first = (int >>> 24) & 0xff;
  const second = (int >>> 16) & 0xff;

  if (first === 0) return true; // 0.0.0.0/8 ("this network")
  if (first === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (first === 100 && second >= 64 && second <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (first === 127) return true; // 127.0.0.0/8 (loopback)
  if (first === 169 && second === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
  if (first === 172 && second >= 16 && second <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (first === 192 && second === 0 && ((int >>> 8) & 0xff) === 0) return true; // 192.0.0.0/24
  if (first === 192 && second === 0 && ((int >>> 8) & 0xff) === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (first === 192 && second === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (first === 198 && (second === 18 || second === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (first === 198 && second === 51 && ((int >>> 8) & 0xff) === 100) return true; // 198.51.100.0/24
  if (first === 203 && second === 0 && ((int >>> 8) & 0xff) === 113) return true; // 203.0.113.0/24
  if (first >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast

  return false;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase().split('%')[0] ?? '';
  const version = net.isIP(normalized);

  if (version === 4) {
    return isPrivateOrReservedIpv4(normalized);
  }

  if (version === 6) {
    if (normalized === '::' || normalized === '::1') return true;
    // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
    if (normalized.startsWith('::ffff:')) {
      const mapped = normalized.slice('::ffff:'.length);
      if (net.isIP(mapped) === 4) {
        return isPrivateOrReservedIpv4(mapped);
      }
      // Hex form like ::ffff:7f00:1
      const hexParts = mapped.split(':');
      if (hexParts.length === 2) {
        const hi = parseInt(hexParts[0]!, 16);
        const lo = parseInt(hexParts[1]!, 16);
        if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
          const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
          return isPrivateOrReservedIpv4(v4);
        }
      }
      return true;
    }
    // Unique local addresses fc00::/7 (fc.. or fd..)
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
    // Link-local fe80::/10 (fe80..febf)
    if (/^fe[89ab][0-9a-f]/i.test(normalized)) return true;
    // Multicast ff00::/8
    if (normalized.startsWith('ff')) return true;
    // Discard/documentation 2001:db8::/32
    if (normalized.startsWith('2001:db8:')) return true;
    return false;
  }

  return true;
}

export async function validateSafeImageUrl(
  rawUrl: string,
  allowedHosts: Set<string> = ALLOWED_IMAGE_HOSTS,
  lookupFn: typeof dns.lookup = dns.lookup,
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL format');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Only HTTPS URLs are allowed');
  }

  if (parsed.username || parsed.password) {
    throw new Error('URL credentials are not allowed');
  }

  if (parsed.port && parsed.port !== '443') {
    throw new Error('Non-standard ports are not allowed');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (net.isIP(hostname) !== 0) {
    throw new Error('Direct IP addresses are not allowed');
  }

  if (!allowedHosts.has(hostname)) {
    throw new Error('Domain is not in the allowlist');
  }

  const records = await lookupFn(hostname, { all: true });
  if (!records || records.length === 0) {
    throw new Error('DNS resolution failed');
  }

  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error('Resolved IP address is private or reserved');
    }
  }

  return parsed;
}

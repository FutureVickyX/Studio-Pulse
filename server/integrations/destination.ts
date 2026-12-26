/**
 * Where a webhook may go. An owner or admin chooses the address, and this server sends to it, so
 * the address must not be able to reach anything that isn't on the public internet.
 */

/** The same rule as the CHECK on `webhook_endpoints.url`: a DNS name whose last label starts with a letter. */
const HOSTNAME = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;
const INTERNAL_NAME = /(^|\.)(localhost|local|localdomain|internal|intranet|lan|arpa|onion|test|invalid)$/;

/** The address as it is stored, or null when it isn't an allowed webhook address. */
export function normalizeWebhookUrl(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '') return null;
  if (url.hostname.length > 253 || !HOSTNAME.test(url.hostname) || INTERNAL_NAME.test(url.hostname)) return null;
  url.hash = '';
  return url.href.length <= 2048 ? url.href : null;
}

function parseIpv4(text: string): number | null {
  const parts = text.split('.');
  if (parts.length !== 4 || !parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)) return null;
  return parts.reduce((value, part) => value * 256 + Number(part), 0);
}

/** Every IPv4 block that isn't ordinary public unicast (IANA special-purpose registry). */
const IPV4_BLOCKED: readonly (readonly [string, number])[] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.31.196.0', 24],
  ['192.52.193.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['192.175.48.0', 24],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

/** Eight 16-bit groups, or null. An embedded IPv4 tail is read as the two groups it stands for. */
function parseIpv6(text: string): number[] | null {
  let source = text.toLowerCase();
  const tail = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(source);
  if (tail) {
    const value = parseIpv4(tail[2] ?? '');
    if (value === null) return null;
    source = `${tail[1]}${Math.floor(value / 65536).toString(16)}:${(value % 65536).toString(16)}`;
  }
  const halves = source.split('::');
  if (halves.length > 2) return null;
  const groups = halves.map((half) => (half === '' ? [] : half.split(':')));
  if (groups.flat().some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  const [head = [], rest = []] = groups;
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  return [...head, ...Array<string>(missing).fill('0'), ...rest].map((group) => parseInt(group, 16));
}

/** Whether an address belongs to a host on the public internet. Anything unclear is not. */
export function isPublicAddress(address: string): boolean {
  if (!address.includes(':')) {
    const value = parseIpv4(address);
    if (value === null) return false;
    return !IPV4_BLOCKED.some(([base, bits]) => {
      const size = 2 ** (32 - bits);
      return Math.floor(value / size) === Math.floor((parseIpv4(base) ?? 0) / size);
    });
  }
  const groups = parseIpv6(address);
  if (!groups) return false;
  const [first = 0, second = 0] = groups;
  // Only global unicast (2000::/3), which leaves out loopback, link-local, unique-local, multicast,
  // IPv4-mapped and NAT64 addresses.
  if (first < 0x2000 || first > 0x3fff) return false;
  if (first === 0x2001 && second < 0x0200) return false; // Protocol assignments, Teredo, ORCHID.
  if (first === 0x2001 && second === 0x0db8) return false; // Documentation.
  if (first === 0x2002) return false; // 6to4 carries an IPv4 address.
  if (first === 0x3fff && second < 0x1000) return false; // Documentation.
  return true;
}

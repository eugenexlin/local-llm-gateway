import dns from "node:dns";
import { isIP } from "node:net";
import {
  WebResearchError,
  type WebUrlPolicy,
} from "../../types/webResearch";

const MAX_URL_LENGTH = 2048;

export function normalizeHostname(hostname: string): string {
  return hostname
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, "$1")
    .replace(/\.$/, "");
}

export function domainMatches(hostname: string, domain: string): boolean {
  const host = normalizeHostname(hostname);
  const allowed = normalizeHostname(domain)
    .replace(/^\*\./, "")
    .replace(/^\./, "");
  return host === allowed || host.endsWith(`.${allowed}`);
}

export function parseWebUrl(raw: string): URL {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new WebResearchError(400, "invalid_request", "URL is required.");
  }
  if (raw.length > MAX_URL_LENGTH) {
    throw new WebResearchError(
      400,
      "invalid_request",
      `URL must be at most ${MAX_URL_LENGTH} characters.`,
    );
  }

  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new WebResearchError(
      400,
      "invalid_request",
      "URL must be a valid http:// or https:// URL.",
    );
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new WebResearchError(
      400,
      "invalid_request",
      "URL must use http:// or https://.",
    );
  }
  if (url.username || url.password) {
    throw new WebResearchError(
      400,
      "invalid_request",
      "URLs containing embedded userinfo are not allowed.",
    );
  }
  return url;
}

export function assertDomainPolicy(url: URL, policy: WebUrlPolicy): void {
  const hostname = normalizeHostname(url.hostname);
  if (
    policy.denyDomains.some((domain) => domainMatches(hostname, domain))
  ) {
    throw new WebResearchError(
      403,
      "domain_blocked",
      `Domain ${hostname} is denied by gateway policy.`,
    );
  }
  if (
    policy.allowDomains.length > 0 &&
    !policy.allowDomains.some((domain) => domainMatches(hostname, domain))
  ) {
    throw new WebResearchError(
      403,
      "domain_blocked",
      `Domain ${hostname} is not allowed by gateway policy.`,
    );
  }
}

function ipv4BigInt(ip: string): bigint | null {
  if (isIP(ip) !== 4) return null;
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) {
    return null;
  }
  return parts.reduce((value, part) => (value << 8n) | BigInt(part), 0n);
}

function ipv4InCidr(ip: bigint, base: string, prefix: number): boolean {
  const network = ipv4BigInt(base);
  if (network === null) return false;
  const shift = BigInt(32 - prefix);
  const mask = ((1n << 32n) - 1n) ^ ((1n << shift) - 1n);
  return (ip & mask) === (network & mask);
}

function ipv6BigInt(ip: string): bigint | null {
  let value = ip.toLowerCase().split("%")[0];
  if (value.includes(".")) {
    const lastColon = value.lastIndexOf(":");
    const ipv4 = ipv4BigInt(value.slice(lastColon + 1));
    if (lastColon < 0 || ipv4 === null) return null;
    value = `${value.slice(0, lastColon + 1)}${(ipv4 >> 16n).toString(16)}:${(ipv4 & 0xffffn).toString(16)}`;
  }

  const halves = value.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves[1] ? halves[1].split(":") : [];
  if ([...left, ...right].some((part) => !/^[0-9a-f]{1,4}$/.test(part))) {
    return null;
  }
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || missing < 0) return null;
  const groups = [
    ...left,
    ...Array.from({ length: missing }, () => "0"),
    ...right,
  ];
  if (groups.length !== 8) return null;
  return groups.reduce(
    (result, group) => (result << 16n) | BigInt(`0x${group}`),
    0n,
  );
}

function ipv6InCidr(ip: bigint, base: string, prefix: number): boolean {
  const network = ipv6BigInt(base);
  if (network === null) return false;
  const shift = BigInt(128 - prefix);
  const mask = ((1n << 128n) - 1n) ^ ((1n << shift) - 1n);
  return (ip & mask) === (network & mask);
}

/** Fail closed for private, loopback, link-local, and special-use addresses. */
export function isBlockedIp(ip: string): boolean {
  const normalized = normalizeHostname(ip);
  const ipv4 = ipv4BigInt(normalized);
  if (ipv4 !== null) {
    return [
      ["0.0.0.0", 8],
      ["10.0.0.0", 8],
      ["100.64.0.0", 10],
      ["127.0.0.0", 8],
      ["169.254.0.0", 16],
      ["172.16.0.0", 12],
      ["192.168.0.0", 16],
      ["224.0.0.0", 4],
      ["240.0.0.0", 4],
      ["255.255.255.255", 32],
    ].some(([base, prefix]) => ipv4InCidr(ipv4, base as string, prefix as number));
  }

  if (isIP(normalized) !== 6) return true;
  const ipv6 = ipv6BigInt(normalized);
  if (ipv6 === null) return true;

  // Unwrap IPv4-mapped, IPv4-compatible, and well-known NAT64 (64:ff9b::/96)
  // addresses before checking IPv4 rules.
  const high96 = ipv6 >> 32n;
  if (
    high96 === 0xffffn ||
    high96 === 0n ||
    ipv6InCidr(ipv6, "64:ff9b::", 96)
  ) {
    const embedded = Number(ipv6 & 0xffffffffn);
    const embeddedIp = [
      (embedded >>> 24) & 255,
      (embedded >>> 16) & 255,
      (embedded >>> 8) & 255,
      embedded & 255,
    ].join(".");
    if (isBlockedIp(embeddedIp)) return true;
  }

  return (
    ipv6 === 0n ||
    ipv6 === 1n ||
    ipv6InCidr(ipv6, "64:ff9b:1::", 48) ||
    ipv6InCidr(ipv6, "fe80::", 10) ||
    ipv6InCidr(ipv6, "fc00::", 7) ||
    ipv6InCidr(ipv6, "ff00::", 8)
  );
}

function ssrfBlocked(hostname: string): WebResearchError {
  return new WebResearchError(
    403,
    "ssrf_blocked",
    `Target host ${hostname} resolves to a disallowed IP address.`,
  );
}

/** Validate the URL and every DNS answer before an outbound request is made. */
export async function assertWebUrlAllowed(
  url: URL,
  policy: WebUrlPolicy,
): Promise<void> {
  assertDomainPolicy(url, policy);
  if (policy.allowPrivate) return;

  const hostname = normalizeHostname(url.hostname);
  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    throw ssrfBlocked(hostname);
  }

  let addresses: Array<{ address: string; family: number }>;
  if (isIP(hostname) !== 0) {
    addresses = [{ address: hostname, family: isIP(hostname) }];
  } else {
    try {
      addresses = await dns.promises.lookup(hostname, {
        all: true,
        verbatim: true,
      });
    } catch {
      throw new WebResearchError(
        502,
        "upstream_error",
        `Could not resolve target host ${hostname}.`,
      );
    }
  }

  if (addresses.length === 0) {
    throw new WebResearchError(
      502,
      "upstream_error",
      `Target host ${hostname} has no IP addresses.`,
    );
  }
  if (addresses.some(({ address }) => isBlockedIp(address))) {
    throw ssrfBlocked(hostname);
  }
}

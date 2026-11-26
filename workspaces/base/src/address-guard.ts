import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { HttpClientAddressRefusedError } from './errors/http-client-address-refused.error.ts';

/**
 * The guard of a client that calls URLs a user gave (a webhook, an import from a link): every
 * address it connects to must be public. `{}` guards every host; `allowHosts` lets chosen host
 * names through (an internal receiver the application trusts).
 */
export interface AddressGuardOptions {
  /** Host names connected to without the check, compared without case. */
  readonly allowHosts?: readonly string[];
}

// The ranges that are not public: RFC 6890 and the IANA special-purpose registries. IPv4 mapped
// in IPv6 (::ffff:0:0/96), NAT64 (64:ff9b::/96) and 6to4 (2002::/16) are refused as a whole:
// they would carry a private IPv4, and a public receiver never needs them. The mapped range is
// checked by hand: a BlockList matches IPv4 rules and IPv6 rules of mapped addresses alike, so
// ::ffff:0:0/96 in the list would block every IPv4 address.
const IPV4_RANGES: readonly (readonly [string, number])[] = [
  ['0.0.0.0', 8], // this network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // shared address space (CGNAT)
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, the metadata service of the clouds
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relay anycast
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, broadcast
];
const IPV6_RANGES: readonly (readonly [string, number])[] = [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['64:ff9b::', 96], // NAT64
  ['64:ff9b:1::', 48], // local NAT64
  ['100::', 64], // discard
  ['2001::', 23], // IETF protocol assignments (Teredo, ORCHID, ...)
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
];

/**
 * Keeps requests away from addresses that are not public (SSRF): the IP of a URL is checked before
 * the request, a host name when it is resolved, and the socket connects to the address that was
 * checked, so a second answer of the DNS (rebinding) cannot swap it.
 * @see RFC 6890
 */
export interface AddressGuard {
  /** Whether an IPv4 or IPv6 address is public; `false` for text that is no IP. */
  isPublic(address: string): boolean;
  /**
   * Checks the host of a URL that is an IP; a host name is left to `lookupOf`.
   * @throws {HttpClientAddressRefusedError} When the IP is not public and not allowed.
   */
  checkUrl(url: string, options: AddressGuardOptions): void;
  /**
   * A `lookup` for `net.connect` (and the libraries that take one): it resolves like
   * `dns.lookup` and fails with `HttpClientAddressRefusedError` when any address of the host is
   * not public. One function per set of options, kept.
   */
  lookupOf(options: AddressGuardOptions): LookupFunction;
}

class AddressGuardImpl implements AddressGuard {
  private readonly _blocked = this._blockList();
  /** IPv4 mapped in IPv6, checked only for IPv6 addresses (see the ranges above). */
  private readonly _mapped = this._mappedList();
  private readonly _lookups = new Map<string, LookupFunction>();

  isPublic(address: string): boolean {
    const family = isIP(address);
    if (family === 0) {
      return false;
    }
    if (family === 6 && this._isMapped(address)) {
      return false;
    }
    return !this._blocked.check(address, family === 4 ? 'ipv4' : 'ipv6');
  }

  checkUrl(url: string, options: AddressGuardOptions): void {
    const host = new URL(url).hostname;
    // An IPv6 host is written in brackets in a URL.
    const address = host.startsWith('[') ? host.slice(1, -1) : host;
    if (isIP(address) !== 0 && !this._isAllowed(host, options) && !this.isPublic(address)) {
      throw new HttpClientAddressRefusedError({ host, address });
    }
  }

  lookupOf(options: AddressGuardOptions): LookupFunction {
    const key = (options.allowHosts ?? [])
      .map((h) => h.toLowerCase())
      .sort()
      .join(' ');
    let lookup = this._lookups.get(key);
    if (lookup === undefined) {
      lookup = this._lookup(options);
      this._lookups.set(key, lookup);
    }
    return lookup;
  }

  /** A lookup that refuses a host with an address that is not public. */
  private _lookup(options: AddressGuardOptions): LookupFunction {
    return (hostname, lookupOptions, callback) => {
      dnsLookup(hostname, { ...lookupOptions, all: true }, (e, addresses: LookupAddress[]) => {
        if (e !== null) {
          callback(e, '', 0);
          return;
        }
        const refused = this._isAllowed(hostname, options)
          ? undefined
          : addresses.find((a) => !this.isPublic(a.address));
        if (refused !== undefined) {
          callback(
            new HttpClientAddressRefusedError({ host: hostname, address: refused.address }),
            '',
            0,
          );
          return;
        }
        if (lookupOptions.all === true) {
          callback(null, addresses);
          return;
        }
        const first = addresses[0];
        callback(null, first?.address ?? '', first?.family ?? 0);
      });
    };
  }

  /** Whether an IPv6 address is an IPv4 mapped one (::ffff:0:0/96), in any of its spellings. */
  private _isMapped(address: string): boolean {
    return this._mapped.check(address, 'ipv6');
  }

  /**
   * Whether the host is one of `allowHosts`, compared without case and without the brackets of an
   * IPv6 literal (`::1` and `[::1]` are the same host).
   */
  private _isAllowed(host: string, options: AddressGuardOptions): boolean {
    const name = this._bare(host);
    return (options.allowHosts ?? []).some((h) => this._bare(h) === name);
  }

  /** A host in lower case, without the brackets an IPv6 literal has in a URL. */
  private _bare(host: string): string {
    const lower = host.toLowerCase();
    return lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower;
  }

  /** The IPv4 mapped range alone. */
  private _mappedList(): BlockList {
    const list = new BlockList();
    list.addSubnet('::ffff:0:0', 96, 'ipv6');
    return list;
  }

  /** The ranges that are not public. */
  private _blockList(): BlockList {
    const list = new BlockList();
    for (const [network, prefix] of IPV4_RANGES) {
      list.addSubnet(network, prefix, 'ipv4');
    }
    for (const [network, prefix] of IPV6_RANGES) {
      list.addSubnet(network, prefix, 'ipv6');
    }
    return list;
  }
}

/** The address guard of the clients that call URLs a user gave. */
export const addressGuard: AddressGuard = new AddressGuardImpl();

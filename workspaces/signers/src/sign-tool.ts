import { DeveloperError } from '@leyyo/core';
import { createHash, createHmac } from 'node:crypto';

/**
 * A credential of a signer: the value itself, or a function read on every request, so a rotated
 * secret is picked up without a new client.
 */
export type SignerValue = string | (() => string | Promise<string>);

/** The parts of a request URL a canonical request is built from. */
interface UrlParts {
  /** The host as the request sends it: lowercase, with a port that is not the default. */
  readonly host: string;
  /** The path as written in the URL (raw, as sent), `/` when empty. */
  readonly rawPath: string;
  /** The query as written in the URL, without `?`; `''` without one. */
  readonly rawQuery: string;
}

/** Headers no scheme signs: hop-by-hop headers and those a library or a proxy may change. */
const UNSIGNABLE_HEADERS: ReadonlySet<string> = new Set([
  'authorization',
  'cache-control',
  'connection',
  'expect',
  'from',
  'keep-alive',
  'max-forwards',
  'pragma',
  'referer',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'user-agent',
  'x-amzn-trace-id',
]);

/** The SHA-256 of nothing, in hex. */
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/** Shared steps of the signature schemes; not exported from the package. */
interface SignTool {
  /** The headers no scheme signs: hop-by-hop headers and those a library or a proxy may change. */
  readonly unsignable: ReadonlySet<string>;
  /** The SHA-256 of nothing, in hex. */
  readonly emptySha256: string;
  /**
   * Reads a credential; a function is called now.
   * @throws {DeveloperError} `leyyo.http.signers.empty-credential` when it gives no text; the
   * error names the option, never its value.
   */
  read(value: SignerValue, option: string, scheme: string): Promise<string>;
  /**
   * Checks that the options of a signer name every required credential.
   * @throws {DeveloperError} `leyyo.http.signers.invalid-options` naming the missing options.
   */
  require(options: object, names: readonly string[], scheme: string): void;
  /**
   * Refuses a stream body for a scheme that signs the body and has no unsigned-payload form.
   * @throws {DeveloperError} `leyyo.http.signers.stream-body`.
   */
  refuseStream(isStreamBody: boolean, scheme: string): void;
  /** The SHA-256 of `data`, in hex. */
  sha256Hex(data: string | Uint8Array): string;
  /** The SHA-256 of `data`, in base64. */
  sha256Base64(data: string | Uint8Array): string;
  /** The HMAC-SHA256 of `data` with `key`. */
  hmac(key: string | Uint8Array, data: string): Uint8Array;
  /** `bytes` in lowercase hex. */
  toHex(bytes: Uint8Array): string;
  /** `bytes` in base64 (RFC 4648, with padding). */
  toBase64(bytes: Uint8Array): string;
  /** The host, raw path and raw query of `url`. */
  urlParts(url: string): UrlParts;
  /**
   * Percent-encodes `text` as RFC 3986 says for data: everything but the unreserved characters
   * (`A-Z a-z 0-9 - . _ ~`), as UTF-8.
   * @see RFC 3986 2.3
   */
  encode(text: string): string;
  /** Decodes a component of a URL; a broken escape stays as it is. */
  decode(text: string): string;
  /**
   * The canonical query: every pair decoded (`+` is a space, as forms write it), encoded again by
   * RFC 3986, sorted by name and then by value, joined with `&`.
   * @see RFC 3986 2.3
   */
  canonicalQuery(rawQuery: string): string;
  /**
   * The headers of the request, lowercase and trimmed (inner runs of spaces folded to one); the
   * values of names given twice (in another case) are joined with `,`.
   */
  lowerHeaders(headers: Readonly<Record<string, string>>): Map<string, string>;
  /** The canonical headers (`name:value\n` each) and the signed header names (`a;b`), sorted. */
  canonicalHeaders(headers: ReadonlyMap<string, string>): { text: string; names: string };
  /** `YYYYMMDDTHHMMSSZ` of `ms`, in UTC (ISO 8601 basic format). */
  basicTime(ms: number): string;
  /** `YYYY-MM-DDTHH:MM:SSZ` of `ms`, in UTC, without milliseconds. */
  isoTime(ms: number): string;
}

class SignToolImpl implements SignTool {
  readonly unsignable: ReadonlySet<string> = UNSIGNABLE_HEADERS;

  readonly emptySha256: string = EMPTY_SHA256;

  async read(value: SignerValue, option: string, scheme: string): Promise<string> {
    const text = typeof value === 'function' ? await value() : value;
    if (typeof text !== 'string' || text === '') {
      throw new DeveloperError(
        'leyyo.http.signers.empty-credential',
        `The ${option} of ${scheme} is empty`,
        {
          option,
          scheme,
          hint: 'A signer reads its credentials for every request; a function that returns nothing leaves the request unsigned.',
          fix: `Give ${option} as text, or a function that returns it: ${option}: () => secrets.read('...')`,
        },
      );
    }
    return text;
  }

  require(options: object, names: readonly string[], scheme: string): void {
    const record = options as Readonly<Record<string, unknown>>;
    const missing = names.filter((name) => {
      const value = record[name];
      return !(typeof value === 'function' || (typeof value === 'string' && value !== ''));
    });
    if (missing.length > 0) {
      throw new DeveloperError(
        'leyyo.http.signers.invalid-options',
        `${scheme} needs ${missing.join(', ')}`,
        {
          scheme,
          missing,
          hint: 'Every credential of a signature scheme is required; a request without it would be refused by the provider.',
          fix: `Give ${missing.join(', ')} as text or as a function read per request.`,
        },
      );
    }
  }

  refuseStream(isStreamBody: boolean, scheme: string): void {
    if (isStreamBody) {
      throw new DeveloperError(
        'leyyo.http.signers.stream-body',
        `${scheme} signs the hash of the body; a stream body cannot be signed`,
        {
          scheme,
          hint: 'The scheme puts the SHA-256 of the whole body into the signature and has no unsigned-payload form, so the body must be known before the request goes out.',
          fix: 'Send the body as a value (an object, a string or a Uint8Array) instead of a stream.',
        },
      );
    }
  }

  sha256Hex(data: string | Uint8Array): string {
    return createHash('sha256').update(data).digest('hex');
  }

  sha256Base64(data: string | Uint8Array): string {
    return createHash('sha256').update(data).digest('base64');
  }

  hmac(key: string | Uint8Array, data: string): Uint8Array {
    return createHmac('sha256', key).update(data, 'utf8').digest();
  }

  toHex(bytes: Uint8Array): string {
    return this._buffer(bytes).toString('hex');
  }

  toBase64(bytes: Uint8Array): string {
    return this._buffer(bytes).toString('base64');
  }

  urlParts(url: string): UrlParts {
    const parsed = new URL(url);
    const match = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*([^?#]*)(?:\?([^#]*))?/i.exec(url);
    const rawPath = match?.[1] ?? '';
    return {
      host: parsed.host.toLowerCase(),
      rawPath: rawPath === '' ? '/' : rawPath,
      rawQuery: match?.[2] ?? '',
    };
  }

  encode(text: string): string {
    return encodeURIComponent(text).replace(
      /[!'()*]/g,
      (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
    );
  }

  decode(text: string): string {
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  }

  canonicalQuery(rawQuery: string): string {
    if (rawQuery === '') {
      return '';
    }
    const pairs: [string, string][] = [];
    for (const [name, value] of new URLSearchParams(rawQuery)) {
      pairs.push([this.encode(name), this.encode(value)]);
    }
    pairs.sort(([n1, v1], [n2, v2]) => this._compare(n1, n2) || this._compare(v1, v2));
    return pairs.map(([name, value]) => `${name}=${value}`).join('&');
  }

  lowerHeaders(headers: Readonly<Record<string, string>>): Map<string, string> {
    const lower = new Map<string, string>();
    for (const [name, value] of Object.entries(headers)) {
      const key = name.toLowerCase();
      const folded = value.trim().replace(/\s+/g, ' ');
      const existing = lower.get(key);
      lower.set(key, existing === undefined ? folded : `${existing},${folded}`);
    }
    return lower;
  }

  canonicalHeaders(headers: ReadonlyMap<string, string>): { text: string; names: string } {
    const names = [...headers.keys()].sort((a, b) => this._compare(a, b));
    return {
      text: names.map((name) => `${name}:${headers.get(name) ?? ''}\n`).join(''),
      names: names.join(';'),
    };
  }

  basicTime(ms: number): string {
    return new Date(ms)
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\.\d{3}/, '');
  }

  isoTime(ms: number): string {
    return new Date(ms).toISOString().replace(/\.\d{3}/, '');
  }

  /** A view of `bytes` as a `Buffer`, without a copy. */
  private _buffer(bytes: Uint8Array): Buffer {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  /** Compares by UTF-16 code units, as the schemes sort (never by locale). */
  private _compare(a: string, b: string): number {
    if (a === b) {
      return 0;
    }
    return a < b ? -1 : 1;
  }
}

/** Shared steps of the signature schemes. */
export const signTool: SignTool = new SignToolImpl();

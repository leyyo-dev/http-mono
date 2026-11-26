import type { RequestSigner } from '@leyyo/http';
import { randomBytes } from 'node:crypto';
import { signTool, type SignerValue } from './sign-tool.ts';

/** Options of `alibabaCloudSigner`. */
export interface AlibabaCloudSignerOptions {
  /** The AccessKey ID. */
  readonly accessKeyId: SignerValue;
  /** The AccessKey secret; never logged. */
  readonly accessKeySecret: SignerValue;
  /** The API operation (`x-acs-action`), e.g. `SendSms`. */
  readonly action: string;
  /** The API version (`x-acs-version`), e.g. `2017-05-25`. */
  readonly version: string;
  /** The STS token of temporary credentials (`x-acs-security-token`). */
  readonly securityToken?: SignerValue;
  /** The clock in milliseconds; `Date.now` by default. */
  readonly now?: () => number;
  /** The nonce of a request (`x-acs-signature-nonce`); 16 random bytes in hex by default. */
  readonly nonce?: () => string;
}

const ALGORITHM = 'ACS3-HMAC-SHA256';
const SCHEME = 'alibabaCloudSigner';

/**
 * A `signer` of `HttpClient` for Alibaba Cloud OpenAPI, signature V3 (`ACS3-HMAC-SHA256`): gives
 * `x-acs-action`, `x-acs-version`, `x-acs-date`, `x-acs-signature-nonce`, `x-acs-content-sha256`,
 * `x-acs-security-token` when set, and
 * `Authorization: ACS3-HMAC-SHA256 Credential=...,SignedHeaders=...,Signature=...`. It signs
 * `host`, `content-type` (when the request has one) and every `x-acs-*` header; the query is
 * sorted and RFC 3986 encoded, and the path is encoded once. A stream body cannot be signed.
 * @throws {DeveloperError} `leyyo.http.signers.invalid-options` without a credential, the action
 * or the version.
 * @see https://www.alibabacloud.com/help/en/sdk/product-overview/v3-request-structure-and-signature
 * @see RFC 3986 2.3
 * @see RFC 2104
 * @see FIPS 180-4
 * @see ISO 8601
 */
export function alibabaCloudSigner(options: AlibabaCloudSignerOptions): RequestSigner {
  signTool.require(options, ['accessKeyId', 'accessKeySecret', 'action', 'version'], SCHEME);
  const now = options.now ?? Date.now;
  const nonce = options.nonce ?? ((): string => randomBytes(16).toString('hex'));
  return async (request) => {
    signTool.refuseStream(request.isStreamBody, SCHEME);
    const accessKeyId = await signTool.read(options.accessKeyId, 'accessKeyId', SCHEME);
    const secret = await signTool.read(options.accessKeySecret, 'accessKeySecret', SCHEME);
    const { host, rawPath, rawQuery } = signTool.urlParts(request.url);
    const added: Record<string, string> = {
      'x-acs-action': options.action,
      'x-acs-version': options.version,
      'x-acs-date': signTool.isoTime(now()),
      'x-acs-signature-nonce': nonce(),
      'x-acs-content-sha256': signTool.sha256Hex(request.body ?? ''),
    };
    if (options.securityToken !== undefined) {
      added['x-acs-security-token'] = await signTool.read(
        options.securityToken,
        'securityToken',
        SCHEME,
      );
    }
    // What the signer gives replaces a header of the same name, so it is what is signed.
    const sent = signTool.lowerHeaders(request.headers);
    for (const [name, value] of Object.entries(added)) {
      sent.set(name, value);
    }
    const signable = new Map<string, string>([['host', host]]);
    for (const [name, value] of sent) {
      if (name === 'content-type' || name.startsWith('x-acs-')) {
        signable.set(name, value);
      }
    }
    const headers = signTool.canonicalHeaders(signable);
    const path = rawPath
      .split('/')
      .map((segment) => signTool.encode(signTool.decode(segment)))
      .join('/');
    const canonicalRequest = [
      request.method,
      path,
      signTool.canonicalQuery(rawQuery),
      headers.text,
      headers.names,
      added['x-acs-content-sha256'],
    ].join('\n');
    const stringToSign = `${ALGORITHM}\n${signTool.sha256Hex(canonicalRequest)}`;
    const signature = signTool.toHex(signTool.hmac(secret, stringToSign));
    return {
      ...added,
      Authorization: `${ALGORITHM} Credential=${accessKeyId},SignedHeaders=${headers.names},Signature=${signature}`,
    };
  };
}

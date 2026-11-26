import type { RequestSigner } from '@leyyo/http';
import { signTool, type SignerValue } from './sign-tool.ts';

/** Options of `huaweiCloudSigner`. */
export interface HuaweiCloudSignerOptions {
  /** The access key (AK). */
  readonly accessKey: SignerValue;
  /** The secret access key (SK); never logged. */
  readonly secretKey: SignerValue;
  /** The security token of temporary credentials (`X-Security-Token`). */
  readonly securityToken?: SignerValue;
  /** The clock in milliseconds; `Date.now` by default. */
  readonly now?: () => number;
}

const ALGORITHM = 'SDK-HMAC-SHA256';
const SCHEME = 'huaweiCloudSigner';

/**
 * A `signer` of `HttpClient` for Huawei Cloud APIs with an AK/SK (`SDK-HMAC-SHA256`): gives
 * `X-Sdk-Date` (`YYYYMMDDTHHMMSSZ`), `X-Security-Token` when set, and
 * `Authorization: SDK-HMAC-SHA256 Access=..., SignedHeaders=..., Signature=...`, the hex
 * HMAC-SHA256 with the SK of `SDK-HMAC-SHA256\n{date}\n{hash of the canonical request}`. It signs
 * `host` and every header of the request but the hop-by-hop ones (and `User-Agent`); the
 * canonical URI has its segments RFC 3986 encoded as sent and always ends with `/`, the query is
 * sorted and encoded. A stream body is signed as `UNSIGNED-PAYLOAD` (`X-Sdk-Content-Sha256`).
 * @throws {DeveloperError} `leyyo.http.signers.invalid-options` without `accessKey` or
 * `secretKey`.
 * @see https://support.huaweicloud.com/intl/en-us/devg-apisign/api-sign-algorithm-002.html
 * @see RFC 3986 2.3
 * @see RFC 2104
 * @see FIPS 180-4
 * @see ISO 8601
 */
export function huaweiCloudSigner(options: HuaweiCloudSignerOptions): RequestSigner {
  signTool.require(options, ['accessKey', 'secretKey'], SCHEME);
  const now = options.now ?? Date.now;
  return async (request) => {
    const accessKey = await signTool.read(options.accessKey, 'accessKey', SCHEME);
    const secretKey = await signTool.read(options.secretKey, 'secretKey', SCHEME);
    const { host, rawPath, rawQuery } = signTool.urlParts(request.url);
    const added: Record<string, string> = { 'X-Sdk-Date': signTool.basicTime(now()) };
    let payloadHash: string;
    if (request.isStreamBody) {
      payloadHash = 'UNSIGNED-PAYLOAD';
      added['X-Sdk-Content-Sha256'] = payloadHash;
    } else {
      payloadHash = signTool.sha256Hex(request.body ?? '');
    }
    if (options.securityToken !== undefined) {
      added['X-Security-Token'] = await signTool.read(
        options.securityToken,
        'securityToken',
        SCHEME,
      );
    }
    const sent = signTool.lowerHeaders(request.headers);
    for (const [name, value] of Object.entries(added)) {
      sent.set(name.toLowerCase(), value);
    }
    sent.set('host', host);
    for (const name of signTool.unsignable) {
      sent.delete(name);
    }
    const headers = signTool.canonicalHeaders(sent);
    let path = rawPath
      .split('/')
      .map((segment) => signTool.encode(segment))
      .join('/');
    if (!path.endsWith('/')) {
      path += '/';
    }
    const canonicalRequest = [
      request.method,
      path,
      signTool.canonicalQuery(rawQuery),
      headers.text,
      headers.names,
      payloadHash,
    ].join('\n');
    const stringToSign = [
      ALGORITHM,
      added['X-Sdk-Date'],
      signTool.sha256Hex(canonicalRequest),
    ].join('\n');
    const signature = signTool.toHex(signTool.hmac(secretKey, stringToSign));
    return {
      ...added,
      Authorization: `${ALGORITHM} Access=${accessKey}, SignedHeaders=${headers.names}, Signature=${signature}`,
    };
  };
}

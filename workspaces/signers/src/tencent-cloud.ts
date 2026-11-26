import type { RequestSigner } from '@leyyo/http';
import { signTool, type SignerValue } from './sign-tool.ts';

/** Options of `tencentCloudSigner`. */
export interface TencentCloudSignerOptions {
  /** The SecretId (`AKID...`). */
  readonly secretId: SignerValue;
  /** The SecretKey; never logged. */
  readonly secretKey: SignerValue;
  /** The service of the endpoint (`cvm`, `sms`, `ses`, ...); part of the credential scope. */
  readonly service: string;
  /** The action (`X-TC-Action`), e.g. `DescribeInstances`. */
  readonly action: string;
  /** The API version (`X-TC-Version`), e.g. `2017-03-12`. */
  readonly version: string;
  /** The region (`X-TC-Region`), e.g. `ap-guangzhou`; left out for the APIs that take none. */
  readonly region?: string;
  /** The token of temporary credentials (`X-TC-Token`). */
  readonly token?: SignerValue;
  /** The clock in milliseconds; `Date.now` by default. */
  readonly now?: () => number;
}

const ALGORITHM = 'TC3-HMAC-SHA256';
const SCHEME = 'tencentCloudSigner';

/**
 * A `signer` of `HttpClient` for Tencent Cloud API 3.0, signature v3 (`TC3-HMAC-SHA256`): gives
 * `Authorization`, `X-TC-Action`, `X-TC-Version`, `X-TC-Timestamp` and, when set, `X-TC-Region`
 * and `X-TC-Token`. It signs `content-type` and `host` (values in lowercase), the query as sent
 * and the SHA-256 of the body; the credential scope is `{UTC date}/{service}/tc3_request`. A
 * request without a `Content-Type` (a GET) gets `application/x-www-form-urlencoded`, as the
 * scheme asks. A stream body is signed as `UNSIGNED-PAYLOAD` (`X-TC-Content-SHA256`).
 * @throws {DeveloperError} `leyyo.http.signers.invalid-options` without a credential or the
 * service, action or version.
 * @see https://www.tencentcloud.com/document/api/213/33224
 * @see RFC 2104
 * @see FIPS 180-4
 */
export function tencentCloudSigner(options: TencentCloudSignerOptions): RequestSigner {
  signTool.require(options, ['secretId', 'secretKey', 'service', 'action', 'version'], SCHEME);
  const now = options.now ?? Date.now;
  return async (request) => {
    const secretId = await signTool.read(options.secretId, 'secretId', SCHEME);
    const secretKey = await signTool.read(options.secretKey, 'secretKey', SCHEME);
    const ms = now();
    const timestamp = String(Math.floor(ms / 1000));
    const date = new Date(Math.floor(ms / 1000) * 1000).toISOString().slice(0, 10);
    const { host, rawPath, rawQuery } = signTool.urlParts(request.url);
    const signed: Record<string, string> = {};
    let contentType = signTool.lowerHeaders(request.headers).get('content-type');
    if (contentType === undefined) {
      contentType = 'application/x-www-form-urlencoded';
      signed['Content-Type'] = contentType;
    }
    let payloadHash: string;
    if (request.isStreamBody) {
      payloadHash = signTool.sha256Hex('UNSIGNED-PAYLOAD');
      signed['X-TC-Content-SHA256'] = 'UNSIGNED-PAYLOAD';
    } else {
      payloadHash = signTool.sha256Hex(request.body ?? '');
    }
    const canonicalRequest = [
      request.method,
      rawPath,
      rawQuery,
      `content-type:${contentType.toLowerCase()}\nhost:${host}\n`,
      'content-type;host',
      payloadHash,
    ].join('\n');
    const scope = `${date}/${options.service}/tc3_request`;
    const stringToSign = [ALGORITHM, timestamp, scope, signTool.sha256Hex(canonicalRequest)].join(
      '\n',
    );
    const kDate = signTool.hmac(`TC3${secretKey}`, date);
    const kService = signTool.hmac(kDate, options.service);
    const kSigning = signTool.hmac(kService, 'tc3_request');
    const signature = signTool.toHex(signTool.hmac(kSigning, stringToSign));
    signed['Authorization'] =
      `${ALGORITHM} Credential=${secretId}/${scope}, SignedHeaders=content-type;host, Signature=${signature}`;
    signed['X-TC-Action'] = options.action;
    signed['X-TC-Version'] = options.version;
    signed['X-TC-Timestamp'] = timestamp;
    if (options.region !== undefined && options.region !== '') {
      signed['X-TC-Region'] = options.region;
    }
    if (options.token !== undefined) {
      signed['X-TC-Token'] = await signTool.read(options.token, 'token', SCHEME);
    }
    return signed;
  };
}

import type { RequestSigner } from '@leyyo/http';
import { signTool, type SignerValue } from './sign-tool.ts';

/** Options of `awsSigV4Signer`. */
export interface AwsSigV4SignerOptions {
  /** The access key ID (`AKIA...`, `ASIA...`). */
  readonly accessKeyId: SignerValue;
  /** The secret access key; never logged. */
  readonly secretAccessKey: SignerValue;
  /** The session token of temporary credentials (`X-Amz-Security-Token`). */
  readonly sessionToken?: SignerValue;
  /** The region of the endpoint, e.g. `eu-central-1`. */
  readonly region: string;
  /** The signing name of the service, e.g. `sqs`, `s3`, `execute-api`. */
  readonly service: string;
  /**
   * Sends and signs `x-amz-content-sha256` (the hex SHA-256 of the body); S3 needs it, and it
   * is always sent for a stream body (`UNSIGNED-PAYLOAD`). `true` by default for `s3`.
   */
  readonly shouldSendContentSha256?: boolean;
  /** The clock in milliseconds; `Date.now` by default. */
  readonly now?: () => number;
}

const ALGORITHM = 'AWS4-HMAC-SHA256';
const SCHEME = 'awsSigV4Signer';

/**
 * A `signer` of `HttpClient` for AWS Signature Version 4 in the `Authorization` header: gives
 * `X-Amz-Date`, `X-Amz-Security-Token` when set, `x-amz-content-sha256` when asked (S3), and
 * `Authorization: AWS4-HMAC-SHA256 Credential=.../{date}/{region}/{service}/aws4_request, SignedHeaders=..., Signature=...`.
 * It signs `host` and every header of the request but the hop-by-hop ones (and `User-Agent`),
 * values trimmed; the query is sorted and RFC 3986 encoded. The path is RFC 3986 encoded as sent
 * (so an encoded segment is encoded twice), but for `s3`, whose path is encoded once. A stream
 * body is signed as `UNSIGNED-PAYLOAD`. Dot segments of the path are not resolved.
 * @throws {DeveloperError} `leyyo.http.signers.invalid-options` without a credential, the region
 * or the service.
 * @see https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html
 * @see RFC 3986 2.3
 * @see RFC 2104
 * @see FIPS 180-4
 * @see ISO 8601
 * @see AWS Signature Version 4
 */
export function awsSigV4Signer(options: AwsSigV4SignerOptions): RequestSigner {
  signTool.require(options, ['accessKeyId', 'secretAccessKey', 'region', 'service'], SCHEME);
  const now = options.now ?? Date.now;
  const isS3 = options.service === 's3';
  const shouldSendHash = options.shouldSendContentSha256 ?? isS3;
  return async (request) => {
    const accessKeyId = await signTool.read(options.accessKeyId, 'accessKeyId', SCHEME);
    const secret = await signTool.read(options.secretAccessKey, 'secretAccessKey', SCHEME);
    const { host, rawPath, rawQuery } = signTool.urlParts(request.url);
    const time = signTool.basicTime(now());
    const date = time.slice(0, 8);
    const payloadHash = request.isStreamBody
      ? 'UNSIGNED-PAYLOAD'
      : signTool.sha256Hex(request.body ?? '');
    const added: Record<string, string> = { 'X-Amz-Date': time };
    if (shouldSendHash || request.isStreamBody) {
      added['x-amz-content-sha256'] = payloadHash;
    }
    if (options.sessionToken !== undefined) {
      added['X-Amz-Security-Token'] = await signTool.read(
        options.sessionToken,
        'sessionToken',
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
    const path = rawPath
      .split('/')
      .map((segment) => signTool.encode(isS3 ? signTool.decode(segment) : segment))
      .join('/');
    const canonicalRequest = [
      request.method,
      path,
      signTool.canonicalQuery(rawQuery),
      headers.text,
      headers.names,
      payloadHash,
    ].join('\n');
    const scope = `${date}/${options.region}/${options.service}/aws4_request`;
    const stringToSign = [ALGORITHM, time, scope, signTool.sha256Hex(canonicalRequest)].join('\n');
    const kDate = signTool.hmac(`AWS4${secret}`, date);
    const kRegion = signTool.hmac(kDate, options.region);
    const kService = signTool.hmac(kRegion, options.service);
    const kSigning = signTool.hmac(kService, 'aws4_request');
    const signature = signTool.hmac(kSigning, stringToSign).toString('hex');
    return {
      ...added,
      Authorization: `${ALGORITHM} Credential=${accessKeyId}/${scope}, SignedHeaders=${headers.names}, Signature=${signature}`,
    };
  };
}

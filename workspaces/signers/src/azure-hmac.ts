import { DeveloperError } from '@leyyo/core';
import type { RequestSigner } from '@leyyo/http';
import { signTool, type SignerValue } from './sign-tool.ts';

/** Options of `azureHmacSigner`. */
export interface AzureHmacSignerOptions {
  /** The access key of the resource, base64 as the portal shows it; never logged. */
  readonly accessKey: SignerValue;
  /** The clock in milliseconds; `Date.now` by default. */
  readonly now?: () => number;
}

/** The parts of an Azure Communication Services connection string. */
export interface AzureConnectionString {
  /** The endpoint of the resource, e.g. `https://contoso.communication.azure.com/`. */
  readonly endpoint: string;
  /** The access key, base64. */
  readonly accessKey: string;
}

const SCHEME = 'azureHmacSigner';
const SIGNED_HEADERS = 'x-ms-date;host;x-ms-content-sha256';

/**
 * A `signer` of `HttpClient` for Azure Communication Services (SMS, Email, Identity, ...) with an
 * access key: gives `x-ms-date` (RFC 1123), `x-ms-content-sha256` (the base64 SHA-256 of the
 * body) and `Authorization: HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=...`,
 * the base64 HMAC-SHA256, keyed with the decoded access key, of
 * `{METHOD}\n{path?query}\n{date};{host};{hash}`. The host carries its port when it is not the
 * default one. A stream body cannot be signed.
 * @throws {DeveloperError} `leyyo.http.signers.invalid-options` without `accessKey`.
 * @see https://learn.microsoft.com/en-us/azure/communication-services/tutorials/hmac-header-tutorial
 * @see RFC 2104
 * @see FIPS 180-4
 */
export function azureHmacSigner(options: AzureHmacSignerOptions): RequestSigner {
  signTool.require(options, ['accessKey'], SCHEME);
  const now = options.now ?? Date.now;
  return async (request) => {
    signTool.refuseStream(request.isStreamBody, SCHEME);
    const accessKey = await signTool.read(options.accessKey, 'accessKey', SCHEME);
    const date = new Date(now()).toUTCString();
    const { host, rawPath, rawQuery } = signTool.urlParts(new URL(request.url).href);
    const contentHash = signTool.sha256Base64(request.body ?? '');
    const pathAndQuery = rawQuery === '' ? rawPath : `${rawPath}?${rawQuery}`;
    const stringToSign = `${request.method}\n${pathAndQuery}\n${date};${host};${contentHash}`;
    const signature = signTool
      .hmac(Buffer.from(accessKey, 'base64'), stringToSign)
      .toString('base64');
    return {
      'x-ms-date': date,
      'x-ms-content-sha256': contentHash,
      Authorization: `HMAC-SHA256 SignedHeaders=${SIGNED_HEADERS}&Signature=${signature}`,
    };
  };
}

/**
 * Reads an Azure Communication Services connection string,
 * `endpoint=https://...;accesskey=...` (names in any case, parts in any order).
 * @throws {DeveloperError} `leyyo.http.signers.invalid-connection-string` when the endpoint or
 * the access key is missing; the error names what is missing, never the text.
 * @see https://learn.microsoft.com/en-us/azure/communication-services/concepts/authentication
 */
export function parseAzureConnectionString(text: string): AzureConnectionString {
  const parts = new Map<string, string>();
  for (const part of text.split(';')) {
    const at = part.indexOf('=');
    if (at > 0) {
      parts.set(part.slice(0, at).trim().toLowerCase(), part.slice(at + 1).trim());
    }
  }
  const endpoint = parts.get('endpoint') ?? '';
  const accessKey = parts.get('accesskey') ?? '';
  const missing = [
    ...(/^https?:\/\//i.test(endpoint) ? [] : ['endpoint']),
    ...(accessKey === '' ? ['accesskey'] : []),
  ];
  if (missing.length > 0) {
    throw new DeveloperError(
      'leyyo.http.signers.invalid-connection-string',
      `The connection string has no ${missing.join(' or ')}`,
      {
        missing,
        hint: 'An Azure Communication Services connection string is endpoint=https://<resource>.communication.azure.com/;accesskey=<base64 key>.',
        fix: 'Copy the connection string from the Keys page of the resource in the Azure portal.',
      },
    );
  }
  return { endpoint, accessKey };
}

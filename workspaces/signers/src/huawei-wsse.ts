import type { RequestSigner } from '@leyyo/http';
import { randomUUID } from 'node:crypto';
import { signTool, type SignerValue } from './sign-tool.ts';

/** Options of `huaweiWsseSigner`. */
export interface HuaweiWsseSignerOptions {
  /** The application key (App Key) of the application. */
  readonly appKey: SignerValue;
  /** The application secret (App Secret); never logged. */
  readonly appSecret: SignerValue;
  /** The clock in milliseconds; `Date.now` by default. */
  readonly now?: () => number;
  /** The nonce of a request (letters and digits, 1 to 128); a UUID without dashes by default. */
  readonly nonce?: () => string;
}

const SCHEME = 'huaweiWsseSigner';

/**
 * A `signer` of `HttpClient` for Huawei Cloud Message & SMS (MSGSMS) with an App Key and App
 * Secret (X-WSSE): gives `Authorization: WSSE realm="SDP",profile="UsernameToken",type="Appkey"`
 * and `X-WSSE: UsernameToken Username="...",PasswordDigest="...",Nonce="...",Created="..."`, where
 * `PasswordDigest` is the base64 of the SHA-256 of nonce, created (`YYYY-MM-DDTHH:MM:SSZ`, UTC)
 * and the App Secret. The request itself is not signed, so a stream body is fine.
 * @throws {DeveloperError} `leyyo.http.signers.invalid-options` without `appKey` or `appSecret`.
 * @see https://support.huaweicloud.com/intl/en-us/api-msgsms/sms_05_0046.html
 * @see FIPS 180-4
 * @see ISO 8601
 */
export function huaweiWsseSigner(options: HuaweiWsseSignerOptions): RequestSigner {
  signTool.require(options, ['appKey', 'appSecret'], SCHEME);
  const now = options.now ?? Date.now;
  const nonce = options.nonce ?? ((): string => randomUUID().replace(/-/g, ''));
  return async () => {
    const appKey = await signTool.read(options.appKey, 'appKey', SCHEME);
    const appSecret = await signTool.read(options.appSecret, 'appSecret', SCHEME);
    const created = signTool.isoTime(now());
    const value = nonce();
    const digest = signTool.sha256Base64(`${value}${created}${appSecret}`);
    return {
      Authorization: 'WSSE realm="SDP",profile="UsernameToken",type="Appkey"',
      'X-WSSE': `UsernameToken Username="${appKey}",PasswordDigest="${digest}",Nonce="${value}",Created="${created}"`,
    };
  };
}

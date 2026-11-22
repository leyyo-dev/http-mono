import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { huaweiWsseSigner } from '@leyyo/http-signers';

// Huawei publishes no vector with a known App Secret; the format and the digest follow
// https://support.huaweicloud.com/intl/en-us/api-msgsms/sms_05_0046.html (Nonce and Created of
// its examples) and its Java sample (https://support.huaweicloud.com/intl/en-us/devg-msgsms/sms_04_0002.html):
// base64 of the raw SHA-256 of nonce + created + secret.
describe('huaweiWsseSigner', () => {
  test('[http-t227] gives the WSSE authorization and the X-WSSE token', async () => {
    const signer = huaweiWsseSigner({
      appKey: 'ARBRz4bAXoFgEH7o4Ew308eXc1RA',
      appSecret: () => 'app-secret',
      now: () => Date.parse('2018-02-12T15:30:20Z'),
      nonce: () => '66C92B11FF8A425FB8D4CCFE0ED9ED1F',
    });
    const headers = await signer({
      method: 'POST',
      url: 'https://smsapi.ap-southeast-1.myhuaweicloud.com/sms/batchSendSms/v1',
      headers: {},
      isStreamBody: true,
    });
    const digest = createHash('sha256')
      .update('66C92B11FF8A425FB8D4CCFE0ED9ED1F2018-02-12T15:30:20Zapp-secret')
      .digest('base64');
    assert.deepEqual(headers, {
      Authorization: 'WSSE realm="SDP",profile="UsernameToken",type="Appkey"',
      'X-WSSE': `UsernameToken Username="ARBRz4bAXoFgEH7o4Ew308eXc1RA",PasswordDigest="${digest}",Nonce="66C92B11FF8A425FB8D4CCFE0ED9ED1F",Created="2018-02-12T15:30:20Z"`,
    });
  });

  test('[http-t228] the default nonce is new for every request, letters and digits only', async () => {
    const signer = huaweiWsseSigner({ appKey: 'key', appSecret: 'secret' });
    const request = {
      method: 'POST' as const,
      url: 'https://x.com/',
      headers: {},
      isStreamBody: false,
    };
    const nonceOf = (headers: Readonly<Record<string, string>>): string =>
      /Nonce="([^"]*)"/.exec(headers['X-WSSE'] ?? '')?.[1] ?? '';
    const first = nonceOf(await signer(request));
    const second = nonceOf(await signer(request));
    assert.match(first, /^[0-9a-f]{32}$/);
    assert.notEqual(first, second);
  });
});

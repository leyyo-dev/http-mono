import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { createHmac } from 'node:crypto';
import { huaweiCloudSigner } from '@leyyo/http-signers';

// The worked example of the AK/SK signing (a VPC query):
// https://support.huaweicloud.com/intl/en-us/devg-apisign/api-sign-algorithm-002.html . The page
// gives the canonical request and its hash (b25362e6...) but masks the keys, so [5.1.1] checks
// the signature against the page's own string to sign with a test secret. [5.1.2] uses the same
// example as Huawei published it before the keys were masked (AK QTWAOYTTINDUT2QVKYUC, signature
// 7be66680...); that version is no longer on the page.
const DOC_STRING_TO_SIGN = [
  'SDK-HMAC-SHA256',
  '20191115T033655Z',
  'b25362e603ee30f4f25e7858e8a7160fd36e803bb2dfe206278659d71a9bcd7a',
].join('\n');
const DOC_REQUEST = {
  method: 'GET' as const,
  url: 'https://service.region.example.com/v1/77b6a44cba5143ab91d13ab9a8ff44fd/vpcs?limit=2&marker=13551d6b-755d-4757-b956-536f674975c0',
  headers: { 'Content-Type': 'application/json' },
  isStreamBody: false,
};
const NOW = (): number => Date.parse('2019-11-15T03:36:55Z');

describe('[5.1] huaweiCloudSigner', () => {
  test('[5.1.1] builds the canonical request of the docs (trailing slash, sorted query)', async () => {
    const signer = huaweiCloudSigner({ accessKey: 'AK', secretKey: 'test-sk', now: NOW });
    const headers = await signer(DOC_REQUEST);
    const signature = createHmac('sha256', 'test-sk').update(DOC_STRING_TO_SIGN).digest('hex');
    assert.deepEqual(headers, {
      'X-Sdk-Date': '20191115T033655Z',
      Authorization: `SDK-HMAC-SHA256 Access=AK, SignedHeaders=content-type;host;x-sdk-date, Signature=${signature}`,
    });
  });

  test('[5.1.2] gives the signature of the published example', async () => {
    const signer = huaweiCloudSigner({
      accessKey: 'QTWAOYTTINDUT2QVKYUC',
      secretKey: 'MFyfvK41ba2giqM7Uio6PznpdUKGpownRZlmVmHc',
      now: NOW,
    });
    assert.equal(
      (await signer(DOC_REQUEST))['Authorization'],
      'SDK-HMAC-SHA256 Access=QTWAOYTTINDUT2QVKYUC, SignedHeaders=content-type;host;x-sdk-date, Signature=7be6668032f70418fcc22abc52071e57aff61b84a1d2381bb430d6870f4f6ebe',
    );
  });

  test('[5.1.3] a stream body is UNSIGNED-PAYLOAD; the security token is signed', async () => {
    const signer = huaweiCloudSigner({
      accessKey: 'AK',
      secretKey: 'SK',
      securityToken: 'token',
      now: NOW,
    });
    const headers = await signer({ ...DOC_REQUEST, method: 'PUT', isStreamBody: true });
    assert.equal(headers['X-Sdk-Content-Sha256'], 'UNSIGNED-PAYLOAD');
    assert.equal(headers['X-Security-Token'], 'token');
    assert.match(
      headers['Authorization'] ?? '',
      /SignedHeaders=content-type;host;x-sdk-content-sha256;x-sdk-date;x-security-token,/,
    );
  });
});

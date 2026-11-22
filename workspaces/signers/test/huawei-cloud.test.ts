import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { createHmac } from 'node:crypto';
import { huaweiCloudSigner } from '@leyyo/http-signers';

// The worked example of the AK/SK signing (a VPC query):
// https://support.huaweicloud.com/intl/en-us/devg-apisign/api-sign-algorithm-002.html . The page
// gives the canonical request and its hash (b25362e6...) but masks the keys, so http-t223 checks
// the signature against the page's own string to sign with a test secret. http-t224 and http-t226 use
// signatures made by Huawei's own SDK (`AKSKSigner.sign` of @huaweicloud/huaweicloud-sdk-core
// 3.1.223) for the same requests, keys and time, so they are independent of this code.
const SDK_ACCESS_KEY = 'HWAKEXAMPLE0000000001';
const SDK_SECRET_KEY = 'hwSecretKeyExample0000000000000000000001';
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

describe('huaweiCloudSigner', () => {
  test('[http-t223] builds the canonical request of the docs (trailing slash, sorted query)', async () => {
    const signer = huaweiCloudSigner({ accessKey: 'AK', secretKey: 'test-sk', now: NOW });
    const headers = await signer(DOC_REQUEST);
    const signature = createHmac('sha256', 'test-sk').update(DOC_STRING_TO_SIGN).digest('hex');
    assert.deepEqual(headers, {
      'X-Sdk-Date': '20191115T033655Z',
      Authorization: `SDK-HMAC-SHA256 Access=AK, SignedHeaders=content-type;host;x-sdk-date, Signature=${signature}`,
    });
  });

  test('[http-t224] gives the signature of Huawei SDK for the example of the docs', async () => {
    const signer = huaweiCloudSigner({
      accessKey: SDK_ACCESS_KEY,
      secretKey: SDK_SECRET_KEY,
      now: NOW,
    });
    assert.equal(
      (await signer(DOC_REQUEST))['Authorization'],
      `SDK-HMAC-SHA256 Access=${SDK_ACCESS_KEY}, SignedHeaders=content-type;host;x-sdk-date, Signature=eae7e2fa42cd7b97e3c9acb7602913ad98f88a05fa8d365da6a79081f7734de9`,
    );
  });

  test('[http-t225] a stream body is UNSIGNED-PAYLOAD; the security token is signed', async () => {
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

  test('[http-t226] gives the signature of Huawei SDK for a JSON body and an encoded path', async () => {
    const signer = huaweiCloudSigner({
      accessKey: SDK_ACCESS_KEY,
      secretKey: SDK_SECRET_KEY,
      now: NOW,
    });
    const headers = await signer({
      method: 'POST',
      url: 'https://smsapi.cn-north-4.myhuaweicloud.com/v1/projects/p%201/messages',
      headers: { 'Content-Type': 'application/json' },
      body: new TextEncoder().encode(
        JSON.stringify({ to: '+8613500000000', text: 'Hello, dünya' }),
      ),
      isStreamBody: false,
    });
    assert.equal(
      headers['Authorization'],
      `SDK-HMAC-SHA256 Access=${SDK_ACCESS_KEY}, SignedHeaders=content-type;host;x-sdk-date, Signature=45010893f39c6457556a31cd215aa6aced6d8f1e9a5cc80925cc1e8e486ec696`,
    );
  });
});

import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { createHash, createHmac } from 'node:crypto';
import { tencentCloudSigner } from '@leyyo/http-signers';

// The worked example of Tencent Cloud API 3.0, signature v3 (CVM DescribeInstances):
// https://www.tencentcloud.com/document/api/213/33224 . The page masks the SecretKey, so the
// signature is checked against the page's own StringToSign: the HMAC chain is computed here,
// with a test secret, over that text.
const DOC_STRING_TO_SIGN = [
  'TC3-HMAC-SHA256',
  '1551113065',
  '2019-02-25/cvm/tc3_request',
  '2815843035062fffda5fd6f2a44ea8a34818b0dc46f024b8b3786976a3adda7a',
].join('\n');
const DOC_BODY = '{"Limit": 1, "Filters": [{"Values": ["unnamed"], "Name": "instance-name"}]}';
const SECRET_KEY = 'test-secret-key';

function tc3Signature(stringToSign: string, date: string, service: string): string {
  const hmac = (key: Buffer | string, data: string): Buffer =>
    createHmac('sha256', key).update(data).digest();
  const key = hmac(hmac(hmac(`TC3${SECRET_KEY}`, date), service), 'tc3_request');
  return createHmac('sha256', key).update(stringToSign).digest('hex');
}

describe('tencentCloudSigner', () => {
  test('[http-t229] signs the DescribeInstances example of the docs', async () => {
    const signer = tencentCloudSigner({
      secretId: 'AKIDEXAMPLE',
      secretKey: SECRET_KEY,
      service: 'cvm',
      action: 'DescribeInstances',
      version: '2017-03-12',
      region: 'ap-guangzhou',
      now: () => 1551113065_000,
    });
    const headers = await signer({
      method: 'POST',
      url: 'https://cvm.tencentcloudapi.com/',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json; charset=utf-8' },
      body: new TextEncoder().encode(DOC_BODY),
      isStreamBody: false,
    });
    assert.equal(
      createHash('sha256').update(DOC_BODY).digest('hex'),
      '99d58dfbc6745f6747f36bfca17dee5e6881dc0428a0a36f96199342bc5b4907',
    );
    const signature = tc3Signature(DOC_STRING_TO_SIGN, '2019-02-25', 'cvm');
    assert.deepEqual(headers, {
      Authorization: `TC3-HMAC-SHA256 Credential=AKIDEXAMPLE/2019-02-25/cvm/tc3_request, SignedHeaders=content-type;host, Signature=${signature}`,
      'X-TC-Action': 'DescribeInstances',
      'X-TC-Version': '2017-03-12',
      'X-TC-Timestamp': '1551113065',
      'X-TC-Region': 'ap-guangzhou',
    });
  });

  test('[http-t230] a GET without a content type gets the form type; the token is read per request', async () => {
    let token = 'token-1';
    const signer = tencentCloudSigner({
      secretId: () => 'AKIDEXAMPLE',
      secretKey: () => Promise.resolve(SECRET_KEY),
      service: 'cvm',
      action: 'DescribeInstances',
      version: '2017-03-12',
      token: () => token,
      now: () => 1551113065_000,
    });
    const request = {
      method: 'GET' as const,
      url: 'https://cvm.tencentcloudapi.com/?Limit=1&Offset=0',
      headers: {},
      isStreamBody: false,
    };
    const first = await signer(request);
    token = 'token-2';
    const second = await signer(request);
    assert.equal(first['Content-Type'], 'application/x-www-form-urlencoded');
    assert.equal(first['X-TC-Token'], 'token-1');
    assert.equal(second['X-TC-Token'], 'token-2');
    assert.equal(first['X-TC-Region'], undefined);
    const canonical = [
      'GET',
      '/',
      'Limit=1&Offset=0',
      'content-type:application/x-www-form-urlencoded\nhost:cvm.tencentcloudapi.com\n',
      'content-type;host',
      createHash('sha256').update('').digest('hex'),
    ].join('\n');
    const stringToSign = [
      'TC3-HMAC-SHA256',
      '1551113065',
      '2019-02-25/cvm/tc3_request',
      createHash('sha256').update(canonical).digest('hex'),
    ].join('\n');
    assert.match(
      first['Authorization'] ?? '',
      new RegExp(`Signature=${tc3Signature(stringToSign, '2019-02-25', 'cvm')}$`),
    );
  });

  test('[http-t231] a stream body is signed as UNSIGNED-PAYLOAD', async () => {
    const signer = tencentCloudSigner({
      secretId: 'AKIDEXAMPLE',
      secretKey: SECRET_KEY,
      service: 'cos',
      action: 'Upload',
      version: '2020-01-01',
      now: () => 1551113065_000,
    });
    const headers = await signer({
      method: 'POST',
      url: 'https://cos.tencentcloudapi.com/',
      headers: { 'Content-Type': 'application/octet-stream' },
      isStreamBody: true,
    });
    assert.equal(headers['X-TC-Content-SHA256'], 'UNSIGNED-PAYLOAD');
    const canonical = [
      'POST',
      '/',
      '',
      'content-type:application/octet-stream\nhost:cos.tencentcloudapi.com\n',
      'content-type;host',
      createHash('sha256').update('UNSIGNED-PAYLOAD').digest('hex'),
    ].join('\n');
    const stringToSign = [
      'TC3-HMAC-SHA256',
      '1551113065',
      '2019-02-25/cos/tc3_request',
      createHash('sha256').update(canonical).digest('hex'),
    ].join('\n');
    assert.match(
      headers['Authorization'] ?? '',
      new RegExp(`Signature=${tc3Signature(stringToSign, '2019-02-25', 'cos')}$`),
    );
  });
});

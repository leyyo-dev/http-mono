import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { DeveloperError } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { alibabaCloudSigner } from '@leyyo/http-signers';

// The worked example of signature V3 (ECS RunInstances), with its own AccessKey and expected
// signature: https://www.alibabacloud.com/help/en/sdk/product-overview/v3-request-structure-and-signature
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

const signer = alibabaCloudSigner({
  accessKeyId: 'YourAccessKeyId',
  accessKeySecret: 'YourAccessKeySecret',
  action: 'RunInstances',
  version: '2014-05-26',
  now: () => Date.parse('2023-10-26T10:22:32Z'),
  nonce: () => '3156853299f313e23d1673dc12e1703d',
});

describe('alibabaCloudSigner', () => {
  test('[http-t205] signs the RunInstances example of the docs', async () => {
    const headers = await signer({
      method: 'POST',
      url: 'https://ecs.cn-shanghai.aliyuncs.com/?RegionId=cn-shanghai&ImageId=win2019_1809_x64_dtc_zh-cn_40G_alibase_20230811.vhd',
      headers: { Accept: 'application/json' },
      isStreamBody: false,
    });
    assert.deepEqual(headers, {
      'x-acs-action': 'RunInstances',
      'x-acs-version': '2014-05-26',
      'x-acs-date': '2023-10-26T10:22:32Z',
      'x-acs-signature-nonce': '3156853299f313e23d1673dc12e1703d',
      'x-acs-content-sha256': EMPTY_SHA256,
      Authorization:
        'ACS3-HMAC-SHA256 Credential=YourAccessKeyId,SignedHeaders=host;x-acs-action;x-acs-content-sha256;x-acs-date;x-acs-signature-nonce;x-acs-version,Signature=06563a9e1b43f5dfe96b81484da74bceab24a1d853912eee15083a6f0f3283c0',
    });
  });

  test('[http-t206] signs content-type and the security token; a new nonce per request', async () => {
    let count = 0;
    const tokenSigner = alibabaCloudSigner({
      accessKeyId: 'id',
      accessKeySecret: 'secret',
      action: 'SendSms',
      version: '2017-05-25',
      securityToken: () => 'sts-token',
      nonce: () => `nonce-${String(++count)}`,
    });
    const request = {
      method: 'POST' as const,
      url: 'https://dysmsapi.aliyuncs.com/',
      headers: { 'Content-Type': 'application/json' },
      body: new TextEncoder().encode('{}'),
      isStreamBody: false,
    };
    const first = await tokenSigner(request);
    const second = await tokenSigner(request);
    assert.equal(first['x-acs-security-token'], 'sts-token');
    assert.equal(first['x-acs-signature-nonce'], 'nonce-1');
    assert.equal(second['x-acs-signature-nonce'], 'nonce-2');
    assert.match(
      first['Authorization'] ?? '',
      /SignedHeaders=content-type;host;x-acs-action;x-acs-content-sha256;x-acs-date;x-acs-security-token;x-acs-signature-nonce;x-acs-version,/,
    );
  });

  test('[http-t207] a stream body is a developer error', async () => {
    const error = await testTool.rejectionOf(() =>
      signer({ method: 'POST', url: 'https://ecs.aliyuncs.com/', headers: {}, isStreamBody: true }),
    );
    assert.ok(error instanceof DeveloperError);
    assert.equal(error.code, 'leyyo.http.signers.stream-body');
  });
});

import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { DeveloperError, provider } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { HttpClient, type RequestSigner } from '@leyyo/http';
import { FakeHttpClientProvider } from '@leyyo/http/testing';
import {
  alibabaCloudSigner,
  awsSigV4Signer,
  azureHmacSigner,
  huaweiCloudSigner,
  huaweiWsseSigner,
  tencentCloudSigner,
} from '@leyyo/http-signers';

afterEach(() => {
  provider.$testClear('http-client');
});

describe('every signer', () => {
  test('[http-t219] a missing credential is a developer error naming the option, not a value', () => {
    const error = testTool.errorOf(() =>
      awsSigV4Signer({
        accessKeyId: 'AKID',
        secretAccessKey: '',
        region: 'eu-west-1',
        service: 'sqs',
      }),
    );
    assert.ok(error instanceof DeveloperError);
    assert.equal(error.code, 'leyyo.http.signers.invalid-options');
    assert.deepEqual(error.params['missing'], ['secretAccessKey']);
  });

  test('[http-t220] a credential function that gives nothing is a developer error without the value', async () => {
    const signers: RequestSigner[] = [
      tencentCloudSigner({
        secretId: 'id',
        secretKey: () => '',
        service: 's',
        action: 'a',
        version: 'v',
      }),
      azureHmacSigner({ accessKey: () => '' }),
      alibabaCloudSigner({
        accessKeyId: 'id',
        accessKeySecret: () => '',
        action: 'a',
        version: 'v',
      }),
      huaweiCloudSigner({ accessKey: 'ak', secretKey: () => '' }),
      huaweiWsseSigner({ appKey: 'key', appSecret: () => '' }),
      awsSigV4Signer({ accessKeyId: 'id', secretAccessKey: () => '', region: 'r', service: 's' }),
    ];
    for (const signer of signers) {
      const error = await testTool.rejectionOf(() =>
        signer({ method: 'GET', url: 'https://x.com/', headers: {}, isStreamBody: false }),
      );
      assert.ok(error instanceof DeveloperError);
      assert.equal(error.code, 'leyyo.http.signers.empty-credential');
    }
  });

  test('[http-t221] a rotated secret is read on the next request', async () => {
    let secret = 'pw==';
    const signer = azureHmacSigner({ accessKey: () => secret, now: () => 0 });
    const request = {
      method: 'GET' as const,
      url: 'https://x.com/',
      headers: {},
      isStreamBody: false,
    };
    const first = (await signer(request))['Authorization'];
    secret = 'cHc=';
    const second = (await signer(request))['Authorization'];
    assert.notEqual(first, second);
  });

  test('[http-t222] HttpClient sends the headers of a signer', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({
      baseUrl: 'https://cvm.tencentcloudapi.com',
      shouldSendCorrelationId: false,
      signer: tencentCloudSigner({
        secretId: 'AKIDEXAMPLE',
        secretKey: 'secret',
        service: 'cvm',
        action: 'DescribeInstances',
        version: '2017-03-12',
        region: 'ap-guangzhou',
      }),
    });
    await client.post('/', { Limit: 1 });
    const sent = fake.sent[0]?.headers ?? {};
    assert.match(sent['Authorization'] ?? '', /^TC3-HMAC-SHA256 Credential=AKIDEXAMPLE\//);
    assert.equal(sent['X-TC-Action'], 'DescribeInstances');
    assert.match(sent['X-TC-Timestamp'] ?? '', /^\d+$/);
  });
});

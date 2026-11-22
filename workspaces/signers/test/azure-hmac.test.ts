import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { DeveloperError } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { azureHmacSigner, parseAzureConnectionString } from '@leyyo/http-signers';

// Microsoft publishes no worked example on the HMAC page
// (https://learn.microsoft.com/en-us/azure/communication-services/tutorials/hmac-header-tutorial),
// so these are the vectors of its own SDK: azure-sdk-for-js,
// sdk/communication/communication-common/test/public/communicationKeyCredentialPolicy.spec.ts
// (key "pw==", time 2022-04-13T18:09:12.451Z, GET without a body).
const signer = azureHmacSigner({
  accessKey: 'pw==',
  now: () => Date.parse('2022-04-13T18:09:12.451Z'),
});

async function sign(url: string): Promise<Readonly<Record<string, string>>> {
  return signer({ method: 'GET', url, headers: {}, isStreamBody: false });
}

describe('azureHmacSigner', () => {
  test('[http-t214] signs a path with a query as the SDK does', async () => {
    const headers = await sign('https://example.com/testPath?testQuery=test');
    assert.equal(headers['x-ms-date'], 'Wed, 13 Apr 2022 18:09:12 GMT');
    assert.equal(headers['x-ms-content-sha256'], '47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=');
    assert.equal(
      headers['Authorization'],
      'HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=DGdgwggJWnQyc6EHjR/Vbqg1ES64KpD6U2XwTDDj3tU=',
    );
  });

  test('[http-t215] signs a path without a query and a host with its port', async () => {
    assert.equal(
      (await sign('https://example.com/testPath'))['Authorization'],
      'HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=+6tWkg3lNKVjQHHmxkdGQcJjUgzclsWTMebnuCz1ngU=',
    );
    assert.equal(
      (await sign('https://example.com:8080/testPath'))['Authorization'],
      'HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=zFAbbRWjUmDbcK/DT3cYgnwMyh+kXJxBpC3qlxnPCh0=',
    );
  });

  test('[http-t216] a stream body is a developer error', async () => {
    const error = await testTool.rejectionOf(
      Promise.resolve(
        signer({ method: 'POST', url: 'https://example.com/', headers: {}, isStreamBody: true }),
      ),
    );
    assert.ok(error instanceof DeveloperError);
    assert.equal(error.code, 'leyyo.http.signers.stream-body');
  });
});

describe('parseAzureConnectionString', () => {
  test('[http-t217] reads the endpoint and the access key in any case and order', () => {
    assert.deepEqual(
      parseAzureConnectionString(
        'accesskey=secret==;Endpoint=https://contoso.communicationservices.azure.com:443/',
      ),
      { endpoint: 'https://contoso.communicationservices.azure.com:443/', accessKey: 'secret==' },
    );
  });

  test('[http-t218] a broken string is a developer error that does not carry the text', () => {
    const error = testTool.errorOf(() => parseAzureConnectionString('accesskey=top-secret'));
    assert.ok(error instanceof DeveloperError);
    assert.equal(error.code, 'leyyo.http.signers.invalid-connection-string');
    assert.deepEqual(error.params['missing'], ['endpoint']);
    assert.equal(JSON.stringify(error.params).includes('top-secret'), false);
    assert.equal(error.message.includes('top-secret'), false);
  });
});

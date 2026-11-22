import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import type { SignableRequest } from '@leyyo/http';
import { awsSigV4Signer, type AwsSigV4SignerOptions } from '@leyyo/http-signers';

// The AWS Signature Version 4 test suite (header signing), as kept by AWS in
// https://github.com/awslabs/aws-c-auth/tree/main/tests/aws-signing-test-suite/v4 : each case
// gives the request, the credentials (AKIDEXAMPLE), the time 2015-08-30T12:36:00Z and the signed
// request.
const CREDENTIALS = {
  accessKeyId: 'AKIDEXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
  region: 'us-east-1',
  service: 'service',
  now: () => Date.parse('2015-08-30T12:36:00Z'),
};
const SCOPE = 'AKIDEXAMPLE/20150830/us-east-1/service/aws4_request';

async function authorizationOf(
  request: Partial<SignableRequest> & { url: string },
  options: Partial<AwsSigV4SignerOptions> = {},
): Promise<Readonly<Record<string, string>>> {
  const signer = awsSigV4Signer({ ...CREDENTIALS, ...options });
  return signer({ method: 'GET', headers: {}, isStreamBody: false, ...request });
}

describe('awsSigV4Signer', () => {
  test('[http-t208] get-vanilla', async () => {
    assert.deepEqual(await authorizationOf({ url: 'https://example.amazonaws.com/' }), {
      'X-Amz-Date': '20150830T123600Z',
      Authorization: `AWS4-HMAC-SHA256 Credential=${SCOPE}, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31`,
    });
  });

  test('[http-t209] get-vanilla-query-order-key-case, get-vanilla-query-unreserved, post-vanilla-query', async () => {
    const unreserved = '-._~0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
    const cases: [Partial<SignableRequest> & { url: string }, string][] = [
      [
        { url: 'https://example.amazonaws.com/?Param2=value2&Param1=value1' },
        'b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500',
      ],
      [
        { url: `https://example.amazonaws.com/?${unreserved}=${unreserved}` },
        '9c3e54bfcdf0b19771a7f523ee5669cdf59bc7cc0884027167c21bb143a40197',
      ],
      [
        { method: 'POST', url: 'https://example.amazonaws.com/?Param1=value1' },
        '28038455d6de14eafc1f9222cf5aa6f1a96197d7deb8263271d420d138af7f11',
      ],
    ];
    for (const [request, signature] of cases) {
      assert.match(
        (await authorizationOf(request))['Authorization'] ?? '',
        new RegExp(`Signature=${signature}$`),
      );
    }
  });

  test('[http-t210] get-utf8 and get-space-normalized: the path is encoded', async () => {
    assert.match(
      (await authorizationOf({ url: 'https://example.amazonaws.com/ሴ' }))['Authorization'] ?? '',
      /Signature=8318018e0b0f223aa2bbf98705b62bb787dc9c0e678f255a891fd03141be5d85$/,
    );
    assert.match(
      (await authorizationOf({ url: 'https://example.amazonaws.com/example space/' }))[
        'Authorization'
      ] ?? '',
      /Signature=652487583200325589f1fba4c7e578f72c47cb61beeca81406b39ddec1366741$/,
    );
  });

  test('[http-t211] get-vanilla-with-session-token', async () => {
    const headers = await authorizationOf(
      { url: 'https://example.amazonaws.com/' },
      { sessionToken: () => '6e86291e8372ff2a2260956d9b8aae1d763fbf315fa00fa31553b73ebf194267' },
    );
    assert.equal(
      headers['X-Amz-Security-Token'],
      '6e86291e8372ff2a2260956d9b8aae1d763fbf315fa00fa31553b73ebf194267',
    );
    assert.equal(
      headers['Authorization'],
      `AWS4-HMAC-SHA256 Credential=${SCOPE}, SignedHeaders=host;x-amz-date;x-amz-security-token, Signature=07ec1639c89043aa0e3e2de82b96708f198cceab042d4a97044c66dd9f74e7f8`,
    );
  });

  test('[http-t212] post-x-www-form-urlencoded, with the signed body hash', async () => {
    const headers = await authorizationOf(
      {
        method: 'POST',
        url: 'https://example.amazonaws.com/',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': '13' },
        body: new TextEncoder().encode('Param1=value1'),
      },
      { shouldSendContentSha256: true },
    );
    assert.equal(
      headers['x-amz-content-sha256'],
      '9095672bbd1f56dfc5b65f3e153adc8731a4a654192329106275f4c7b24d0b6e',
    );
    assert.equal(
      headers['Authorization'],
      `AWS4-HMAC-SHA256 Credential=${SCOPE}, SignedHeaders=content-length;content-type;host;x-amz-content-sha256;x-amz-date, Signature=d3875051da38690788ef43de4db0d8f280229d82040bfac253562e56c3f20e0b`,
    );
  });

  test('[http-t213] a stream body is UNSIGNED-PAYLOAD; User-Agent is not signed', async () => {
    const headers = await authorizationOf(
      {
        method: 'PUT',
        url: 'https://bucket.s3.amazonaws.com/a%20b.txt',
        headers: { 'User-Agent': 'leyyo' },
        isStreamBody: true,
      },
      { service: 's3' },
    );
    assert.equal(headers['x-amz-content-sha256'], 'UNSIGNED-PAYLOAD');
    assert.match(
      headers['Authorization'] ?? '',
      /SignedHeaders=host;x-amz-content-sha256;x-amz-date,/,
    );
  });
});

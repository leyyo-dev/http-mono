import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import type { LookupAddress } from 'node:dns';
import { DeveloperError, provider } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  addressGuard,
  HttpClient,
  HttpClientAddressRefusedError,
  HttpClientInsecureAddressError,
} from '@leyyo/http';
import { FakeHttpClientProvider } from '@leyyo/http/testing';

afterEach(() => {
  provider.$testClear('http-client');
});

/** What the guard's lookup answers for a host: its addresses, or its error. */
function resolve(
  host: string,
  allowHosts?: readonly string[],
): Promise<{ error: Error | null; addresses: LookupAddress[] }> {
  const lookup = addressGuard.lookupOf(allowHosts === undefined ? {} : { allowHosts });
  return new Promise((done) => {
    lookup(host, { all: true }, (error, addresses) => {
      done({ error, addresses: Array.isArray(addresses) ? addresses : [] });
    });
  });
}

describe('addressGuard', () => {
  test('[http-t262] isPublic is true for public addresses and false for every range that is not', () => {
    for (const address of ['8.8.8.8', '1.1.1.1', '93.184.215.14', '2606:4700:4700::1111']) {
      assert.equal(addressGuard.isPublic(address), true, address);
    }
    const refused = [
      '0.0.0.0',
      '10.1.2.3',
      '100.64.0.1',
      '127.0.0.1',
      '127.255.255.254',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.255.255',
      '192.0.0.8',
      '192.0.2.1',
      '192.168.1.1',
      '198.18.0.1',
      '198.51.100.7',
      '203.0.113.9',
      '224.0.0.1',
      '255.255.255.255',
      '::',
      '::1',
      '::ffff:127.0.0.1',
      '::ffff:8.8.8.8',
      '64:ff9b::a00:1',
      '2001:db8::1',
      '2002:a00:1::1',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      'ff02::1',
      'not-an-ip',
      '',
    ];
    for (const address of refused) {
      assert.equal(addressGuard.isPublic(address), false, address);
    }
  });

  test('[http-t275] the IPv6 forms that carry an IPv4, the rest of ::/8 and site-local are refused; IPv4 stays public', () => {
    for (const address of [
      '::127.0.0.1',
      '::a00:1',
      '::8.8.8.8',
      '::ffff:0:a00:1',
      '::ffff:0:808:808',
      '::2',
      '0:0:0:0:0:ffff:7f00:1',
      'fec0::1',
      'fefe::1',
    ]) {
      assert.equal(addressGuard.isPublic(address), false, address);
    }
    for (const address of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '2a00:1450:4001::1']) {
      assert.equal(addressGuard.isPublic(address), true, address);
    }
  });

  test('[http-t263] checkUrl refuses an IP of a URL that is not public, leaves host names to the lookup and lets allowHosts through', () => {
    for (const [url, host, address] of [
      ['http://127.0.0.1:8080/hook', '127.0.0.1', '127.0.0.1'],
      ['https://[::1]/hook', '[::1]', '::1'],
      ['https://169.254.169.254/latest/meta-data', '169.254.169.254', '169.254.169.254'],
      ['https://10.0.0.5/x', '10.0.0.5', '10.0.0.5'],
    ] as const) {
      const error = testTool.errorOf(() => {
        addressGuard.checkUrl(url, {});
      });
      assert.ok(error instanceof HttpClientAddressRefusedError, url);
      assert.equal(error.params['host'], host);
      assert.equal(error.params['address'], address);
    }
    addressGuard.checkUrl('https://8.8.8.8/hook', {});
    addressGuard.checkUrl('http://localhost:8080/hook', {});
    addressGuard.checkUrl('http://127.0.0.1:8080/hook', { allowHosts: ['127.0.0.1'] });
  });

  test('[http-t264] lookupOf refuses a host that resolves to a loopback address, resolves an allowed one and is kept per options', async () => {
    const refused = await resolve('localhost');
    assert.ok(refused.error instanceof HttpClientAddressRefusedError);
    assert.equal(refused.error.params['host'], 'localhost');
    const allowed = await resolve('LOCALHOST', ['localhost']);
    assert.equal(allowed.error, null);
    assert.ok(allowed.addresses.length > 0);
    const single = await new Promise<string>((done) => {
      addressGuard.lookupOf({ allowHosts: ['localhost'] })('localhost', {}, (_e, address) => {
        done(typeof address === 'string' ? address : '');
      });
    });
    assert.match(single, /^(127\.0\.0\.1|::1)$/);
    assert.equal(addressGuard.lookupOf({}), addressGuard.lookupOf({ allowHosts: [] }));
    assert.equal(
      addressGuard.lookupOf({ allowHosts: ['a', 'B'] }),
      addressGuard.lookupOf({ allowHosts: ['b', 'A'] }),
    );
    const missing = await resolve('no-such-host.invalid');
    assert.ok(missing.error !== null && !(missing.error instanceof HttpClientAddressRefusedError));
  });

  test('[http-t273] allowHosts names an IPv6 literal with or without its brackets', async () => {
    for (const allowHosts of [['::1'], ['[::1]'], ['[::1]'.toUpperCase()]]) {
      addressGuard.checkUrl('http://[::1]:8080/hook', { allowHosts });
    }
    const error = testTool.errorOf(() => {
      addressGuard.checkUrl('http://[::1]:8080/hook', { allowHosts: ['127.0.0.1'] });
    });
    assert.ok(error instanceof HttpClientAddressRefusedError);
    assert.equal(error.message, '[::1] is not a public address (::1)');
    const allowed = await resolve('LocalHost', ['localhost']);
    assert.equal(allowed.error, null);
  });

  test('[http-t265] a client with addressGuard hands it to the provider, refuses a private IP and never tries it again', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 1000 }).attach();
    await new HttpClient({ baseUrl: 'https://8.8.8.8/hooks', addressGuard: true }).get('/a');
    await new HttpClient({
      baseUrl: 'https://8.8.8.8/hooks',
      addressGuard: { allowHosts: ['hooks.local'] },
    }).get('/b');
    await new HttpClient({ baseUrl: 'https://8.8.8.8/hooks', addressGuard: false }).get('/c');
    assert.deepEqual(
      fake.sent.map((r) => r.addressGuard),
      [{}, { allowHosts: ['hooks.local'] }, undefined],
    );
    fake.sent.length = 0;
    const client = new HttpClient({
      baseUrl: 'https://192.168.1.10/hooks',
      addressGuard: true,
      retry: { times: 3 },
    });
    const error = await testTool.rejectionOf(client.get('/d'));
    assert.ok(error instanceof HttpClientAddressRefusedError);
    assert.equal(fake.sent.length, 1);
  });

  test('[http-t314] a user link over plain http is refused as the guard refuses an address, not as a developer error', () => {
    FakeHttpClientProvider.create().client({ timeoutMs: 1000 }).attach();
    const refused = testTool.errorOf(
      () => new HttpClient({ baseUrl: 'http://example.com/feed', addressGuard: true }),
    );
    assert.ok(refused instanceof HttpClientInsecureAddressError);
    testMatch.like(refused.params, { host: 'example.com' });
    const unguarded = testTool.errorOf(
      () => new HttpClient({ baseUrl: 'http://example.com/feed' }),
    );
    assert.ok(unguarded instanceof DeveloperError);
    assert.ok(new HttpClient({ baseUrl: 'https://example.com/feed', addressGuard: true }));
  });
});

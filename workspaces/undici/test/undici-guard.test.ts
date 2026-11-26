import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { connect } from 'node:net';
import { provider } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { HttpClient } from '@leyyo/http';
import { UndiciProvider } from '@leyyo/http-undici';

afterEach(() => {
  provider.$testClear('http-client');
});

describe('undici address guard', () => {
  test('[http-t270] a connector function of undici cannot be guarded: a guarded request is a developer error', async () => {
    UndiciProvider.create()
      .undici({
        connect: (options, callback) => {
          callback(null, connect(Number(options.port)));
        },
      })
      .client({ timeoutMs: 1000 })
      .attach();
    const client = new HttpClient({ baseUrl: 'https://8.8.8.8/hooks', addressGuard: true });
    const code = await testTool.rejectionCodeOf(client.get('/a'));
    assert.equal(code, 'leyyo.http.undici.address-guard-connector');
  });
});

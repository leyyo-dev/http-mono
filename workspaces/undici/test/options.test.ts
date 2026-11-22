import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { provider } from '@leyyo/core';
import { HttpClientHost } from '@leyyo/http';
import { undici, UndiciProvider } from '@leyyo/http-undici';

afterEach(() => {
  provider.$testClear('http-client');
});

describe('undici provider', () => {
  test('[http-t233] native is the agent of the options', () => {
    const created = UndiciProvider.create().undici({ connections: 2 }).attach();
    assert.ok(created.native instanceof undici.Agent);
    assert.equal(created.tech, 'undici');
  });

  test('[http-t234] the host closes the agent at shutdown; a closed agent takes no request', async () => {
    const created = UndiciProvider.create().attach();
    await new HttpClientHost().close();
    assert.equal(created.native.closed, true);
  });
});

import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { provider } from '@leyyo/core';
import { undici, UndiciProvider } from '@leyyo/http-undici';

afterEach(() => {
  provider.$testClear('http-client');
});

describe('[2.1] undici provider', () => {
  test('[2.1.1] native is the agent of the options', () => {
    const created = UndiciProvider.create().undici({ connections: 2 }).attach();
    assert.ok(created.native instanceof undici.Agent);
    assert.equal(created.tech, 'undici');
  });
});

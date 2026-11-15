import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { logger, provider } from '@leyyo/core';
import { FetchProvider } from '@leyyo/http-fetch';

afterEach(() => {
  provider.$testClear('http-client');
  logger.$testReset();
});

describe('[2.1] fetch provider', () => {
  test('[2.1.1] options Leyyo sets are ignored with a warning; native is fetch', () => {
    const lines = logger.$testCapture();
    const created = FetchProvider.create().fetch({ method: 'PUT', redirect: 'manual' }).attach();
    assert.equal(typeof created.native, 'function');
    assert.equal(created.tech, 'fetch');
    assert.equal(
      lines.some((line) => line.message.includes('ignored')),
      true,
    );
  });
});

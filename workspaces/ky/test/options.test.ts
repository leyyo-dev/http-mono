import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { logger, provider } from '@leyyo/core';
import { ky, KyProvider } from '@leyyo/http-ky';

afterEach(() => {
  provider.$testClear('http-client');
  logger.$testReset();
});

describe('[2.1] ky provider', () => {
  test('[2.1.1] options Leyyo sets are ignored with a warning', () => {
    const lines = logger.$testCapture();
    const created = KyProvider.create().ky({ retry: 5, redirect: 'manual' }).attach();
    assert.equal(typeof created.native.get, 'function');
    assert.equal(
      lines.some((line) => line.message.includes('ignored')),
      true,
    );
  });

  test('[2.1.2] re-exports ky', () => {
    assert.equal(typeof ky.create, 'function');
  });
});

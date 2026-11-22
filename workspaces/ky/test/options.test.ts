import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { logger, provider } from '@leyyo/core';
import { ky, KyProvider } from '@leyyo/http-ky';

afterEach(() => {
  provider.$testClear('http-client');
  logger.$testReset();
});

describe('ky provider', () => {
  test('[http-t203] options Leyyo sets are ignored with a warning', () => {
    const lines = logger.$testCapture();
    const created = KyProvider.create().ky({ retry: 5, redirect: 'manual' }).attach();
    assert.equal(typeof created.native.get, 'function');
    assert.equal(
      lines.some((line) => line.message.includes('ignored')),
      true,
    );
  });

  test('[http-t204] re-exports ky', () => {
    assert.equal(typeof ky.create, 'function');
  });
});

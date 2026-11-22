import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { logger, provider } from '@leyyo/core';
import { got, GotProvider } from '@leyyo/http-got';

afterEach(() => {
  provider.$testClear('http-client');
  logger.$testReset();
});

describe('got provider', () => {
  test('[http-t201] options Leyyo sets are ignored with a warning; the rest reach got', () => {
    const lines = logger.$testCapture();
    const created = GotProvider.create()
      .got({ retry: { limit: 5 }, followRedirect: true, http2: true })
      .attach();
    assert.equal(created.native.defaults.options.http2, true);
    assert.notEqual(created.native.defaults.options.retry.limit, 5);
    assert.equal(
      lines.some((line) => line.message.includes('ignored')),
      true,
    );
  });

  test('[http-t202] re-exports got', () => {
    assert.equal(typeof got.extend, 'function');
  });
});

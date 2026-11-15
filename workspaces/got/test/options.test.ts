import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { logger, provider } from '@leyyo/core';
import { got, GotProvider } from '@leyyo/http-got';

afterEach(() => {
  provider.$testClear('http-client');
  logger.$testReset();
});

describe('[2.1] got provider', () => {
  test('[2.1.1] options Leyyo sets are ignored with a warning; the rest reach got', () => {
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

  test('[2.1.2] re-exports got', () => {
    assert.equal(typeof got.extend, 'function');
  });
});

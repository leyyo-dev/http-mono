import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { logger, provider } from '@leyyo/core';
import { AxiosProvider, axios } from '@leyyo/http-axios';

afterEach(() => {
  provider.$testClear('http-client');
  logger.$testReset();
});

describe('[2.1] axios provider', () => {
  test('[2.1.1] options Leyyo sets are ignored with a warning; the rest reach axios', () => {
    const lines = logger.$testCapture();
    const created = AxiosProvider.create()
      .axios({ timeout: 5, maxRedirects: 5, maxContentLength: 1000 })
      .attach();
    assert.notEqual(created.native.defaults.timeout, 5);
    assert.notEqual(created.native.defaults.maxRedirects, 5);
    assert.equal(created.native.defaults.maxContentLength, 1000);
    assert.equal(
      lines.some((line) => line.message.includes('ignored')),
      true,
    );
  });

  test('[2.1.2] re-exports axios', () => {
    assert.equal(typeof axios.create, 'function');
  });
});

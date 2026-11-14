import { afterEach, describe, expect, it } from 'vitest';
import { logger, provider } from '@leyyo/core';
import { got, GotProvider } from '@leyyo/http-got';

afterEach(() => {
  provider.$testClear('http-client');
  logger.$testReset();
});

describe('[2.1] got provider', () => {
  it('[2.1.1] options Leyyo sets are ignored with a warning; the rest reach got', () => {
    const lines = logger.$testCapture();
    const created = GotProvider.create()
      .got({ retry: { limit: 5 }, followRedirect: true, http2: true })
      .attach();
    expect(created.native.defaults.options.http2).toBe(true);
    expect(created.native.defaults.options.retry.limit).not.toBe(5);
    expect(lines.some((line) => line.message.includes('ignored'))).toBe(true);
  });

  it('[2.1.2] re-exports got', () => {
    expect(typeof got.extend).toBe('function');
  });
});

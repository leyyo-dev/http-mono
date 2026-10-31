import { afterEach, describe, expect, it } from 'vitest';
import { logger, provider } from '@leyyo/core';
import { AxiosProvider, axios } from '@leyyo/http-axios';

afterEach(() => {
  provider.$testClear('http-client');
  logger.$testReset();
});

describe('[2.1] axios provider', () => {
  it('[2.1.1] options Leyyo sets are ignored with a warning; the rest reach axios', () => {
    const lines = logger.$testCapture();
    const created = AxiosProvider.create().axios({ timeout: 5, maxRedirects: 0 }).attach();
    expect(created.native.defaults.timeout).not.toBe(5);
    expect(created.native.defaults.maxRedirects).toBe(0);
    expect(lines.some((line) => line.message.includes('ignored'))).toBe(true);
  });

  it('[2.1.2] re-exports axios', () => {
    expect(typeof axios.create).toBe('function');
  });
});

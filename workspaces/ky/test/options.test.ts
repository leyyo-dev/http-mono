import { afterEach, describe, expect, it } from 'vitest';
import { logger, provider } from '@leyyo/core';
import { ky, KyProvider } from '@leyyo/http-ky';

afterEach(() => {
  provider.$testClear('http-client');
  logger.$testReset();
});

describe('[2.1] ky provider', () => {
  it('[2.1.1] options Leyyo sets are ignored with a warning', () => {
    const lines = logger.$testCapture();
    const created = KyProvider.create().ky({ retry: 5, redirect: 'manual' }).attach();
    expect(typeof created.native.get).toBe('function');
    expect(lines.some((line) => line.message.includes('ignored'))).toBe(true);
  });

  it('[2.1.2] re-exports ky', () => {
    expect(typeof ky.create).toBe('function');
  });
});

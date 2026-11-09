import { afterEach, describe, expect, it } from 'vitest';
import { logger, provider } from '@leyyo/core';
import { FetchProvider } from '@leyyo/http-fetch';

afterEach(() => {
  provider.$testClear('http-client');
  logger.$testReset();
});

describe('[2.1] fetch provider', () => {
  it('[2.1.1] options Leyyo sets are ignored with a warning; native is fetch', () => {
    const lines = logger.$testCapture();
    const created = FetchProvider.create().fetch({ method: 'PUT', redirect: 'manual' }).attach();
    expect(typeof created.native).toBe('function');
    expect(created.tech).toBe('fetch');
    expect(lines.some((line) => line.message.includes('ignored'))).toBe(true);
  });
});

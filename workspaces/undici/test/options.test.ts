import { afterEach, describe, expect, it } from 'vitest';
import { provider } from '@leyyo/core';
import { undici, UndiciProvider } from '@leyyo/http-undici';

afterEach(() => {
  provider.$testClear('http-client');
});

describe('[2.1] undici provider', () => {
  it('[2.1.1] native is the agent of the options', () => {
    const created = UndiciProvider.create().undici({ connections: 2 }).attach();
    expect(created.native).toBeInstanceOf(undici.Agent);
    expect(created.tech).toBe('undici');
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import { provider } from '@leyyo/core';
import { superagent, SuperagentProvider } from '@leyyo/http-superagent';

afterEach(() => {
  provider.$testClear('http-client');
});

describe('[2.1] superagent provider', () => {
  it('[2.1.1] native is the agent of the setup, a new one by default', () => {
    const agent = superagent.agent().redirects(0);
    expect(SuperagentProvider.create().agent(agent).attach().native).toBe(agent);
    provider.$testClear('http-client');
    expect(typeof SuperagentProvider.create().attach().native.get).toBe('function');
  });
});

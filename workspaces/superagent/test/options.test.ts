import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { provider } from '@leyyo/core';
import { superagent, SuperagentProvider } from '@leyyo/http-superagent';

afterEach(() => {
  provider.$testClear('http-client');
});

describe('[2.1] superagent provider', () => {
  test('[2.1.1] native is the agent of the setup, a new one by default', () => {
    const agent = superagent.agent().redirects(0);
    assert.equal(SuperagentProvider.create().agent(agent).attach().native, agent);
    provider.$testClear('http-client');
    assert.equal(typeof SuperagentProvider.create().attach().native.get, 'function');
  });
});

import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { provider } from '@leyyo/core';
import { superagent, SuperagentProvider } from '@leyyo/http-superagent';

afterEach(() => {
  provider.$testClear('http-client');
});

describe('superagent provider', () => {
  test('[http-t232] native is the agent of the setup, a new one by default', () => {
    const agent = superagent.agent().redirects(0);
    assert.equal(SuperagentProvider.create().agent(agent).attach().native, agent);
    provider.$testClear('http-client');
    assert.equal(typeof SuperagentProvider.create().attach().native.get, 'function');
  });
});

import { test } from 'vitest';
import { strict as assert } from 'node:assert';
import { asl, callDeadline } from '@leyyo/core';

// Alone in its file: nothing else may load `@leyyo/http` before the call does.
test('[http-t370] a token request has no deadline of the call that loaded the module first', async () => {
  const { oidcClientCredentials } = await asl.$test({}, () => {
    callDeadline.set(1);
    return import('@leyyo/http');
  });
  const { FakeHttpClientProvider } = await import('@leyyo/http/testing');
  await new Promise((resolve) => setTimeout(resolve, 5));
  const fake = FakeHttpClientProvider.create().client({ timeoutMs: 1000 }).attach();
  fake.answer = () => FakeHttpClientProvider.reply(200, { access_token: 't1', expires_in: 300 });
  const tokenOf = oidcClientCredentials({
    tokenUrl: 'https://idp.example/token',
    clientId: 'stock',
    clientSecret: 's',
  });
  assert.equal(await tokenOf(), 't1');
});

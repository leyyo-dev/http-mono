import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testResets } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { HttpClient, httpClients } from '@leyyo/http';

afterEach(async () => {
  await testResets.$testRun();
});

describe('httpClients', () => {
  test('[http-t117] keeps the attached clients by name; get, find and list', () => {
    const panel = new HttpClient({ name: 'panel', baseUrl: 'https://panel.local' }).attach();
    const main = new HttpClient({ baseUrl: 'https://main.local' }).attach();
    assert.equal(httpClients.get('panel'), panel);
    assert.equal(httpClients.find('main'), main);
    assert.equal(httpClients.find('other'), undefined);
    testMatch.same(httpClients.list(), [panel, main]);
  });

  test('[http-t118] a missing name and a taken one are developer errors; attaching again is no change', () => {
    const panel = new HttpClient({ name: 'panel', baseUrl: 'https://panel.local' }).attach();
    assert.equal(panel.attach(), panel);
    assert.equal(
      testTool.codeOf(() => httpClients.get('nowhere')),
      'leyyo.http.client.unknown',
    );
    assert.equal(
      testTool.codeOf(() =>
        new HttpClient({ name: 'panel', baseUrl: 'https://other.local' }).attach(),
      ),
      'leyyo.http.client.name-taken',
    );
  });

  test('[http-t119] clients that are not attached stay out; the reset forgets the attached ones', async () => {
    new HttpClient({ name: 'loose', baseUrl: 'https://loose.local' });
    new HttpClient({ name: 'kept', baseUrl: 'https://kept.local' }).attach();
    testMatch.same(
      httpClients.list().map((c) => c.name),
      ['kept'],
    );
    await testResets.$testRun();
    testMatch.same(httpClients.list(), []);
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import { DeveloperError, testResets } from '@leyyo/core';
import { HttpClient, httpClients } from '@leyyo/http';

afterEach(async () => {
  await testResets.$testRun();
});

/** The key of the developer error `fn` throws. */
function keyOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof DeveloperError ? e.code : undefined;
  }
  return undefined;
}

describe('[6.1] httpClients', () => {
  it('[6.1.1] keeps the attached clients by name; get, find and list', () => {
    const panel = new HttpClient({ name: 'panel', baseUrl: 'http://panel.local' }).attach();
    const main = new HttpClient({ baseUrl: 'http://main.local' }).attach();
    expect(httpClients.get('panel')).toBe(panel);
    expect(httpClients.find('main')).toBe(main);
    expect(httpClients.find('other')).toBeUndefined();
    expect(httpClients.list()).toEqual([panel, main]);
  });

  it('[6.1.2] a missing name and a taken one are developer errors; attaching again is no change', () => {
    const panel = new HttpClient({ name: 'panel', baseUrl: 'http://panel.local' }).attach();
    expect(panel.attach()).toBe(panel);
    expect(keyOf(() => httpClients.get('nowhere'))).toBe('leyyo.http.client.unknown');
    expect(
      keyOf(() => new HttpClient({ name: 'panel', baseUrl: 'http://other.local' }).attach()),
    ).toBe('leyyo.http.client.name-taken');
  });

  it('[6.1.3] clients that are not attached stay out; the reset forgets the attached ones', async () => {
    new HttpClient({ name: 'loose', baseUrl: 'http://loose.local' });
    new HttpClient({ name: 'kept', baseUrl: 'http://kept.local' }).attach();
    expect(httpClients.list().map((c) => c.name)).toEqual(['kept']);
    await testResets.$testRun();
    expect(httpClients.list()).toEqual([]);
  });
});

import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import { provider } from '@leyyo/core';
import { HttpClientHost } from '@leyyo/http';
import { NodeClientProvider } from '@leyyo/http-node';

const servers: Server[] = [];

/** Starts a server that answers what `answer` gives and tells its address. */
async function serve(answer: (request: IncomingMessage) => Promise<unknown>): Promise<string> {
  const server = createServer((request, response) => {
    void answer(request).then((body) => {
      response.end(JSON.stringify(body));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
}

/** The body of an answer as JSON. */
function jsonOf(body: Uint8Array): unknown {
  return JSON.parse(Buffer.from(body).toString('utf8'));
}

afterEach(() => {
  provider.$testClear('http-client');
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

describe('node provider', () => {
  test('[http-t389] native is the two agents with the options of .node(...)', () => {
    const created = NodeClientProvider.create().node({ maxSockets: 2 }).attach();
    assert.equal(created.tech, 'node');
    assert.ok(created.native.https instanceof HttpsAgent);
    assert.equal(created.native.http.maxSockets, 2);
    assert.equal(created.native.https.maxSockets, 2);
  });

  test('[http-t390] a DELETE or GET with a body says how long it is, bytes and stream, and the next request on the connection is read as its own', async () => {
    const origin = await serve(async (request) => ({
      method: request.method,
      length: request.headers['content-length'],
      encoding: request.headers['transfer-encoding'],
      port: request.socket.remotePort,
      body: await text(request),
    }));
    const created = NodeClientProvider.create().node({ maxSockets: 1 }).attach();
    const chunks = async function* (): AsyncGenerator<Uint8Array> {
      yield await Promise.resolve(Buffer.from('ab'));
      yield Buffer.from('cd');
    };
    const ports = new Set<unknown>();
    for (const [method, body, length, encoding] of [
      ['DELETE', Buffer.from('abcd'), '4', undefined],
      ['GET', Buffer.from('abcd'), '4', undefined],
      ['DELETE', chunks(), undefined, 'chunked'],
      ['POST', chunks(), undefined, 'chunked'],
    ] as const) {
      const reply = await created.send({ method, url: origin, headers: {}, body, timeoutMs: 2000 });
      const got = jsonOf(reply.body) as Record<string, unknown>;
      assert.deepEqual(
        [reply.status, got['method'], got['body'], got['length'], got['encoding']],
        [200, method, 'abcd', length, encoding],
      );
      ports.add(got['port']);
    }
    assert.equal(ports.size, 1);
  });

  test('[http-t391] the host closes the agents at shutdown: an idle connection at once, a running request gets its answer first', async () => {
    const release = Promise.withResolvers<undefined>();
    const arrived = Promise.withResolvers<undefined>();
    const origin = await serve(async (request) => {
      if (request.url === '/slow') {
        arrived.resolve(undefined);
        await release.promise;
      }
      return { url: request.url };
    });
    const created = NodeClientProvider.create().attach();
    const get = (path: string): Promise<unknown> =>
      created
        .send({ method: 'GET', url: `${origin}${path}`, headers: {}, timeoutMs: 3000 })
        .then((r) => jsonOf(r.body));
    const slow = get('/slow');
    await arrived.promise;
    assert.deepEqual(await get('/idle'), { url: '/idle' });
    const [idle] = Object.values(created.native.http.freeSockets).flatMap((s) => s ?? []);
    assert.equal(idle?.destroyed, false);
    const closing = new HttpClientHost().close();
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
    assert.equal(idle.destroyed, true);
    release.resolve(undefined);
    assert.deepEqual(await slow, { url: '/slow' });
    await closing;
    assert.equal(Object.keys(created.native.http.sockets).length, 0);
  });
});

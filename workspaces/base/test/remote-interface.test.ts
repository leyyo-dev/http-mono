// Contract routes typed by an interface: their fields are known only from types.json
// (`leyyo extract`), so the remote reads them as the server does (`inputShapes` of
// @leyyo/common-http, http-259).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, onTestFinished, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Fqn, packageAssets, provider, typeRecords } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { contract, Get, HttpApi, Post } from '@leyyo/common-http';
import { Remote } from '@leyyo/http';
import { FakeHttpClientProvider } from '@leyyo/http/testing';

/** The id of a rental, as a contract takes it: an interface, not a DTO class. */
interface RentalId {
  id: string;
}

/** A new rental. */
interface NewRental {
  bikeId: string;
  days: number;
}

@HttpApi('/rentals')
@Fqn('velo.rental.RentalApi')
class RentalApi {
  @Get('/:id')
  one(input: RentalId): Promise<void> {
    return contract(input);
  }

  @Post('/:id/extend')
  extend(input: RentalId & { days: number }): Promise<void> {
    return contract(input);
  }

  @Post('')
  create(input: NewRental): Promise<void> {
    return contract(input);
  }

  @Get('/:id/history')
  history(input: Record<string, string>): Promise<void> {
    return contract(input);
  }

  @Post('/:id/notes')
  note(input: Record<string, string>): Promise<void> {
    return contract(input);
  }
}

@Remote({ baseUrl: 'https://gw/rental-service', timeoutMs: 100 })
class RentalRemote extends RentalApi {}

/** Writes the types.json `leyyo extract` would write for `RentalApi`, as the application's. */
function recordTypes(): void {
  const dir = mkdtempSync(join(tmpdir(), 'leyyo-remote-interface-'));
  onTestFinished(() => {
    packageAssets.$testReset();
    typeRecords.$testReset();
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(join(dir, 'leyyo'));
  const text = { type: 'leyyo.core.PlainText' };
  const integer = { type: 'leyyo.core.Integer' };
  writeFileSync(
    join(dir, 'leyyo', 'types.json'),
    JSON.stringify({
      version: 1,
      package: { name: 'app' },
      types: {
        'velo.rental.RentalId': { fields: { id: text } },
        'velo.rental.Extension': { extends: ['velo.rental.RentalId'], fields: { days: integer } },
        'velo.rental.NewRental': { fields: { bikeId: text, days: integer } },
      },
      handlers: {
        'velo.rental.RentalApi.one': { input: 'velo.rental.RentalId', output: 'undefined' },
        'velo.rental.RentalApi.extend': { input: 'velo.rental.Extension', output: 'undefined' },
        'velo.rental.RentalApi.create': { input: 'velo.rental.NewRental', output: 'undefined' },
        'velo.rental.RentalApi.history': { input: 'unknown', output: 'undefined' },
        'velo.rental.RentalApi.note': { input: 'unknown', output: 'undefined' },
      },
    }),
  );
  packageAssets.useAppDir(dir);
  typeRecords.$testReset();
}

afterEach(() => {
  provider.$testClear('http-client');
});

describe('inputs typed by an interface', () => {
  test('[http-t260] a recorded interface fills the path by name and sends the other fields by the method', async () => {
    recordTypes();
    const fake = FakeHttpClientProvider.create().attach();
    fake.answer = () => FakeHttpClientProvider.reply(204);
    const remote = new RentalRemote();
    await remote.one({ id: 'r-7' });
    await remote.extend({ id: 'r-7', days: 2 });
    await remote.create({ bikeId: 'b-1', days: 3 });
    testMatch.like(fake.sent[0], { method: 'GET', url: 'https://gw/rental-service/rentals/r-7' });
    testMatch.like(fake.sent[1], {
      method: 'POST',
      url: 'https://gw/rental-service/rentals/r-7/extend',
    });
    assert.equal(FakeHttpClientProvider.textOf(fake.sent[1]), JSON.stringify({ days: 2 }));
    assert.equal(
      FakeHttpClientProvider.textOf(fake.sent[2]),
      JSON.stringify({ bikeId: 'b-1', days: 3 }),
    );
  });

  test('[http-t276] an input without recorded fields fills the path by name and sends the rest in the query for GET', async () => {
    recordTypes();
    const fake = FakeHttpClientProvider.create().attach();
    fake.answer = () => FakeHttpClientProvider.reply(204);
    await new RentalRemote().history({ id: 'r-7', from: '2026-01-01' });
    testMatch.like(fake.sent[0], {
      method: 'GET',
      url: 'https://gw/rental-service/rentals/r-7/history?from=2026-01-01',
    });
  });

  test('[http-t277] an input without recorded fields fills the path by name and sends the rest in the body for POST', async () => {
    recordTypes();
    const fake = FakeHttpClientProvider.create().attach();
    fake.answer = () => FakeHttpClientProvider.reply(204);
    await new RentalRemote().note({ id: 'r-7', text: 'flat tyre' });
    testMatch.like(fake.sent[0], {
      method: 'POST',
      url: 'https://gw/rental-service/rentals/r-7/notes',
    });
    assert.equal(
      FakeHttpClientProvider.textOf(fake.sent[0]),
      JSON.stringify({ text: 'flat tyre' }),
    );
  });
});

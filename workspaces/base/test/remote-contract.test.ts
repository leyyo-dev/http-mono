// A contract typed for its callers (`remoteContract.of`, common-1338): the inputs of a remote
// take plain values where the contract names a branded type, the outputs keep their brands.
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Fqn, provider } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { contract, Get, HttpApi, Post } from '@leyyo/common-http';
import { Remote, remoteContract, Timeout, type RemoteCalls, type Unbranded } from '@leyyo/http';
import { FakeHttpClientProvider } from '@leyyo/http/testing';

// The shapes of `Format` and `Constrained` of @leyyo/rule-types, which this package does not
// depend on: a required brand, and an optional one.
declare const format: unique symbol;
type Email = string & { readonly [format]: 'leyyo.core.Email' };
type Iban = string & { readonly [format]: 'leyyo.rule.IsIban' };
type Hours = number & { readonly [format]?: 'leyyo.core.Integer' };
type Kind = 'city' | 'e-bike';

/** A brand on an object, not on a primitive. */
interface Signed {
  readonly [format]: 'velo.Signed';
  text: string;
}

interface Payment {
  iban: Iban;
  at: Date;
}

interface NewRental {
  bikeId: string;
  rider: Email;
  hours: Hours;
  kind?: Kind;
  readonly guests: readonly Email[];
  pay: Payment | null;
  pair: [first: Email, second?: Iban];
  byDay: Record<string, Email>;
}

interface Rental extends NewRental {
  id: number;
}

interface BikeRef {
  bikeId: string;
  rider?: Email;
}

@HttpApi('/rentals')
@Fqn('velo.c1338.RentalApi')
class RentalApi {
  @Post('')
  rent(input: NewRental): Promise<Rental> {
    return contract(input);
  }

  @Get('/:bikeId')
  current(input: BikeRef): Promise<Rental> {
    return contract(input);
  }
}

/** The contract with a route written again to decorate it: a real class, so it can override. */
class RentalCalls extends RentalApi {
  @Timeout(50)
  override current(input: Unbranded<BikeRef>): Promise<Rental> {
    return contract(input);
  }
}

@Remote({ baseUrl: 'https://gw/rental-service', timeoutMs: 100 })
class RentalRemote extends remoteContract.of(RentalCalls) {}

/** A remote of the contract as it is: its inputs keep their brands. */
@Remote({ baseUrl: 'https://gw/rental-service', timeoutMs: 100 })
class BrandedRemote extends RentalApi {}

/** Whether two types are the same one, `readonly` and optional marks included. */
// prettier-ignore
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the identity check of two types needs a type parameter of its own on each side
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

const RIDER = ' Ada@VELO.example ';
const PLAIN = {
  bikeId: 'b-1',
  rider: RIDER,
  hours: 2,
  guests: ['grace@velo.example'],
  pay: { iban: 'tr33 0006', at: new Date(0) },
  pair: ['ada@velo.example'],
  byDay: { mon: 'ada@velo.example' },
} satisfies Unbranded<NewRental>;

afterEach(() => {
  provider.$testClear('http-client');
});

describe('Unbranded', () => {
  test('[http-t343] a branded primitive is its plain primitive, deep; the rest stays', () => {
    const same: [
      Same<Unbranded<Email>, string>,
      Same<Unbranded<Hours>, number>,
      Same<Unbranded<Email | undefined>, string | undefined>,
      Same<Unbranded<Kind>, Kind>,
      Same<Unbranded<boolean>, boolean>,
      Same<Unbranded<Date>, Date>,
      Same<Unbranded<Uint8Array>, Uint8Array>,
      Same<Unbranded<unknown>, unknown>,
      Same<Unbranded<never>, never>,
      Same<Unbranded<readonly Email[]>, readonly string[]>,
      Same<Unbranded<[first: Email, second?: Iban]>, [first: string, second?: string]>,
      Same<Unbranded<Record<string, Email>>, Record<string, string>>,

      Same<
        Unbranded<NewRental>,
        {
          bikeId: string;
          rider: string;
          hours: number;
          kind?: Kind;
          readonly guests: readonly string[];
          pay: { iban: string; at: Date } | null;
          pair: [first: string, second?: string];
          byDay: Record<string, string>;
        }
      >,
      // A discriminated union keeps its members apart.

      Same<
        Unbranded<{ by: 'mail'; to: Email } | { by: 'bank'; to: Iban }>,
        { by: 'mail'; to: string } | { by: 'bank'; to: string }
      >,
    ] = [true, true, true, true, true, true, true, true, true, true, true, true, true, true];
    assert.ok(same.every(Boolean));
    // An object with a brand of its own keeps it: only primitives are unbranded.
    const signed: Unbranded<Signed> = { text: 'x' } as Signed;
    // @ts-expect-error the brand of an object is still asked for
    const unsigned: Unbranded<Signed> = { text: 'x' };
    assert.equal(signed.text, unsigned.text);
  });

  test('[http-t344] a value with its brands still fits, a wrong primitive does not', () => {
    const rider = 'ada@velo.example' as Email;
    const branded: NewRental = { ...PLAIN, rider, guests: [], pay: null, pair: [rider], byDay: {} };
    const input: Unbranded<NewRental> = branded;
    // @ts-expect-error a number is no email, branded or not
    const wrong: Unbranded<NewRental> = { ...PLAIN, rider: 7 };
    // @ts-expect-error a literal type is no brand: it stays
    const kind: Unbranded<NewRental> = { ...PLAIN, kind: 'tandem' };
    // @ts-expect-error a plain value is not the type with its brands
    const back: NewRental = PLAIN;
    assert.equal(input.rider, rider);
    assert.equal(wrong.rider, 7);
    assert.equal(kind.kind, 'tandem');
    assert.equal(back.rider, RIDER);
  });

  test('[http-t345] a type that is not known yet reads its known fields plain, and its own value does not fit', () => {
    function riderOf<T extends { rider: Email }>(input: Unbranded<T>, known: T): string {
      // @ts-expect-error `T` is not `Unbranded<T>` while `T` is open: unbrand a known type
      const same: Unbranded<T> = known;
      assert.equal(same, known);
      // What the constraint names is read without its brand.
      const rider: string = input.rider;
      return rider;
    }
    assert.equal(riderOf<{ rider: Email }>({ rider: 'a' }, { rider: 'b' as Email }), 'a');
  });
});

describe('remoteContract.of', () => {
  test('[http-t346] a plain value in a branded field reaches the wire as it is', async () => {
    const fake = FakeHttpClientProvider.create().attach();
    fake.answer = () => FakeHttpClientProvider.reply(200, { ...PLAIN, id: 1 });
    const remote = new RentalRemote();

    const rental = await remote.rent(PLAIN);

    // Nothing trims, lowers or checks it on the way out: that is the service's work.
    assert.equal(FakeHttpClientProvider.textOf(fake.sent[0]), JSON.stringify(PLAIN));
    testMatch.like(fake.sent[0], { method: 'POST', url: 'https://gw/rental-service/rentals' });
    // What comes back keeps the brands of the contract.
    const rider: Email = rental.rider;
    assert.equal(rider, RIDER);
  });

  test('[http-t347] the class is the contract itself: its routes, and those written again with their decorators', async () => {
    assert.equal(remoteContract.of(RentalApi), RentalApi);
    assert.ok(new RentalRemote() instanceof RentalApi);
    const fake = FakeHttpClientProvider.create().attach();
    fake.answer = () => FakeHttpClientProvider.reply(200, { ...PLAIN, id: 1 });

    await new RentalRemote().current({ bikeId: 'b-1', rider: 'ada@velo.example' });

    testMatch.like(fake.sent[0], {
      url: 'https://gw/rental-service/rentals/b-1?rider=ada%40velo.example',
      timeoutMs: 50,
    });
  });

  test('[http-t348] the inputs lose their brands, the outputs and the contract type keep theirs', () => {
    const same: [
      Same<Parameters<RentalRemote['rent']>, [input: Unbranded<NewRental>]>,
      Same<ReturnType<RentalRemote['rent']>, Promise<Rental>>,
      Same<Parameters<RemoteCalls<RentalApi>['current']>, [input: Unbranded<BikeRef>]>,
      Same<Parameters<BrandedRemote['rent']>, [input: NewRental]>,
    ] = [true, true, true, true];
    assert.ok(same.every(Boolean));
    const remote = new RentalRemote();
    // A caller's view is still the contract where one is asked for.
    const api: RentalApi = remote;
    assert.equal(api, remote);
    // Only compiled, never run: nothing is sent.
    const typed = (branded: BrandedRemote, plain: RentalRemote): void => {
      // @ts-expect-error a remote of the contract as it is asks for the brand
      void branded.rent(PLAIN);
      // @ts-expect-error a number is no email for the caller's view either
      void plain.rent({ ...PLAIN, rider: 7 });
    };
    assert.equal(typed.length, 2);
  });
});

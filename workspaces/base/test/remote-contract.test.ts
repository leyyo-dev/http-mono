// A contract typed for its callers (`remoteContract.of`, common-1338): the inputs of a remote
// take plain values where the contract names a format (`Email`), the outputs keep their brands.
// A brand of the project (`BikeId`) is still asked for (cli-884).
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Fqn, provider } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { contract, Get, HttpApi, Post } from '@leyyo/common-http';
import { Remote, remoteContract, Timeout, type RemoteCalls, type Unbranded } from '@leyyo/http';
import { FakeHttpClientProvider } from '@leyyo/http/testing';
import type {
  Email,
  Format,
  Iban,
  Integer,
  leyyo,
  Secret,
  Unbranded as RuleUnbranded,
} from '@leyyo/rule-types';

// A required brand (`Format`: Email, Iban) and an optional one (`Constrained`: Integer).
type Hours = Integer<{ min: 1 }>;
type Kind = 'city' | 'e-bike';

// Brands of the project: each has a key of its own, so two ids never fit each other.
declare const bikeId: unique symbol;
declare const riderId: unique symbol;
declare const slot: unique symbol;
declare const verified: unique symbol;
declare const signature: unique symbol;
type BikeId = string & { readonly [bikeId]: true };
type RiderId = string & { readonly [riderId]: true };
/** A branded number of the project. */
type Slot = number & { readonly [slot]: true };
/** The brand of a format and one of the project on the same value. */
type VerifiedEmail = Email & { readonly [verified]: true };
/** A brand written with a string key, as some projects do. */
type Sku = string & { readonly __brand: 'Sku' };

/** A brand on an object, not on a primitive. */
interface Signed {
  readonly [signature]: 'velo.Signed';
  text: string;
}

/** An input with ids of the project next to formats. */
interface Booking {
  bike: BikeId;
  rider?: RiderId;
  mail: Email;
  slots: readonly Slot[];
  swap?: { from: BikeId; to: BikeId; notify?: Email };
  pair: [first: BikeId, second?: RiderId];
  owner: BikeId | RiderId | null;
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

  @Post('/bookings')
  book(input: Booking): Promise<Booking> {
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
  test('[http-t343] a primitive with the brand of a format is its plain primitive, deep; the rest stays', () => {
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
    // An object with a brand of its own keeps it: only primitives lose a brand.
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

  test('[http-t353] only the brand of a format is taken off: a brand of the project stays, alone or next to one', () => {
    const same: [
      // Formats: required and optional brands, with options, tags and marks, on a number too.
      Same<Unbranded<Email>, string>,
      Same<Unbranded<Iban<{ countries: ['TR'] }>>, string>,
      Same<Unbranded<Hours>, number>,
      Same<Unbranded<Format<'velo.IsTaxNumber'>>, string>,
      Same<Unbranded<Format<'velo.IsShelf', undefined, number>>, number>,
      Same<Unbranded<Secret<Email>>, string>,
      Same<Unbranded<Email & leyyo.MaxLength<200>>, string>,
      // Brands of the project: a symbol key, a string key, a number.
      Same<Unbranded<BikeId>, BikeId>,
      Same<Unbranded<Sku>, Sku>,
      Same<Unbranded<Slot>, Slot>,
      Same<Unbranded<BikeId | undefined>, BikeId | undefined>,
      Same<Unbranded<BikeId | Email>, BikeId | string>,
      // Both on one value: nothing is taken off, or the project's brand would go with it.
      Same<Unbranded<VerifiedEmail>, VerifiedEmail>,
      Same<Unbranded<readonly Slot[]>, readonly Slot[]>,
      Same<Unbranded<Map<BikeId, Email>>, Map<BikeId, Email>>,
      Same<Unbranded<Set<Email>>, Set<Email>>,
      Same<Unbranded<(mail: Email) => BikeId>, (mail: Email) => BikeId>,
      Same<
        Unbranded<Booking>,
        {
          bike: BikeId;
          rider?: RiderId;
          mail: string;
          slots: readonly Slot[];
          swap?: { from: BikeId; to: BikeId; notify?: string };
          pair: [first: BikeId, second?: RiderId];
          owner: BikeId | RiderId | null;
        }
      >,
    ] = [
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
    ];
    assert.ok(same.every(Boolean));
  });

  test('[http-t354] a plain value and another id are refused where an id of the project is expected, nested and optional too', () => {
    const bike = 'b-1' as BikeId;
    const rider = 'r-1' as RiderId;
    const first = 1 as Slot;
    const base = { bike, mail: 'ada@velo.example', slots: [first], pair: [bike], owner: null };
    const input: Unbranded<Booking> = {
      ...base,
      rider,
      swap: { from: bike, to: bike, notify: 'grace@velo.example' },
      pair: [bike, rider],
      owner: rider,
    };
    // @ts-expect-error a plain string is no BikeId
    const plain: Unbranded<Booking> = { ...base, bike: 'b-1' };
    // @ts-expect-error a RiderId is no BikeId
    const other: Unbranded<Booking> = { ...base, bike: rider };
    // @ts-expect-error an optional id is still an id
    const optional: Unbranded<Booking> = { ...base, rider: 'r-1' };
    // @ts-expect-error a BikeId is no RiderId in an optional field either
    const swapped: Unbranded<Booking> = { ...base, rider: bike };
    // @ts-expect-error a plain number is no Slot, in an array too
    const slots: Unbranded<Booking> = { ...base, slots: [1] };
    // @ts-expect-error a nested id is asked for
    const nested: Unbranded<Booking> = { ...base, swap: { from: bike, to: 'b-2' } };
    // @ts-expect-error an item of a tuple is asked for
    const pair: Unbranded<Booking> = { ...base, pair: ['b-1'] };
    // @ts-expect-error a union of ids takes no plain string
    const owner: Unbranded<Booking> = { ...base, owner: 'b-1' };
    // @ts-expect-error a brand with a string key is asked for as well
    const sku: Unbranded<{ sku: Sku }> = { sku: 'tire-28' };
    // @ts-expect-error a value with both brands is asked for whole
    const mail: Unbranded<{ mail: VerifiedEmail }> = { mail: 'ada@velo.example' };
    assert.equal(input.owner, rider);
    assert.equal(plain.bike, 'b-1');
    assert.equal(other.bike, rider);
    assert.equal(optional.rider, 'r-1');
    assert.equal(swapped.rider, bike);
    assert.equal(slots.slots[0], 1);
    assert.equal(nested.swap?.to, 'b-2');
    assert.equal(pair.pair[0], 'b-1');
    assert.equal(owner.owner, 'b-1');
    assert.equal(sku.sku, 'tire-28');
    assert.equal(mail.mail, 'ada@velo.example');
  });

  test('[http-t356] Unbranded of this package is the one of @leyyo/rule-types', () => {
    const same: [
      Same<Unbranded<Booking>, RuleUnbranded<Booking>>,
      Same<Unbranded<NewRental>, RuleUnbranded<NewRental>>,
    ] = [true, true];
    assert.ok(same.every(Boolean));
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

  test('[http-t355] a remote takes a format plain and asks for the ids of the project; the answer keeps both', async () => {
    const fake = FakeHttpClientProvider.create().attach();
    const bike = 'b-1' as BikeId;
    const sent = {
      bike,
      mail: ' Ada@VELO.example ',
      slots: [2 as Slot],
      pair: [bike],
      owner: bike,
    };
    fake.answer = () => FakeHttpClientProvider.reply(200, sent);
    const remote = new RentalRemote();

    const booking = await remote.book({ ...sent, pair: [bike] });

    assert.equal(FakeHttpClientProvider.textOf(fake.sent[0]), JSON.stringify(sent));
    const mail: Email = booking.mail;
    const back: BikeId = booking.bike;
    assert.equal(mail, sent.mail);
    assert.equal(back, bike);
    // Only compiled, never run: nothing is sent.
    const typed = (plain: RentalRemote, rider: RiderId): void => {
      // @ts-expect-error a plain string is no BikeId for a remote
      void plain.book({ ...sent, pair: [bike], bike: 'b-1' });
      // @ts-expect-error another id of the project is no BikeId for a remote
      void plain.book({ ...sent, pair: [bike], bike: rider });
      // @ts-expect-error a plain number is no Slot for a remote
      void plain.book({ ...sent, pair: [bike], slots: [2] });
    };
    assert.equal(typed.length, 2);
  });
});

/** The primitives a brand sits on. */
type Primitive = string | number | bigint | boolean | symbol | null | undefined;

/** The primitive under a branded value: `string` of `string & { [brand]: ... }`. */
type BrandBase<T> = T extends string
  ? string
  : T extends number
    ? number
    : T extends bigint
      ? bigint
      : T extends boolean
        ? boolean
        : T extends symbol
          ? symbol
          : never;

/** Values that are carried as they are: nothing in them is read field by field. */
type Opaque =
  | ((...args: never[]) => unknown)
  | Date
  | RegExp
  | Error
  | ArrayBuffer
  | ArrayBufferView
  | Blob
  | ReadableStream
  | Promise<unknown>
  | ReadonlyMap<unknown, unknown>
  | ReadonlySet<unknown>;

/**
 * `T` as a caller writes it, before anything checked it: every branded primitive in it (a format
 * of `@leyyo/rule-types` such as `Email`, or a brand of the project, `string & { [brand]: ... }`)
 * is its plain primitive, through objects, arrays, tuples and unions, optional and `readonly`
 * kept. A value of `T` still fits, so a caller that holds an `Email` passes it as it is. Literal
 * types, `Date`, binary values, streams, maps, sets and functions stay as they are; so does an
 * object type with a brand of its own (only primitives are unbranded), and a type parameter that
 * is not known yet (`Unbranded<T>` of a generic function takes no plain value).
 *
 * It is the input side of a call that leaves the process: a brand says a value was checked, and
 * the receiver checks what arrives anyway, so asking the sender for the brand only asks for a
 * cast. The output side keeps its brands: the receiver made those values.
 * @example
 * interface NewRental { rider: Email; hours: Integer<{ min: 1 }> }
 * const input: Unbranded<NewRental> = { rider: 'ada@velo.example', hours: 2 };
 */
export type Unbranded<T> = 0 extends 1 & T ? T : T extends unknown ? UnbrandedOne<[T], T> : never;

/**
 * One member of a union: the checks read it in a tuple (`W`) and the answer is made of `T`, so no
 * check narrows what it answers; a branded primitive (`string & { ... }`) narrowed to an object
 * would be `never`.
 */
type UnbrandedOne<W extends [unknown], T> = W extends [Primitive]
  ? W extends [object]
    ? BrandBase<T>
    : T
  : W extends [Opaque]
    ? T
    : W extends [object]
      ? UnbrandedFields<T>
      : T;

/** The fields of an object, the items of an array or a tuple, each without its brands. */
type UnbrandedFields<T> = { [K in keyof T]: Unbranded<T[K]> };

import type { Unbranded } from '@leyyo/rule-types';

/**
 * The arguments of a contract method, each without its format brands; names and optional marks
 * kept.
 */
type UnbrandedArgs<A extends readonly unknown[]> = { [K in keyof A]: Unbranded<A[K]> };

/**
 * A contract as its callers see it: every method takes its arguments without the brands of
 * their formats (`Unbranded` of `@leyyo/rule-types`: `Email`, `Uuid`; a brand of the project,
 * `OrderId`, is still asked for) and answers what the contract says, brands included. Members that are not
 * methods stay as they are. A method with type parameters or overloads keeps only its last
 * signature, its type parameters as `unknown`: contract routes have neither.
 */
export type RemoteCalls<C> = {
  [K in keyof C]: C[K] extends (...args: infer A) => infer R
    ? (...args: UnbrandedArgs<A>) => R
    : C[K];
};

/** A contract class whose instances are typed as their callers see them (`RemoteCalls`). */
export type RemoteContractClass<C extends abstract new (...args: never[]) => object> = {
  [K in keyof C]: C[K];
} & (abstract new (...args: ConstructorParameters<C>) => RemoteCalls<InstanceType<C>>);

/** Gives a contract class the types its callers need; see {@link remoteContract}. */
export interface RemoteContract {
  /**
   * The contract class itself, typed for its callers: the inputs of its methods without the
   * brands of their formats, their outputs as they are. Nothing changes at runtime; the class a `@Remote` extends
   * is still the contract.
   */
  of<C extends abstract new (...args: never[]) => object>(contract: C): RemoteContractClass<C>;
}

class RemoteContractImpl implements RemoteContract {
  of<C extends abstract new (...args: never[]) => object>(contract: C): RemoteContractClass<C> {
    return contract as unknown as RemoteContractClass<C>;
  }
}

/**
 * Types a contract for the class that calls it: `class OrderRemote extends
 * remoteContract.of(OrderApi) {}`. A caller then writes a field with the brand of a format
 * (`Email` of `@leyyo/rule-types`) as a plain value, with no cast: the service checks what
 * arrives, so that brand proves nothing to it. A brand of the project (`OrderId`) is still asked
 * for: it keeps two ids apart, and only the caller's types can (the user, 2026-12-23). What a
 * call answers keeps its brands.
 */
export const remoteContract: RemoteContract = new RemoteContractImpl();

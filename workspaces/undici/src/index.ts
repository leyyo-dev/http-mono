// @leyyo/core first: it loads the Symbol.metadata polyfill the decorators of @leyyo/http need.
import { packageGuard } from '@leyyo/core';

packageGuard.register('@leyyo/http-undici');

export { UndiciProvider, UndiciSetup, type UndiciSetupOptions } from './undici.ts';
// The only undici of the process (the leyyo `htp` rule); applications import it from here.
export * as undici from 'undici';

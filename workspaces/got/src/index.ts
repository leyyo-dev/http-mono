// @leyyo/core first: it loads the Symbol.metadata polyfill the decorators of @leyyo/http need.
import { packageGuard } from '@leyyo/core';

packageGuard.register('@leyyo/http-got');

export { GotProvider, GotSetup, LEYYO_GOT_OPTIONS, type GotSetupOptions } from './got.ts';
// The only got of the process (the leyyo `htp` rule); applications import it from here.
export { default as got } from 'got';

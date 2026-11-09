// @leyyo/core first: it loads the Symbol.metadata polyfill the decorators of @leyyo/http need.
import { packageGuard } from '@leyyo/core';

packageGuard.register('@leyyo/http-ky');

export { KyProvider, KySetup, LEYYO_KY_OPTIONS, type KySetupOptions } from './ky.ts';
// The only ky of the process (the leyyo `htp` rule); applications import it from here.
export { default as ky } from 'ky';

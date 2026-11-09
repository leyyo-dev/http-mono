// @leyyo/core first: it loads the Symbol.metadata polyfill the decorators of @leyyo/http need.
import { packageGuard } from '@leyyo/core';

packageGuard.register('@leyyo/http-fetch');

export { FetchProvider, FetchSetup, LEYYO_FETCH_OPTIONS, type FetchSetupOptions } from './fetch.ts';

// @leyyo/core first: it loads the Symbol.metadata polyfill the decorators of @leyyo/http need.
import { packageGuard } from '@leyyo/core';

packageGuard.register('@leyyo/http-axios');

export { AxiosProvider, AxiosSetup, LEYYO_AXIOS_OPTIONS, type AxiosSetupOptions } from './axios.ts';
// The only axios of the process (the leyyo `htp` rule); applications import it from here.
export { default as axios } from 'axios';

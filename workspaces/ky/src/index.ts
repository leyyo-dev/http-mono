import './leyyo/guard.ts';

export { KyProvider, KySetup, LEYYO_KY_OPTIONS, type KySetupOptions } from './ky.ts';
// The only ky of the process (the leyyo `htp` rule); applications import it from here.
export { default as ky } from 'ky';

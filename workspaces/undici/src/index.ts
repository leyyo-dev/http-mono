import './leyyo/guard.ts';

export { UndiciProvider, UndiciSetup, type UndiciSetupOptions } from './undici.ts';
// The only undici of the process (the leyyo `htp` rule); applications import it from here.
export * as undici from 'undici';

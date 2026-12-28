import './leyyo/guard.ts';

export { AxiosProvider, AxiosSetup, LEYYO_AXIOS_OPTIONS, type AxiosSetupOptions } from './axios.ts';
// The only axios of the process (the leyyo `htp` rule); applications import it from here.
export { default as axios } from 'axios';

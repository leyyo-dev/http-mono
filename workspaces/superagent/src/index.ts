// @leyyo/core first: it loads the Symbol.metadata polyfill the decorators of @leyyo/http need.
import { packageGuard } from '@leyyo/core';

packageGuard.register('@leyyo/http-superagent');

export {
  SuperagentProvider,
  SuperagentSetup,
  type SuperagentAgent,
  type SuperagentSetupOptions,
} from './superagent.ts';
// The only superagent of the process (the leyyo `htp` rule); applications import it from here.
export { default as superagent } from 'superagent';

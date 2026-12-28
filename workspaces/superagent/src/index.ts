import './leyyo/guard.ts';

export {
  SuperagentProvider,
  SuperagentSetup,
  type SuperagentAgent,
  type SuperagentSetupOptions,
} from './superagent.ts';
// The only superagent of the process (the leyyo `htp` rule); applications import it from here.
export { default as superagent } from 'superagent';

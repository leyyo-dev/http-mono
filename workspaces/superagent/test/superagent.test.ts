import { SuperagentProvider } from '@leyyo/http-superagent';
import { httpClientSuite } from '@leyyo/http/testing';

httpClientSuite(1, (client) => SuperagentProvider.create().client(client).attach());

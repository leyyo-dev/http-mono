import { SuperagentProvider } from '@leyyo/http-superagent';
import { httpClientSuite } from '@leyyo/http/testing/suite';

// superagent sends no stream: it reads a body stream whole first.
httpClientSuite(1, (client) => SuperagentProvider.create().client(client).attach(), {
  streamsUploads: false,
});

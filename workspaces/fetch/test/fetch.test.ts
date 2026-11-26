import { FetchProvider } from '@leyyo/http-fetch';
import { httpClientSuite } from '@leyyo/http/testing/suite';

httpClientSuite(1, (client) => FetchProvider.create().client(client).attach(), {
  guardsAddresses: false,
});

import { KyProvider } from '@leyyo/http-ky';
import { httpClientSuite } from '@leyyo/http/testing/suite';

httpClientSuite(1, (client) => KyProvider.create().client(client).attach(), {
  guardsAddresses: false,
});

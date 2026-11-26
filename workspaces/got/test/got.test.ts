import { GotProvider } from '@leyyo/http-got';
import { httpClientSuite } from '@leyyo/http/testing/suite';

httpClientSuite(1, (client) => GotProvider.create().client(client).attach());

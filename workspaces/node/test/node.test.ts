import { NodeClientProvider } from '@leyyo/http-node';
import { httpClientSuite } from '@leyyo/http-testing';

httpClientSuite(1, (client) => NodeClientProvider.create().client(client).attach());

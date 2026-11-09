import { UndiciProvider } from '@leyyo/http-undici';
import { httpClientSuite } from '@leyyo/http/testing';

httpClientSuite(1, (client) => UndiciProvider.create().client(client).attach());

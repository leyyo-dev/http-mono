import { AxiosProvider } from '@leyyo/http-axios';
import { httpClientSuite } from '@leyyo/http/testing/suite';

httpClientSuite(1, (client) => AxiosProvider.create().client(client).attach());

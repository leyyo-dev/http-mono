import { guardSuite } from '@leyyo/http/testing/suite';

guardSuite(3, '@leyyo/http-axios', () => import('@leyyo/http-axios'));

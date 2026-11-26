import { guardSuite } from '@leyyo/http/testing/suite';

guardSuite(3, '@leyyo/http-fetch', () => import('@leyyo/http-fetch'));

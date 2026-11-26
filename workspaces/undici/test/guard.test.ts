import { guardSuite } from '@leyyo/http/testing/suite';

guardSuite(3, '@leyyo/http-undici', () => import('@leyyo/http-undici'));

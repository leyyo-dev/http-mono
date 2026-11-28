import { guardSuite } from '@leyyo/http-testing';

guardSuite(3, '@leyyo/http-axios', () => import('@leyyo/http-axios'));

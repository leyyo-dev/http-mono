import { guardSuite } from '@leyyo/http-testing';

guardSuite(8, '@leyyo/http', () => import('@leyyo/http'));

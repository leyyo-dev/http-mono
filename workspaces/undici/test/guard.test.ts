import { guardSuite } from '@leyyo/http-testing';

guardSuite(3, '@leyyo/http-undici', () => import('@leyyo/http-undici'));

import { guardSuite } from '@leyyo/http/testing';

guardSuite(3, '@leyyo/http-fetch', () => import('@leyyo/http-fetch'));

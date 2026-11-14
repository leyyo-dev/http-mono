import { guardSuite } from '@leyyo/http/testing';

guardSuite(3, '@leyyo/http-got', () => import('@leyyo/http-got'));

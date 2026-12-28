import { guardSuite } from '@leyyo/http-testing';

guardSuite(3, '@leyyo/http-node', () => import('@leyyo/http-node'));

import { guardSuite } from '@leyyo/http-testing';

guardSuite(3, '@leyyo/http-superagent', () => import('@leyyo/http-superagent'));

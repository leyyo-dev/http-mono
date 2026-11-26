import { guardSuite } from '@leyyo/http/testing/suite';

guardSuite(3, '@leyyo/http-got', () => import('@leyyo/http-got'));

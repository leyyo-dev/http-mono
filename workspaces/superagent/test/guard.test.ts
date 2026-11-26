import { guardSuite } from '@leyyo/http/testing/suite';

guardSuite(3, '@leyyo/http-superagent', () => import('@leyyo/http-superagent'));

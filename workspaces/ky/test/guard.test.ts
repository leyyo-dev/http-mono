import { guardSuite } from '@leyyo/http/testing/suite';

guardSuite(3, '@leyyo/http-ky', () => import('@leyyo/http-ky'));

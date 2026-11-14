import { guardSuite } from '@leyyo/http/testing';

guardSuite(3, '@leyyo/http-ky', () => import('@leyyo/http-ky'));

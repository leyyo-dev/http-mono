import { guardSuite } from '@leyyo/http-testing';

guardSuite(1, '@leyyo/http-signers', () => import('@leyyo/http-signers'));

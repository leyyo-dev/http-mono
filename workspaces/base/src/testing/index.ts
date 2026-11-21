// The shared tests of HTTP client providers and a fake provider; only for test files (the suite
// needs Vitest).
export { httpClientSuite, type HttpClientSuiteOptions } from './client-suite.ts';
export { FakeHttpClientProvider } from './fake-provider.ts';
export { guardSuite } from './guard-suite.ts';
// The memory provider (y:prv.6.11): answers from a handler, for tests and development.
export {
  MemoryHttpClientProvider,
  MemoryHttpClientSetup,
  type MemoryHttpClientHandler,
  type MemoryHttpClientReply,
  type MemoryHttpClientSetupOptions,
} from './memory.ts';

// A fake provider and the memory provider for tests; the shared tests of HTTP client providers
// (they need Vitest) are in `@leyyo/http/testing/suite`.
export { FakeHttpClientProvider } from './fake-provider.ts';
// The memory provider (y:prv.6.11): answers from a handler, for tests and development.
export {
  MemoryHttpClientProvider,
  MemoryHttpClientSetup,
  type MemoryHttpClientHandler,
  type MemoryHttpClientReply,
  type MemoryHttpClientSetupOptions,
} from './memory.ts';

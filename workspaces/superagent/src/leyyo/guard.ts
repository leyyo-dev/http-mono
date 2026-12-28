// The entry point imports this module before any other code of the package, so a second copy
// fails here, before it touches the shared registries. @leyyo/core comes first: it loads the
// Symbol.metadata polyfill the decorators of @leyyo/http need.
import { packageGuard } from '@leyyo/core';

packageGuard.register('@leyyo/http-superagent');

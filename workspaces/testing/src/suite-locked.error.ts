import { ConflictError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/** The error the suite's server answers with. */
@ErrorDef(FQN, { message: 'Order {{orderId}} is locked' })
export class SuiteLockedError extends ConflictError {}

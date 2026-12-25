import { createRuntime } from './runtime.js';

/** Un seul runtime par processus. */
export const runtime = createRuntime();

import { registerExec } from './exec.js';
import * as jobs from './jobs.js';
import { registerLogStreams } from './logs.js';
import * as mcp from './mcp.js';
import { createRoutes } from './routes.js';
import { forget } from './state.js';

// ctx = { moduleId, router, connectors, db, events, scheduler, crypto, logger, getInstance, realtime }
export async function register(ctx) {
  const logs = registerLogStreams(ctx);
  const exec = registerExec(ctx);
  await createRoutes(ctx);
  const release = (id) => { logs.closeInstance(id); exec.closeInstance(id); forget(id); };
  return { jobs, mcp, onInstanceDisabled: release, onInstanceRemoved: release };
}

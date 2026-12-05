import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { runServe } from '../src/commands/serve.mjs';

const { values } = parseArgs({ options: { port: { type: 'string' } } });
const demoHome = mkdtempSync(join(tmpdir(), 'samwise-demo-'));
process.once('exit', () => rmSync(demoHome, { recursive: true, force: true, maxRetries: 2 }));
process.on('SIGINT', () => process.exit(130));
process.on('SIGTERM', () => process.exit(143));

cpSync(new URL('../examples/demo/', import.meta.url), demoHome, { recursive: true });
process.env.SAMWISE_HOME = demoHome;
process.env.CLAUDE_CONFIG_DIR = join(demoHome, '.claude');

const server = runServe({ port: values.port });
server.once('listening', () => {
  console.log(`Demo board: http://127.0.0.1:${server.address().port}/board`);
});

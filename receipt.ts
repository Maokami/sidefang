import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { receiptState } from './engine/host';
import { crateInputs, sha256, toolchainDigest } from './proofIdentity';
import type { Source } from './language';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const receiptSchema = z.strictObject({
  schema: z.literal('sidefang.receipt.v1'), scope: z.literal('crate'), dependencies: z.literal('contracts'),
  crate: z.string().min(1), sources: digest, toolchain: digest, checker: digest, engine: digest,
  sidefang: z.string().min(1),
});
export type Receipt = z.infer<typeof receiptSchema>;

export function readReceipt(raw: unknown): Receipt {
  const value = z.object({ schema: z.literal('sidefang.cli.v1'), status: z.literal('verified'),
    verified: z.literal(true), scope: z.literal('crate'), dependencies: z.literal('contracts'),
    proofState: z.literal('crate'), receipt: receiptSchema }).safeParse(raw);
  if (!value.success) throw Error('Expected JSON from a successful sidefang verify --receipt');
  return value.data.receipt;
}

export function receiptInputs(root: string, files: Source[]): Receipt {
  const dir = process.env.PROOFLINE_TOOLCHAIN;
  if (!dir) throw Error('Recording requires a configured theorem checker');
  const { crate, revision } = crateInputs(root, process.env.PROOFLINE_WORKSPACE, files);
  return { schema: 'sidefang.receipt.v1', scope: 'crate', dependencies: 'contracts',
    crate, sources: revision, ...checkerIdentity(dir) };
}

export function localCheckerIdentity() {
  function bytes(name: string) {
    const file = path.join(__dirname, '..', name);
    if (!fs.statSync(file).isFile()) throw Error('Expected a regular checker input');
    return sha256(fs.readFileSync(file));
  }
  return {
    engine: bytes('engine/sidefang.wasm'), sidefang: require('../package.json').version,
    checker: sha256(JSON.stringify(['tools/proof-trial.sh', 'tools/run-proof-trial.sh'].map(bytes))),
  };
}

export function checkerIdentity(dir: string) {
  return { toolchain: toolchainDigest(dir), ...localCheckerIdentity() };
}

// A previous report can constrain a new check. Only this run may supply its result.
export function beginReceipt(inputs: Receipt, expected?: Receipt) {
  const start = receiptState('new', 'begin', !expected || isDeepStrictEqual(inputs, expected));
  if (start !== 'checking') return;
  let state: ReturnType<typeof receiptState> = start;
  return (verdict: unknown, after: Receipt) => {
    state = receiptState(state, 'complete', isDeepStrictEqual(inputs, after), verdict);
    return state === 'recorded' ? inputs : undefined;
  };
}

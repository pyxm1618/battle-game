import {readFileSync} from 'node:fs';
// The checked-in .node-version is the sole patch selector for local runs and CI.
export function assertPinnedNodeVersion(actual=process.versions.node):string{
 const expected=readFileSync(new URL('../../../.node-version',import.meta.url),'utf8').trim();
 if(!/^\d+\.\d+\.\d+$/.test(expected))throw new Error('Invalid .node-version exact patch');
 if(actual!==expected)throw new Error('Node version mismatch: need '+expected+', actual '+actual);
 return expected;
}

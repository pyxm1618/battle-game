import {assertPinnedNodeVersion} from '../apps/server/src/runtime.ts';
console.log('Node runtime '+assertPinnedNodeVersion()+' matches .node-version');

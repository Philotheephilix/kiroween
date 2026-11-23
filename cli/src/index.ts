/**
 * Public API of the `dependency-guard` package: run an autopsy from code.
 *
 *   import { scan } from 'dependency-guard';
 *   const result = await scan({ dir: process.cwd() });
 *   if (result.verdict === 'MONSTER') process.exitCode = 1;
 */
export { scan } from './scan.js';
export { formatReport } from './render/report.js';
export { CATALOGUE } from './catalogue.js';
export type { CatalogueEntry } from './catalogue.js';
export * from './types.js';

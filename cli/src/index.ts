/**
 * Public API of the `dependency-guard` package: run an autopsy from code.
 *
 *   import { formatReport, scan } from 'dependency-guard';
 *   const result = await scan({ dir: process.cwd() });
 *   if (result.verdict === 'MONSTER') process.exitCode = 1;
 *   process.stdout.write(formatReport(result)); // plain text; pass { style: createStyle(true) } for colour
 */
export { scan } from './scan.js';
export { formatReport } from './render/report.js';
export type { ReportOptions } from './render/report.js';
export { createStyle } from './render/ansi.js';
export type { Style } from './render/ansi.js';
export { CATALOGUE } from './catalogue.js';
export type { CatalogueEntry } from './catalogue.js';
export * from './types.js';

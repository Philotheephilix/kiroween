import type { Examiner } from '../types.js';
import { byteDiff } from './byte-diff.js';
import { graphDrift } from './graph-drift.js';
import { provenance } from './provenance.js';
import { scriptSniffer } from './script-sniffer.js';

export { byteDiff } from './byte-diff.js';
export { scriptSniffer } from './script-sniffer.js';
export { provenance } from './provenance.js';
export { graphDrift } from './graph-drift.js';

/**
 * The autopsy crew, in the fixed order the live view lights them up.
 * Adding an organ means adding a file to crew/ and one entry here.
 */
export const CREW: readonly Examiner[] = Object.freeze([byteDiff, scriptSniffer, provenance, graphDrift]);

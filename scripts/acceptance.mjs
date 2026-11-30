#!/usr/bin/env node
/**
 * M1..M5 acceptance aggregator — ENTRY POINT (D-314).
 *
 * The implementation moved to `scripts/acceptance/` (index dispatch + one
 * module per milestone + shared plumbing). This file stays as the thin
 * wrapper so `node scripts/acceptance.mjs --milestone M5` — the form local-gate,
 * the docs and CI use — keeps working byte-identically.
 */
import './acceptance/index.mjs';

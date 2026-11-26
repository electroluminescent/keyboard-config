import { ViaDriver } from './via.js';
import { SpecDriver } from './spec.js';
import { DemoDriver } from './demo.js';

// Order matters only for ties; the highest match score wins.
export const DRIVERS = [ViaDriver, SpecDriver];
export { DemoDriver };

export function pickDriver(devices, ctx) {
  let best = null;
  let bestScore = 0;
  for (const D of DRIVERS) {
    const s = D.match(devices, ctx);
    if (s > bestScore) { best = D; bestScore = s; }
  }
  return best;
}

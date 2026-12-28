import type { PainterEngine, PaintOptions, ScanResult } from "./contracts.js";

/** Portable `check` entry shim. The host supplies the engine implementation. */
export function checkDirectory(
  engine: Pick<PainterEngine, "paintDirectory">,
  root: string,
  options: PaintOptions,
): Promise<ScanResult> {
  return engine.paintDirectory(root, options);
}

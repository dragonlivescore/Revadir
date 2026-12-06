/**
 * ============================================================================
 * CADDIE UI — PURE DOCK MODE STATE RESOLVER
 * ============================================================================
 * Quyết định trạng thái hiển thị bàn phím đáy (dock) của Stroke Play v2.
 */

/**
 * @param {object} ctx
 * @param {boolean} [ctx.isHardLocked]
 * @param {boolean} [ctx.isSoftLocked]
 * @param {boolean} [ctx.isSoftUnlocked]
 * @param {boolean} [ctx.allFilled]
 * @param {boolean} [ctx.forceEntry]
 * @returns {"readonly"|"editing"|"locked"|"confirm"|"entry"}
 */
export function getDockMode({
  isHardLocked = false,
  isSoftLocked = false,
  isSoftUnlocked = false,
  allFilled = false,
  forceEntry = false
} = {}) {
  if (isHardLocked) return "readonly";
  if (isSoftUnlocked) return "editing";
  if (isSoftLocked) return "locked";
  if (allFilled && !forceEntry) return "confirm";
  return "entry";
}

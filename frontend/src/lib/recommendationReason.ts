import type { TruckRecommendation } from './packing'
import { formatCurrency, formatPercent } from '../utils/formatters'

/**
 * One short line telling the user why a truck sits where it does in the recommendation list.
 * Mirrors the ranking in packing.ts: items that fit first, then how full the truck is, then cost.
 */
export function recommendationReason(rec: TruckRecommendation, best: TruckRecommendation, isBest: boolean): string {
  if (isBest) {
    return rec.itemsFit === rec.totalItems
      ? `All items fit, ${formatPercent(rec.volumeUtilization)} full`
      : `Fits the most items (${rec.itemsFit} of ${rec.totalItems})`
  }
  if (rec.itemsFit < best.itemsFit) return 'Fits fewer items than Best'
  const diff = Math.round(rec.estimatedCost - best.estimatedCost)
  if (diff > 0) return `${formatCurrency(diff)} more than Best`
  if (diff < 0) return `${formatCurrency(-diff)} cheaper, but only ${formatPercent(rec.volumeUtilization)} full`
  return `Same cost as Best, ${formatPercent(rec.volumeUtilization)} full`
}

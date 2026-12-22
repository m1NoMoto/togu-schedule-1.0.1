import type { Plan } from './prepare'
// Installed before the viewer chunk is imported. A single immutable revision per app version.
export let planData: Plan
export function installPlan(data: Plan) {
  planData = data
}

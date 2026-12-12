import { useEffect, useState } from 'react'
import { agencyFleetCareApi } from '../services/agencyFleetCareApi'
import { agencyFleetApi } from '../services/agencyPortalApi'
import { logger } from '../utils/logger'
import { indiaToday, latestOdometers, serviceDue, type ServiceDue } from '../lib/serviceSchedule'

// #137: service reminders need the latest odometer per truck, which comes from fuel fills. Both hooks
// fail soft: if a read fails the page still works and only the km part of the reminder is missing.

/** Highest fuel-fill odometer per truck. Empty until loaded, and empty if the read fails. */
export function useLatestOdometers(): Map<string, number> {
  const [odometers, setOdometers] = useState<Map<string, number>>(() => new Map())
  useEffect(() => {
    let active = true
    ;(async () => {
      try {
        const logs = await agencyFleetCareApi.listFuelLogs()
        if (active) setOdometers(latestOdometers(logs))
      } catch (err) {
        logger.warn('[useLatestOdometers] fuel odometers unavailable:', err)
      }
    })()
    return () => {
      active = false
    }
  }, [])
  return odometers
}

/** Service due state per truck id, for pages that do not load the fleet themselves. */
export function useServiceDueByTruck(): Map<string, ServiceDue> {
  const odometers = useLatestOdometers()
  const [schedules, setSchedules] = useState<Awaited<ReturnType<typeof agencyFleetApi.listVehicles>>>([])
  useEffect(() => {
    let active = true
    ;(async () => {
      try {
        const vehicles = await agencyFleetApi.listVehicles()
        if (active) setSchedules(vehicles ?? [])
      } catch (err) {
        logger.warn('[useServiceDueByTruck] fleet schedules unavailable:', err)
      }
    })()
    return () => {
      active = false
    }
  }, [])
  const today = indiaToday()
  const out = new Map<string, ServiceDue>()
  for (const v of schedules) {
    const due = serviceDue(v, odometers.get(v.id) ?? null, today)
    if (due) out.set(v.id, due)
  }
  return out
}

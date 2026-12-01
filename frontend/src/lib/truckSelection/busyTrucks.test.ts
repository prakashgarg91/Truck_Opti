import { describe, expect, it } from 'vitest'
import {
  ACTIVE_JOB_STATUSES,
  busyReason,
  busyTruckIds,
  isActiveJob,
  type BusyJobInput,
  type BusyTruckInput,
} from './busyTrucks'

function job(over: Partial<BusyJobInput> & { id: string }): BusyJobInput {
  return {
    status: 'accepted',
    driver_id: 'driver-1',
    shipment_ref: null,
    ...over,
  }
}

function truck(over: Partial<BusyTruckInput> & { id: string }): BusyTruckInput {
  return {
    driver_id: 'driver-1',
    ...over,
  }
}

describe('active job statuses', () => {
  it('occupies the driver only for accepted and in_transit, the vocabulary fixed by the schema', () => {
    expect(ACTIVE_JOB_STATUSES).toEqual(new Set(['accepted', 'in_transit']))
    const expected: Record<string, boolean> = {
      pending: false,
      accepted: true,
      in_transit: true,
      delivered: false,
      cancelled: false,
    }
    for (const [status, active] of Object.entries(expected)) {
      expect(isActiveJob(job({ id: 'job-1', status })), status).toBe(active)
    }
  })

  it('is false for a null job, a missing status or an unknown status string', () => {
    expect(isActiveJob(null)).toBe(false)
    expect(isActiveJob(undefined)).toBe(false)
    expect(isActiveJob({ id: 'job-1', status: '' })).toBe(false)
    expect(isActiveJob(job({ id: 'job-1', status: 'completed' }))).toBe(false)
  })
})

describe('busyTruckIds', () => {
  it('returns an empty set when there are no jobs, even with a full fleet', () => {
    expect(busyTruckIds([], [truck({ id: 'truck-1' }), truck({ id: 'truck-2', driver_id: 'driver-2' })])).toEqual(
      new Set()
    )
  })

  it('ignores delivered and cancelled jobs: the driver is free again', () => {
    const jobs = [
      job({ id: 'job-delivered', status: 'delivered' }),
      job({ id: 'job-cancelled', status: 'cancelled' }),
    ]
    expect(busyTruckIds(jobs, [truck({ id: 'truck-1' })])).toEqual(new Set())
  })

  it('ignores a pending job even if it somehow carries a driver id', () => {
    expect(busyTruckIds([job({ id: 'job-pending', status: 'pending' })], [truck({ id: 'truck-1' })])).toEqual(
      new Set()
    )
  })

  it('marks every truck of a driver who has two active jobs, and only those trucks', () => {
    const jobs = [
      job({ id: 'job-accepted', status: 'accepted', driver_id: 'driver-1' }),
      job({ id: 'job-transit', status: 'in_transit', driver_id: 'driver-1' }),
    ]
    const trucks = [
      truck({ id: 'truck-1', driver_id: 'driver-1' }),
      truck({ id: 'truck-2', driver_id: 'driver-1' }),
      truck({ id: 'truck-3', driver_id: 'driver-2' }),
    ]
    expect(busyTruckIds(jobs, trucks)).toEqual(new Set(['truck-1', 'truck-2']))
  })

  it('marks nothing when the busy driver has no truck in the fleet', () => {
    const jobs = [job({ id: 'job-1', driver_id: 'driver-9' })]
    const trucks = [truck({ id: 'truck-1', driver_id: 'driver-1' })]
    expect(busyTruckIds(jobs, trucks)).toEqual(new Set())
  })

  it('never marks a truck that has no driver assigned', () => {
    const jobs = [job({ id: 'job-1', driver_id: 'driver-1' })]
    const trucks = [truck({ id: 'truck-1', driver_id: null }), truck({ id: 'truck-2', driver_id: '' })]
    expect(busyTruckIds(jobs, trucks)).toEqual(new Set())
  })

  it('ignores an active job whose driver id is missing or blank', () => {
    const jobs = [job({ id: 'job-1', driver_id: null }), job({ id: 'job-2', driver_id: '   ' })]
    expect(busyTruckIds(jobs, [truck({ id: 'truck-1' })])).toEqual(new Set())
  })

  it('returns an empty set for null or undefined lists instead of throwing', () => {
    expect(busyTruckIds(null, null)).toEqual(new Set())
    expect(busyTruckIds(undefined, undefined)).toEqual(new Set())
  })

  it('skips malformed rows rather than throwing', () => {
    const jobs = [null, undefined, job({ id: 'job-1' })] as unknown as readonly BusyJobInput[]
    const trucks = [null, truck({ id: 'truck-1' }), truck({ id: '   ', driver_id: 'driver-1' })] as unknown as readonly BusyTruckInput[]
    expect(busyTruckIds(jobs, trucks)).toEqual(new Set(['truck-1']))
  })
})

describe('busyReason', () => {
  it('prefers the human shipment reference', () => {
    expect(busyReason(job({ id: '0b3b2c1e-0000-4000-8000-000000000001', shipment_ref: 'SHP-1024' }))).toBe(
      'Already on job SHP-1024'
    )
  })

  it('falls back to the job id when no reference is recorded', () => {
    expect(busyReason(job({ id: 'job-7', shipment_ref: null }))).toBe('Already on job job-7')
  })

  it('treats a blank reference as absent', () => {
    expect(busyReason(job({ id: 'job-8', shipment_ref: '   ' }))).toBe('Already on job job-8')
  })

  it('still returns text for a malformed job instead of throwing', () => {
    expect(busyReason(null)).toBe('Already on job unknown')
    expect(busyReason({ id: 'job-9', status: 'accepted', driver_id: 'driver-1', shipment_ref: 42 } as unknown as BusyJobInput)).toBe(
      'Already on job job-9'
    )
  })
})

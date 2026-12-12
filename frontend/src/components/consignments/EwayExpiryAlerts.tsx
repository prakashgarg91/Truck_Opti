import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle } from 'lucide-react'
import { logger } from '../../utils/logger'
import { agencyConsignmentsApi } from '../../services/agencyConsignmentsApi'
import { ewayExpiryAlerts, formatEwayBill, formatValidUntil, type EwayExpiryAlert } from '../../lib/goodsInvoices'

// #138: LRs on the road (picked up or in transit) whose e-way bill has expired or expires within
// 12 hours. Shown on Tracking and Consignments. It loads its own data and shows nothing when there is
// nothing to warn about or the data cannot be read, so it never breaks the page around it.

/** The warning box for alerts already worked out (Consignments has the data loaded). */
export function EwayExpiryAlertsView({ alerts, className = '' }: { alerts: EwayExpiryAlert[]; className?: string }) {
  if (alerts.length === 0) return null
  return (
    <section
      aria-labelledby="eway-expiry-heading"
      data-testid="eway-expiry-alerts"
      className={`rounded-2xl border border-amber-300 bg-amber-50 p-4 text-amber-950 ${className}`}
    >
      <h2 id="eway-expiry-heading" className="flex items-center gap-2 text-base font-bold">
        <AlertTriangle size={18} aria-hidden="true" /> E-way bills to extend
      </h2>
      <ul className="mt-2 space-y-1 text-sm">
        {alerts.map((a) => (
          <li key={a.consignmentId} className={a.level === 'expired' ? 'font-semibold text-red-800' : ''}>
            LR {a.grNumber}: e-way bill {formatEwayBill(a.invoice.ewayBillNumber ?? '')}{' '}
            {a.level === 'expired' ? 'expired on' : 'expires on'} {formatValidUntil(a.invoice.ewayValidUntil ?? '')}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs">
        Extend these on the e-way bill portal before a check post stops the truck.{' '}
        <Link to="/agency/consignments" className="font-semibold underline underline-offset-2">
          Open consignments
        </Link>
      </p>
    </section>
  )
}

/** Loads consignments and invoices itself (for Tracking, which has no consignment data). */
export default function EwayExpiryAlerts({ className = '' }: { className?: string }) {
  const [alerts, setAlerts] = useState<EwayExpiryAlert[]>([])

  useEffect(() => {
    let active = true
    Promise.all([agencyConsignmentsApi.listConsignments(), agencyConsignmentsApi.listGoodsInvoices()])
      .then(([consignments, goods]) => {
        if (active) setAlerts(ewayExpiryAlerts(consignments, goods.invoices))
      })
      .catch((err) => logger.warn('[EwayExpiryAlerts] could not check e-way bills:', err))
    return () => {
      active = false
    }
  }, [])

  return <EwayExpiryAlertsView alerts={alerts} className={className} />
}

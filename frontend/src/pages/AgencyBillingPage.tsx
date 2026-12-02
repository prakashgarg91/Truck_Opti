import { useState, useEffect, useCallback } from 'react'
import { Link } from 'react-router-dom'
import { FileText, TrendingUp, Download, Clock, RefreshCw, AlertTriangle } from 'lucide-react'
import { formatCurrency } from '../utils/formatters'
import { downloadCsv, downloadJson, downloadXlsx, type ExportColumn } from '../utils/dataExport'
import { logger } from '../utils/logger'
import toast from 'react-hot-toast'
import { agencyBillingApi } from '../services/agencyPortalApi'

interface BillingSummary {
  thisMonth: number
  pending: number
  totalPaid: number
  gstDue: number
}

interface DeliveredJob {
  id: string
  fare: number
  origin: string
  destination: string
  updated_at: string
  shipment_id: string
}

interface AgencyExportRow {
  shipmentId: string
  origin: string
  destination: string
  deliveredDate: string
  taxableValue: number
  gstAmount: number
  invoiceTotal: number
}

// GST on freight: 5% of taxable value
const GST_RATE = 0.05

const FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'

export default function AgencyBillingPage() {
  useEffect(() => {
    document.title = 'Earnings summary - TruckOpti'
  }, [])

  const [summary, setSummary] = useState<BillingSummary>({ thisMonth: 0, pending: 0, totalPaid: 0, gstDue: 0 })
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [deliveredJobs, setDeliveredJobs] = useState<DeliveredJob[]>([])

  const monthlyReports = Array.from({ length: 3 }, (_, index) => {
    const monthDate = new Date()
    monthDate.setMonth(monthDate.getMonth() - (index + 1))

    return {
      key: `${monthDate.getFullYear()}-${String(monthDate.getMonth() + 1).padStart(2, '0')}`,
      label: `GSTR-1 (${monthDate.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })})`,
    }
  })

  const fetchBilling = useCallback(async () => {
    setLoadError(false)
    try {
      const { summary, jobs } = await agencyBillingApi.list()
      setDeliveredJobs(jobs)
      setSummary(summary)
    } catch (e) {
      logger.error('[AgencyBillingPage] fetchBilling failed:', e)
      toast.error('Failed to load billing data')
      setLoadError(true)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { fetchBilling() }, [fetchBilling])

  const buildExportRows = (reportMonth?: string): AgencyExportRow[] => {
    const reportJobs = reportMonth
      ? deliveredJobs.filter((job) => job.updated_at.slice(0, 7) === reportMonth)
      : deliveredJobs

    return reportJobs.map((job) => {
      const gstAmount = Number((job.fare * GST_RATE).toFixed(2))
      const invoiceTotal = Number((job.fare + gstAmount).toFixed(2))

      return {
        shipmentId: job.shipment_id || job.id.slice(-8),
        origin: job.origin,
        destination: job.destination,
        deliveredDate: new Date(job.updated_at).toLocaleDateString('en-IN'),
        taxableValue: job.fare,
        gstAmount,
        invoiceTotal,
      }
    })
  }

  const exportColumns: ExportColumn<AgencyExportRow>[] = [
    { label: 'Shipment ID', value: (row) => row.shipmentId },
    { label: 'Origin', value: (row) => row.origin },
    { label: 'Destination', value: (row) => row.destination },
    { label: 'Delivered Date', value: (row) => row.deliveredDate },
    { label: 'Taxable Value (INR)', value: (row) => row.taxableValue },
    { label: 'GST 5% (INR)', value: (row) => row.gstAmount },
    { label: 'Invoice Total (INR)', value: (row) => row.invoiceTotal },
  ]

  const handleExport = async (format: 'csv' | 'json' | 'xlsx', reportMonth?: string) => {
    const rows = buildExportRows(reportMonth)

    if (rows.length === 0) {
      toast.error(reportMonth ? 'No delivered jobs found for this report month' : 'No delivered jobs available to export')
      return
    }

    const suffix = reportMonth ?? 'all-delivered'

    try {
      if (format === 'csv') {
        downloadCsv(rows, exportColumns, `truckopti-agency-earnings-${suffix}.csv`)
      } else if (format === 'json') {
        downloadJson(rows, `truckopti-agency-earnings-${suffix}.json`)
      } else {
        await downloadXlsx(rows, exportColumns, `truckopti-agency-earnings-${suffix}.xlsx`, 'Agency Earnings')
      }

      toast.success(`${format.toUpperCase()} exported successfully!`)
    } catch (error) {
      logger.error('[AgencyBillingPage] export failed:', error)
      toast.error('Failed to export delivered jobs')
    }
  }

  const generateInvoice = async (job: DeliveredJob) => {
    // Dynamic import to reduce initial bundle size
    const { default: jsPDF } = await import('jspdf')
    const doc = new jsPDF()
    const reference = `TRK-${job.id.slice(0, 8).toUpperCase()}`
    const date = new Date(job.updated_at).toLocaleDateString('en-IN')
    const gstAmount = job.fare * GST_RATE
    const total = job.fare * (1 + GST_RATE)

    doc.setFontSize(20)
    doc.text('TruckOpti Statement', 20, 30)

    doc.setFontSize(12)
    doc.text(`Reference: ${reference}`, 20, 50)
    doc.text(`Date: ${date}`, 20, 60)
    doc.text(`Route: ${job.origin} → ${job.destination}`, 20, 70)
    doc.text(`Subtotal: ₹${job.fare.toLocaleString('en-IN')}`, 20, 85)
    doc.text(`GST (5%): ₹${gstAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`, 20, 95)
    doc.text(`Total: ₹${total.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`, 20, 110)

    doc.setFontSize(10)
    doc.text('Not a tax invoice. Create GST invoices under Invoices.', 20, 130)
    doc.text('Thank you for using TruckOpti!', 20, 140)

    doc.save(`TruckOpti-Statement-${job.id.slice(0, 8)}.pdf`)
  }

  if (loading) {
    return (
      <div role="status" aria-label="Loading earnings summary" className="min-h-screen flex items-center justify-center">
        <RefreshCw className="animate-spin text-indigo-600" size={32} aria-hidden="true" />
      </div>
    )
  }

  if (loadError) {
    return (
      <div className="p-4 md:p-8 space-y-4 max-w-7xl mx-auto">
        <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Earnings summary</h1>
        <div role="alert" data-testid="billing-error" className="text-center py-10 bg-white dark:bg-slate-800 rounded-2xl border border-red-200 dark:border-red-800/40">
          <AlertTriangle size={36} className="text-red-400 mx-auto mb-3" aria-hidden="true" />
          <p className="text-sm text-slate-600 dark:text-slate-300 font-medium">We couldn't load your billing data.</p>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">Check your connection and try again.</p>
          <button
            type="button"
            onClick={fetchBilling}
            className={`mt-4 inline-flex items-center gap-2 min-h-[44px] px-4 py-2 bg-indigo-600 text-white rounded-xl text-sm font-semibold ${FOCUS_RING}`}
          >
            <RefreshCw size={14} aria-hidden="true" />
            Retry
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="p-4 md:p-8 space-y-4 max-w-7xl mx-auto">
      <div>
        <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Earnings summary</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">Revenue overview from delivered jobs</p>
        <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
          <Link to="/agency/invoices" className={`rounded text-indigo-600 dark:text-indigo-400 underline underline-offset-2 ${FOCUS_RING}`}>Not a tax invoice. Create GST invoices under Invoices.</Link>
        </p>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 gap-3">
        {[
          { label: 'This Month', value: formatCurrency(summary.thisMonth), icon: TrendingUp, color: 'text-green-500' },
          { label: 'In Progress Value', value: formatCurrency(summary.pending), icon: Clock, color: 'text-amber-500' },
          { label: 'Total Paid', value: formatCurrency(summary.totalPaid), icon: FileText, color: 'text-blue-500' },
          { label: 'GST Due (5%)', value: formatCurrency(summary.gstDue), icon: FileText, color: 'text-red-500' },
        ].map(card => (
          <div key={card.label} className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm">
            <card.icon size={16} className={`${card.color} mb-2`} />
            <p className="text-lg font-bold text-slate-800 dark:text-slate-100">{card.value}</p>
            <p className="text-xs text-slate-600 dark:text-slate-400">{card.label}</p>
          </div>
        ))}
      </div>

      {/* GSTR Export */}
      <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm">
        <h3 className="font-semibold text-slate-800 dark:text-slate-100 mb-3">GST Reports</h3>
        <div className="space-y-2">
          {monthlyReports.map((report) => (
            <div key={report.key} className="flex items-center justify-between py-2">
              <div className="flex items-center gap-2">
                <FileText size={16} className="text-slate-400" />
                <span className="text-sm text-slate-700 dark:text-slate-300">{report.label}</span>
              </div>
              <div className="flex items-center gap-2">
                {(['csv', 'xlsx', 'json'] as const).map((format) => (
                  <button
                    key={`${report.key}-${format}`}
                    type="button"
                    className={`flex min-h-[44px] items-center gap-1 rounded px-2 text-xs text-blue-600 dark:text-blue-400 font-medium ${FOCUS_RING}`}
                    onClick={() => void handleExport(format, report.key)}
                  >
                    <Download size={12} aria-hidden="true" />
                    {format.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
        <p className="text-xs text-slate-600 dark:text-slate-400 mt-3">
          Full GSTR-1 export with SAC 996511 classification coming in Phase 4
        </p>
      </div>

      {/* Delivered Jobs Invoices */}
      {deliveredJobs.length > 0 ? (
        <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-sm overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-700 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <h3 className="font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-2">
              <FileText size={16} className="text-green-500" />
              Statements ({deliveredJobs.length})
            </h3>
            <div className="flex flex-wrap gap-2">
              {(['csv', 'xlsx', 'json'] as const).map((format) => (
                <button
                  key={`all-${format}`}
                  type="button"
                  onClick={() => void handleExport(format)}
                  className={`flex min-h-[44px] items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-600 px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors ${FOCUS_RING}`}
                >
                  <Download size={12} aria-hidden="true" />
                  Export {format.toUpperCase()}
                </button>
              ))}
            </div>
          </div>
          <div role="list" aria-label="Delivered job statements" className="divide-y divide-slate-50 dark:divide-slate-700/50">
            {deliveredJobs.map(job => (
              <div key={job.id} role="listitem" className="px-4 py-3 flex items-center justify-between">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-slate-700 dark:text-slate-300 truncate">
                    {job.origin} → {job.destination}
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    {new Date(job.updated_at).toLocaleDateString('en-IN', {
                      day: '2-digit', month: 'short', year: 'numeric'
                    })} • #{(job.shipment_id || job.id).slice(-8)}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-sm font-bold text-green-600">
                    {formatCurrency(job.fare)}
                  </span>
                  <button
                    type="button"
                    onClick={() => generateInvoice(job)}
                    className={`flex min-h-[44px] items-center gap-1 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg transition-colors ${FOCUS_RING}`}
                  >
                    <Download size={12} aria-hidden="true" />
                    Statement
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="text-center py-8">
          <FileText size={40} className="text-slate-300 mx-auto mb-3" />
          <p className="text-sm text-slate-500 dark:text-slate-400 font-medium">No statements yet</p>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
            Statements will appear here once you complete your first job
          </p>
        </div>
      )}
    </div>
  )
}

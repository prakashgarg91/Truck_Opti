import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Building2, User, CreditCard, CheckCircle2,
  ChevronRight, ChevronLeft, ArrowLeft
} from 'lucide-react'
import { agencyRegistrationApi } from '../services/agencyPortalApi'
import { BANK_ACCOUNT_PATTERN, INDIAN_MOBILE_PATTERN, PINCODE_PATTERN } from '../utils/validators'
import toast from 'react-hot-toast'
import { useAuthStore } from '../stores/authStore'
import { logger } from '../utils/logger'
import { isProfileAlreadyExistsError } from '../utils/profileAlreadyExists'

// AUTH-2: the return path goes to login/signup as router state, never saved here, so a visitor
// who leaves and later uses the plain Login link is not sent back to this page.
const REGISTER_RETURN_STATE = { from: { pathname: '/agency/register' } }

const INDIAN_STATES = [
  'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat',
  'Haryana', 'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh',
  'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab',
  'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh',
  'Uttarakhand', 'West Bengal', 'Andaman and Nicobar Islands', 'Chandigarh',
  'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Jammu and Kashmir',
  'Ladakh', 'Lakshadweep', 'Puducherry',
]

interface FormData {
  // Step 1 — Business
  company_name: string
  gstin: string
  transport_license: string
  pan_number: string
  // Step 2 — Contact & Address
  contact_name: string
  contact_phone: string
  contact_email: string
  address: string
  city: string
  state: string
  pincode: string
  fleet_size: string
  operating_routes: string
  // Step 3 — Bank
  bank_account: string
  ifsc_code: string
}

const STEPS = [
  { id: 1, label: 'Business', icon: Building2 },
  { id: 2, label: 'Contact', icon: User },
  { id: 3, label: 'Bank', icon: CreditCard },
  { id: 4, label: 'Done', icon: CheckCircle2 },
]

const INITIAL: FormData = {
  company_name: '', gstin: '', transport_license: '', pan_number: '',
  contact_name: '', contact_phone: '', contact_email: '', address: '',
  city: '', state: '', pincode: '', fleet_size: '', operating_routes: '',
  bank_account: '', ifsc_code: '',
}

export default function AgencyRegisterPage() {
  useEffect(() => {
    document.title = 'Agency Registration - TruckOpti'
  }, [])

  const navigate = useNavigate()
  const { user, updateUser, isAgencyOwner } = useAuthStore()
  const [step, setStep] = useState(1)
  const [form, setForm] = useState<FormData>(INITIAL)
  const [submitting, setSubmitting] = useState(false)
  // AUTH-3: one agency per account. A synchronous guard stops a double tap before React
  // re-renders the disabled button; the database refuses any second row anyway.
  const submittingRef = useRef(false)
  const [alreadyRegistered, setAlreadyRegistered] = useState(user?.role === 'agency' && isAgencyOwner !== false)

  const set = (field: keyof FormData) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
      setForm(prev => ({ ...prev, [field]: e.target.value }))

  const validateStep = (): boolean => {
    if (step === 1) {
      if (!form.company_name.trim()) { toast.error('Enter company name'); return false }
      // Normalise like the save path (handleSubmit) so a lowercase or padded GSTIN is accepted.
      const gstin = form.gstin.toUpperCase().trim()
      if (gstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(gstin)) {
        toast.error('Enter a valid 15-digit GSTIN'); return false
      }
      if (!form.transport_license.trim()) { toast.error('Enter transport license number'); return false }
      if (!/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/.test(form.pan_number.toUpperCase().trim())) {
        toast.error('Enter a valid PAN number (e.g. ABCDE1234F)'); return false
      }
    }
    if (step === 2) {
      if (!form.contact_name.trim()) { toast.error('Enter contact person name'); return false }
      if (!INDIAN_MOBILE_PATTERN.test(form.contact_phone.trim())) { toast.error('Enter a valid 10-digit phone'); return false }
      if (!form.city.trim()) { toast.error('Enter city'); return false }
      if (!form.state) { toast.error('Select state'); return false }
      if (form.pincode.trim() && !PINCODE_PATTERN.test(form.pincode.trim())) { toast.error('Enter a valid 6-digit pincode'); return false }
    }
    if (step === 3) {
      if (!form.bank_account.trim()) { toast.error('Enter bank account number'); return false }
      if (!BANK_ACCOUNT_PATTERN.test(form.bank_account.trim())) { toast.error('Enter a valid bank account number (9 to 18 digits)'); return false }
      if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(form.ifsc_code.toUpperCase())) {
        toast.error('Enter a valid IFSC code (e.g. SBIN0001234)'); return false
      }
    }
    return true
  }

  const handleNext = () => {
    if (!validateStep()) return
    if (step < 3) setStep(s => s + 1)
    else handleSubmit()
  }

  const handleSubmit = async () => {
    if (!user?.id) {
      toast.error('Please log in before submitting your agency registration.')
      navigate('/login?mode=agency', { state: REGISTER_RETURN_STATE })
      return
    }

    if (submittingRef.current) return
    submittingRef.current = true
    setSubmitting(true)
    try {
      await agencyRegistrationApi.register({
        user_id: user.id,
        company_name: form.company_name.trim(),
        gstin: form.gstin.toUpperCase().trim() || null,
        transport_license: form.transport_license.trim(),
        pan_number: form.pan_number.toUpperCase().trim(),
        contact_name: form.contact_name.trim(),
        contact_phone: form.contact_phone.trim(),
        contact_email: form.contact_email.trim() || null,
        address: form.address.trim() || null,
        city: form.city.trim(),
        state: form.state,
        pincode: form.pincode.trim() || null,
        fleet_size: form.fleet_size ? parseInt(form.fleet_size) : 0,
        operating_routes: form.operating_routes.trim() || null,
        bank_account: form.bank_account.trim(),
        ifsc_code: form.ifsc_code.toUpperCase().trim(),
        status: 'pending',
      })
      updateUser({ role: 'agency' })
      setStep(4)
    } catch (err: unknown) {
      if (isProfileAlreadyExistsError(err)) {
        updateUser({ role: 'agency' })
        setAlreadyRegistered(true)
        return
      }
      logger.error('[AgencyRegisterPage]', err)
      toast.error('Registration failed. Please try again.')
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  const inputCls = 'w-full px-4 py-3 rounded-xl border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-700 text-slate-800 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 placeholder-slate-400'
  const labelCls = 'text-sm font-medium text-slate-700 dark:text-slate-300 mb-1 block'

  if (!user?.id) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-blue-50 to-indigo-50 dark:from-slate-900 dark:to-slate-800 flex items-center justify-center p-4">
        <div className="bg-white dark:bg-slate-800 rounded-2xl p-8 shadow-sm max-w-md w-full text-center">
          <div className="w-16 h-16 rounded-full bg-blue-100 dark:bg-blue-900/30 flex items-center justify-center mx-auto mb-4">
            <Building2 size={28} className="text-blue-600 dark:text-blue-400" />
          </div>
          <h1 className="text-2xl font-bold text-slate-800 dark:text-slate-100 mb-3">Create A Login To Register Your Agency</h1>
          <p className="text-slate-500 dark:text-slate-400 text-sm mb-6">
            Agency registrations must be tied to your account so approvals, fleet access, jobs, and billing stay scoped to the correct owner.
            New to TruckOpti? Create your login first, then you will come back here to register. Already have a login? Log in instead.
          </p>
          <button
            onClick={() => {
              navigate('/signup', { state: REGISTER_RETURN_STATE })
            }}
            className="w-full bg-blue-600 text-white py-3 rounded-xl font-semibold"
          >
            Create Login To Continue
          </button>
          <button
            onClick={() => {
              navigate('/login?mode=agency', { state: REGISTER_RETURN_STATE })
            }}
            className="mt-3 w-full border border-slate-200 dark:border-slate-600 text-slate-700 dark:text-slate-200 py-3 rounded-xl font-semibold"
          >
            I Already Have A Login
          </button>
        </div>
      </div>
    )
  }

  if (alreadyRegistered && step !== 4) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-blue-50 to-indigo-50 dark:from-slate-900 dark:to-slate-800 flex items-center justify-center p-4">
        <div className="bg-white dark:bg-slate-800 rounded-2xl p-8 shadow-sm max-w-md w-full text-center">
          <div className="w-16 h-16 rounded-full bg-green-100 dark:bg-green-900/30 flex items-center justify-center mx-auto mb-4">
            <CheckCircle2 size={28} className="text-green-600 dark:text-green-400" />
          </div>
          <h1 className="text-2xl font-bold text-slate-800 dark:text-slate-100 mb-3">Your agency is already registered</h1>
          <p className="text-slate-500 dark:text-slate-400 text-sm mb-6">
            This account already has an agency. Open the agency portal to check its approval status.
          </p>
          <button
            onClick={() => navigate('/agency/dashboard')}
            className="w-full bg-blue-600 text-white py-3 rounded-xl font-semibold"
          >
            Open Agency Portal
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 to-indigo-50 dark:from-slate-900 dark:to-slate-800 flex flex-col">
      {/* Header */}
      <header className="sticky top-0 bg-white/80 dark:bg-slate-800/80 backdrop-blur-sm border-b border-slate-200 dark:border-slate-700 px-4 py-3 flex items-center gap-3 z-10">
        <button aria-label="Go back" onClick={() => step > 1 && step < 4 ? setStep(s => s - 1) : navigate('/login?mode=agency')} className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-700">
          <ArrowLeft size={20} className="text-slate-600 dark:text-slate-300" />
        </button>
        <div>
          <h1 className="text-base font-bold text-slate-800 dark:text-slate-100">Agency Registration</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">Join TruckOpti as a transport agency</p>
        </div>
      </header>

      <div className="flex-1 p-4 max-w-md mx-auto w-full">
        {/* Step Indicators */}
        {step < 4 && (
          <div className="flex items-center mb-6">
            {STEPS.map(({ id, label, icon: Icon }, idx) => (
              <div key={id} className="flex items-center flex-1">
                <div className={`flex flex-col items-center flex-shrink-0 ${id <= step ? 'opacity-100' : 'opacity-40'}`}>
                  <div className={`w-9 h-9 rounded-full flex items-center justify-center ${id < step ? 'bg-blue-600 text-white' :
                    id === step ? 'bg-blue-600 text-white ring-4 ring-blue-200 dark:ring-blue-900/40' :
                      'bg-slate-200 dark:bg-slate-700 text-slate-500'
                    }`}>
                    {id < step ? <CheckCircle2 size={16} /> : <Icon size={16} />}
                  </div>
                  <span className="text-xs mt-1 text-slate-500 dark:text-slate-400 hidden sm:block">{label}</span>
                </div>
                {idx < STEPS.length - 1 && (
                  <div className={`flex-1 h-0.5 mx-1 rounded ${id < step ? 'bg-blue-600' : 'bg-slate-200 dark:bg-slate-700'}`} />
                )}
              </div>
            ))}
          </div>
        )}

        {/* Step 1: Business Details */}
        {step === 1 && (
          <div className="bg-white dark:bg-slate-800 rounded-2xl p-5 shadow-sm space-y-4">
            <h2 className="text-base font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
              <Building2 size={18} className="text-blue-600" />
              Business Details
            </h2>
            <div>
              <label htmlFor="agencyregister-field-1" className={labelCls}>Company Name *</label>
              <input id="agencyregister-field-1" value={form.company_name} onChange={set('company_name')} className={inputCls} placeholder="Sharma Transport Co." />
            </div>
            <div>
              <label htmlFor="agencyregister-field-2" className={labelCls}>GSTIN <span className="text-slate-600 dark:text-slate-400 font-normal">(optional)</span></label>
              <input id="agencyregister-field-2" value={form.gstin} onChange={set('gstin')} className={inputCls} placeholder="22AAAAA0000A1Z5" maxLength={15} style={{ textTransform: 'uppercase' }} />
            </div>
            <div>
              <label htmlFor="agencyregister-field-3" className={labelCls}>Transport License Number *</label>
              <input id="agencyregister-field-3" value={form.transport_license} onChange={set('transport_license')} className={inputCls} placeholder="TR/2024/12345" />
            </div>
            <div>
              <label htmlFor="agencyregister-field-4" className={labelCls}>PAN Number *</label>
              <input id="agencyregister-field-4" value={form.pan_number} onChange={set('pan_number')} className={inputCls} placeholder="ABCDE1234F" maxLength={10} style={{ textTransform: 'uppercase' }} />
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">Required before your agency can be approved for live jobs and payouts.</p>
            </div>
          </div>
        )}

        {/* Step 2: Contact & Address */}
        {step === 2 && (
          <div className="bg-white dark:bg-slate-800 rounded-2xl p-5 shadow-sm space-y-4">
            <h2 className="text-base font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
              <User size={18} className="text-blue-600" />
              Contact & Address
            </h2>
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <label htmlFor="agencyregister-field-5" className={labelCls}>Contact Person *</label>
                <input id="agencyregister-field-5" value={form.contact_name} onChange={set('contact_name')} className={inputCls} placeholder="Ramesh Sharma" />
              </div>
              <div className="col-span-2">
                <label htmlFor="agencyregister-field-6" className={labelCls}>Phone *</label>
                <input id="agencyregister-field-6" value={form.contact_phone} onChange={set('contact_phone')} className={inputCls} placeholder="9876543210" maxLength={10} inputMode="numeric" />
              </div>
              <div className="col-span-2">
                <label htmlFor="agencyregister-field-7" className={labelCls}>Email <span className="text-slate-600 dark:text-slate-400 font-normal">(optional)</span></label>
                <input id="agencyregister-field-7" type="email" value={form.contact_email} onChange={set('contact_email')} className={inputCls} placeholder="agency@example.com" />
              </div>
              <div className="col-span-2">
                <label htmlFor="agencyregister-field-8" className={labelCls}>Address</label>
                <input id="agencyregister-field-8" value={form.address} onChange={set('address')} className={inputCls} placeholder="123 Transport Nagar" />
              </div>
              <div>
                <label htmlFor="agencyregister-field-9" className={labelCls}>City *</label>
                <input id="agencyregister-field-9" value={form.city} onChange={set('city')} className={inputCls} placeholder="Mumbai" />
              </div>
              <div>
                <label htmlFor="agencyregister-field-10" className={labelCls}>Pincode</label>
                <input id="agencyregister-field-10" value={form.pincode} onChange={set('pincode')} className={inputCls} placeholder="400001" maxLength={6} inputMode="numeric" />
              </div>
              <div className="col-span-2">
                <label htmlFor="agencyregister-field-11" className={labelCls}>State *</label>
                <select id="agencyregister-field-11" value={form.state} onChange={set('state')} className={inputCls}>
                  <option value="">Select state</option>
                  {INDIAN_STATES.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="agencyregister-field-12" className={labelCls}>Fleet Size</label>
                <input id="agencyregister-field-12" type="number" min="0" value={form.fleet_size} onChange={set('fleet_size')} className={inputCls} placeholder="10" />
              </div>
              <div className="col-span-2">
                <label htmlFor="agencyregister-field-13" className={labelCls}>Operating Routes <span className="text-slate-600 dark:text-slate-400 font-normal">(optional)</span></label>
                <input id="agencyregister-field-13" value={form.operating_routes} onChange={set('operating_routes')} className={inputCls} placeholder="Mumbai–Pune, Delhi–Agra" />
              </div>
            </div>
          </div>
        )}

        {/* Step 3: Bank Details */}
        {step === 3 && (
          <div className="bg-white dark:bg-slate-800 rounded-2xl p-5 shadow-sm space-y-4">
            <h2 className="text-base font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
              <CreditCard size={18} className="text-blue-600" />
              Bank Details
            </h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Payments will be credited to this account after each completed job.
            </p>
            <div>
              <label htmlFor="agencyregister-field-14" className={labelCls}>Bank Account Number *</label>
              <input id="agencyregister-field-14" value={form.bank_account} onChange={set('bank_account')} className={inputCls} placeholder="123456789012" inputMode="numeric" />
            </div>
            <div>
              <label htmlFor="agencyregister-field-15" className={labelCls}>IFSC Code *</label>
              <input id="agencyregister-field-15" value={form.ifsc_code} onChange={set('ifsc_code')} className={inputCls} placeholder="SBIN0001234" maxLength={11} style={{ textTransform: 'uppercase' }} />
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">11-character code (e.g. SBIN0001234)</p>
            </div>
          </div>
        )}

        {/* Step 4: Success */}
        {step === 4 && (
          <div className="bg-white dark:bg-slate-800 rounded-2xl p-8 shadow-sm text-center">
            <div className="w-16 h-16 rounded-full bg-green-100 dark:bg-green-900/30 flex items-center justify-center mx-auto mb-4">
              <CheckCircle2 size={32} className="text-green-600 dark:text-green-400" />
            </div>
            <h2 className="text-xl font-bold text-slate-800 dark:text-slate-100 mb-2">Registration Submitted!</h2>
            <p className="text-slate-500 dark:text-slate-400 text-sm mb-6">
              Your agency registration is under review. You'll be notified within 2-3 business days once approved.
            </p>
            <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100 mb-2 text-left">What happens next</h3>
            <ol className="text-left text-sm text-slate-600 dark:text-slate-300 space-y-3 mb-6 list-decimal list-inside">
              <li><span className="font-semibold">Approval:</span> our team reviews your agency details. Live jobs and payouts open after approval.</li>
              <li><span className="font-semibold">Free trial:</span> once approved, the agency owner starts your 14-day free trial from the Subscription page. No card is needed for the trial.</li>
            </ol>
            <div className="bg-blue-50 dark:bg-blue-900/20 rounded-xl p-4 text-sm text-blue-700 dark:text-blue-300 mb-6">
              📧 Check your email for confirmation and next steps.
            </div>
            <button
              onClick={() => navigate('/agency/dashboard')}
              className="w-full bg-blue-600 text-white py-3 rounded-xl font-semibold"
            >
              Open Agency Portal
            </button>
          </div>
        )}

        {/* Nav Buttons */}
        {step < 4 && (
          <div className="flex gap-3 mt-4">
            {step > 1 && (
              <button
                onClick={() => setStep(s => s - 1)}
                className="flex items-center gap-2 px-5 py-3 rounded-xl border border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-300 font-medium"
              >
                <ChevronLeft size={18} />
                Back
              </button>
            )}
            <button
              onClick={handleNext}
              disabled={submitting}
              className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl bg-blue-600 text-white font-semibold disabled:opacity-60"
            >
              {submitting ? 'Submitting...' : step === 3 ? 'Submit Application' : 'Continue'}
              {!submitting && <ChevronRight size={18} />}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

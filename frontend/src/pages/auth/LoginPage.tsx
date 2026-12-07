import { useState, useEffect } from 'react'
import { useNavigate, Link, useLocation } from 'react-router-dom'
import { ArrowRight, Building2, Eye, EyeOff, KeyRound, LogIn, MessageCircle, Phone, Send, Shield, Sparkles, Truck, UserCog, type LucideIcon } from 'lucide-react'
import { useMutation } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { authSupabaseApi } from '../../services/supabaseApi'
import { useAuthStore } from '../../stores/authStore'
import { emailOrLoginIdSchema, emailSchema, loginPasswordSchema, phoneInputSchema } from '../../utils/validators'
import { UserFacingError, toUserFacingErrorMessage } from '../../utils/userFacingError'
import { logger } from '../../utils/logger'
import { buildAuthReturnTo, storeAuthReturnTo, type AuthRouteState } from '../../utils/authReturnTo'
import { isSupabaseReachable } from '../../lib/supabase'
import { authSurfaceMethods } from '../../lib/authSurfaceMethods'
import GoogleSignInButton from '../../components/GoogleSignInButton'
import { useSendSignedInUserOn } from '../../hooks/useSendSignedInUserOn'
import { useLanguageStore } from '../../stores/languageStore'
import LanguageToggle from '../../components/LanguageToggle'

const features = [
  { icon: '📦', text: '3D Smart Packing' },
  { icon: '🚛', text: 'Route Optimization' },
  { icon: '📍', text: 'Live Trip Tracking' },
]

type AuthMode = 'otp' | 'password'
type LoginSurfaceMode = 'default' | 'driver' | 'agency' | 'office' | 'partner'

type SurfaceConfig = {
  badge: string
  icon: LucideIcon
  iconClasses: string
  title: string
  subtitle: string
  signupHref: string | null
  signupIntro: string
  signupAction: string
  supportText: string | null
  passwordHint: string
  showTrustBadges: boolean
}

// AUTH-7: Hindi copy for the driver login, used when the driver picks Hindi.
const DRIVER_SURFACE_HI: Partial<SurfaceConfig> = {
  badge: '🚚 ड्राइवर यात्राएं, कमाई और डिस्पैच',
  title: 'ड्राइवर लॉग इन',
  subtitle: 'लाइव यात्राएं, कमाई और डिलीवरी अपडेट देखें।',
  signupIntro: 'ड्राइवर के रूप में जुड़ना है?',
  signupAction: 'ड्राइवर पंजीकरण',
}

const SURFACE_CONFIG: Record<LoginSurfaceMode, SurfaceConfig> = {
  default: {
    badge: '',
    icon: LogIn,
    iconClasses: 'from-primary-500 to-primary-600 shadow-primary-500/30',
    title: 'Welcome Back',
    subtitle: 'Log in to your TruckOpti account',
    signupHref: '/signup',
    signupIntro: "Don't have an account?",
    signupAction: 'Create Account',
    supportText: null,
    passwordHint: 'Password sign-in accepts your registered email address or login ID.',
    showTrustBadges: true,
  },
  driver: {
    badge: '🚚 Driver trips, earnings, and dispatch access',
    icon: Truck,
    iconClasses: 'from-emerald-500 to-green-600 shadow-emerald-500/30',
    title: 'Driver Login',
    subtitle: 'Access live trips, earnings, and delivery updates.',
    signupHref: '/driver/register',
    signupIntro: 'Need to join as a driver?',
    signupAction: 'Register Driver',
    supportText: null,
    passwordHint: 'Password sign-in accepts your registered driver email address or login ID when enabled.',
    showTrustBadges: true,
  },
  agency: {
    badge: '🏢 Agency fleet, jobs, and billing access',
    icon: Building2,
    iconClasses: 'from-sky-500 to-indigo-600 shadow-sky-500/30',
    title: 'Agency Login',
    subtitle: 'Manage fleet operations, drivers, jobs, and billing in one place.',
    signupHref: '/agency/register',
    signupIntro: 'New transport agency?',
    signupAction: 'Register Agency',
    supportText: null,
    passwordHint: 'Password sign-in accepts your registered agency email address or login ID when enabled.',
    showTrustBadges: true,
  },
  office: {
    badge: '🛡️ Backoffice, demo, and reviewer workspace access',
    icon: UserCog,
    iconClasses: 'from-slate-700 to-slate-900 shadow-slate-700/30',
    title: 'Office Login',
    subtitle: 'Access admin, operations, demo, and reviewer workflows.',
    signupHref: null,
    signupIntro: '',
    signupAction: '',
    supportText: 'Office, reviewer, and demo accounts are provisioned by TruckOpti admins. Use your registered email address or login ID once the account is ready.',
    passwordHint: 'Password sign-in accepts your registered office, reviewer, or demo email address or login ID.',
    showTrustBadges: false,
  },
  partner: {
    badge: '🔗 Partner and reseller access',
    icon: KeyRound,
    iconClasses: 'from-indigo-600 to-violet-700 shadow-indigo-600/30',
    title: 'Partner Login',
    subtitle: 'Use your provisioned partner or reviewer account to access TruckOpti.',
    signupHref: null,
    signupIntro: '',
    signupAction: '',
    supportText: 'Partner accounts are provisioned by TruckOpti. Use your registered email address or login ID when the account is ready.',
    passwordHint: 'Password sign-in accepts your partner or reviewer email address or login ID.',
    showTrustBadges: false,
  },
}

const resolveSurfaceMode = (requestedMode: string | null, returnTo: string | null): LoginSurfaceMode => {
  if (requestedMode === 'driver') return 'driver'
  if (requestedMode === 'agency') return 'agency'
  if (requestedMode === 'partner') return 'partner'
  if (requestedMode === 'admin' || requestedMode === 'office') return 'office'

  if (returnTo?.startsWith('/driver')) return 'driver'
  if (returnTo?.startsWith('/agency')) return 'agency'
  if (returnTo?.startsWith('/admin')) return 'office'

  return 'default'
}

export default function LoginPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const { setPendingPhone } = useAuthStore()
  // AUTH-2: the return path comes only from router state (the driver and agency register pages
  // pass it). Save it for every method (Google returns through the callback); with no state,
  // clear any path saved by an earlier visit so a plain Login is not relabelled or redirected.
  // This effect runs before useSendSignedInUserOn's, which uses the path up for a signed-in user.
  const returnTo = buildAuthReturnTo(location.state as AuthRouteState)
  useEffect(() => {
    storeAuthReturnTo(returnTo)
  }, [returnTo])
  useSendSignedInUserOn(returnTo)
  const requestedMode = new URLSearchParams(location.search).get('mode')
  const surfaceMode = resolveSurfaceMode(requestedMode, returnTo)
  const { language } = useLanguageStore()
  const surface: SurfaceConfig = surfaceMode === 'driver' && language === 'hi'
    ? { ...SURFACE_CONFIG.driver, ...DRIVER_SURFACE_HI }
    : SURFACE_CONFIG[surfaceMode]
  const SurfaceIcon = surface.icon
  const modeParam = surfaceMode === 'default' ? '' : `?mode=${surfaceMode === 'office' ? 'admin' : surfaceMode}`
  // Canonical method availability (TO-123): every surface renders only the
  // methods the capability model calls enabled, so an unconfigured or
  // intentionally disabled method is never suggested to users.
  const isEmailOtpEnabled = authSurfaceMethods.emailOtp.enabled
  const isPhoneOtpEnabled = authSurfaceMethods.phoneOtp.enabled
  const isPasswordEnabled = authSurfaceMethods.officePassword.enabled
  const isGoogleEnabled = authSurfaceMethods.google.enabled
  const hasCloudMethod = authSurfaceMethods.hasCloudMethod
  const hasOtpChannel = isEmailOtpEnabled || isPhoneOtpEnabled
  // No cloud method and no office password: an honest maintenance state with a
  // clearly separate device-local workspace is the only usable path.
  const hasNoUsableMethod = !hasCloudMethod && !isPasswordEnabled
  const [authMode, setAuthMode] = useState<AuthMode>(
    isPasswordEnabled && (!hasOtpChannel || surfaceMode === 'office' || surfaceMode === 'partner') ? 'password' : 'otp'
  )
  const [contact, setContact] = useState('')
  const [contactError, setContactError] = useState('')
  const [passwordIdentifier, setPasswordIdentifier] = useState('')
  const [emailError, setEmailError] = useState('')
  const [password, setPassword] = useState('')
  const [passwordError, setPasswordError] = useState('')
  const [channel, setChannel] = useState<'sms' | 'whatsapp' | 'email'>(
    isEmailOtpEnabled ? 'email' : isPhoneOtpEnabled ? 'sms' : 'email'
  )
  const [focusedField, setFocusedField] = useState<string | null>(null)
  const [currentFeature, setCurrentFeature] = useState(0)
  const [isPasswordVisible, setIsPasswordVisible] = useState(false)
  // Offline-first: offer device setup when the backend cannot be reached.
  // AUTH-12: check again when the browser comes back online, so the offer goes away.
  const [backendDown, setBackendDown] = useState(false)
  useEffect(() => {
    let cancelled = false
    const check = () => {
      isSupabaseReachable().then((ok) => { if (!cancelled) setBackendDown(!ok) })
    }
    check()
    window.addEventListener('online', check)
    return () => {
      cancelled = true
      window.removeEventListener('online', check)
    }
  }, [])
  // AUTH-12: the device workspace is an agency workspace, so drivers, office and partner
  // logins are not offered it.
  const offersDeviceWorkspace = surfaceMode === 'default' || surfaceMode === 'agency'
  const availableOtpChannelCount = (isEmailOtpEnabled ? 1 : 0) + (isPhoneOtpEnabled ? 2 : 0)

  // Rotate features
  useEffect(() => {
    const interval = setInterval(() => {
      setCurrentFeature(prev => (prev + 1) % features.length)
    }, 3000)
    return () => clearInterval(interval)
  }, [])

  useEffect(() => {
    document.title = `${surface.title} - TruckOpti`
  }, [surface.title])

  useEffect(() => {
    if (!hasOtpChannel && isPasswordEnabled) {
      setAuthMode('password')
      return
    }

    if (!isPasswordEnabled) {
      setAuthMode('otp')
      return
    }

    if (surfaceMode === 'office' || surfaceMode === 'partner') {
      setAuthMode('password')
    }
  }, [surfaceMode, hasOtpChannel, isPasswordEnabled])

  useEffect(() => {
    if (!isPhoneOtpEnabled && channel !== 'email') {
      setChannel('email')
      return
    }

    if (!isEmailOtpEnabled && channel === 'email' && isPhoneOtpEnabled) {
      setChannel('sms')
    }
  }, [channel, isEmailOtpEnabled, isPhoneOtpEnabled])

  // Clear input when channel changes
  useEffect(() => {
    setContact('')
    setContactError('')
  }, [channel])

  useEffect(() => {
    setContactError('')
    setEmailError('')
    setPasswordError('')
  }, [authMode])

  const sendOTPMutation = useMutation({
    mutationFn: async () => {
      if (channel === 'email') {
        if (!isEmailOtpEnabled) {
          throw new UserFacingError('')
        }
        await authSupabaseApi.signInWithEmail(contact)
        return { success: true, channel: 'email' }
      } else {
        if (!isPhoneOtpEnabled) {
          throw new UserFacingError('')
        }

        // Format phone with country code for Supabase
        const formattedPhone = contact.startsWith('+') ? contact : `+91${contact}`
        await authSupabaseApi.signInWithPhone(formattedPhone, channel as 'sms' | 'whatsapp')
        return { success: true, channel }
      }
    },
    onSuccess: (data) => {
      setPendingPhone(contact)
      const channelLabel = data.channel === 'email' ? 'Email' : data.channel === 'whatsapp' ? 'WhatsApp' : 'SMS'
      const successMsg = data.channel === 'email'
        ? ('OTP sent to email')
        : (`OTP sent via ${channelLabel}`)
      toast.success(successMsg, {
        icon: data.channel === 'email' ? '📧' : '📱',
        duration: 3000
      })
      navigate('/otp', { state: { channel, contact, returnTo, mode: surfaceMode === 'default' ? undefined : (surfaceMode === 'office' ? 'admin' : surfaceMode) } })
    },
    onError: (error: unknown) => {
      logger.error('[LoginPage] OTP error:', error)
      const errorMsg = toUserFacingErrorMessage(error, 'Failed to send OTP. Please try again.')
      toast.error(errorMsg)
    }
  })

  const passwordLoginMutation = useMutation({
    mutationFn: async () => authSupabaseApi.signInWithEmailPassword(passwordIdentifier, password),
    onSuccess: () => {
      storeAuthReturnTo(returnTo)
      navigate('/auth/callback', { replace: true })
    },
    onError: (error: unknown) => {
      logger.error('[LoginPage] Password login error:', error)
      toast.error(toUserFacingErrorMessage(error, 'Failed to sign in with password. Please try again.'))
    },
  })

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()

    if (authMode === 'password') {
      const identifierResult = emailOrLoginIdSchema.safeParse(passwordIdentifier)
      if (!identifierResult.success) {
        setEmailError(identifierResult.error.issues[0]?.message || 'Invalid email address or login ID')
        return
      }

      const passwordResult = loginPasswordSchema.safeParse(password)
      if (!passwordResult.success) {
        setPasswordError(passwordResult.error.issues[0]?.message || 'Invalid password')
        return
      }

      setEmailError('')
      setPasswordError('')
      passwordLoginMutation.mutate()
      return
    }

    // Validate based on channel
    if (channel === 'email') {
      const result = emailSchema.safeParse(contact)
      if (!result.success) {
        setContactError(result.error.issues[0]?.message || 'Invalid email address')
        return
      }
    } else {
      // Validate phone number with Zod
      const result = phoneInputSchema.safeParse(contact)
      if (!result.success) {
        setContactError(result.error.issues[0]?.message || 'Invalid phone number')
        return
      }
    }

    setContactError('')
    sendOTPMutation.mutate()
  }

  const handleContactChange = (value: string) => {
    if (channel === 'email') {
      setContact(value)
      // Clear error when user starts typing
      if (contactError && value.length > 0) {
        setContactError('')
      }
      return
    }

    const digits = value.replace(/\D/g, '').slice(0, 10)
    setContact(digits)

    // Clear error when user starts typing
    if (contactError && digits.length > 0) {
      setContactError('')
    }

    // Validate on complete
    if (digits.length === 10) {
      const result = phoneInputSchema.safeParse(digits)
      if (!result.success) {
        setContactError(result.error.issues[0]?.message || 'Invalid phone number')
      } else {
        setContactError('')
      }
    }
  }

  const isOtpChannelAvailable = channel === 'email' ? isEmailOtpEnabled : isPhoneOtpEnabled

  const isContactValid = authMode === 'otp' && isOtpChannelAvailable && (channel === 'email'
    ? emailSchema.safeParse(contact).success
    : phoneInputSchema.safeParse(contact).success)

  const isPasswordLoginValid = emailOrLoginIdSchema.safeParse(passwordIdentifier).success && loginPasswordSchema.safeParse(password).success

  // Format phone number for display (only for phone inputs)
  const formatPhone = (value: string) => {
    if (channel === 'email') return value
    if (value.length <= 5) return value
    return `${value.slice(0, 5)} ${value.slice(5)}`
  }

  const activeBadgeText = surfaceMode === 'default'
    ? `${features[currentFeature].icon} ${features[currentFeature].text}`
    : surface.badge

  const modeNotice = !isPasswordEnabled && (surfaceMode === 'office' || surfaceMode === 'partner')
    ? surfaceMode === 'office'
      ? 'Password sign-in is not available for office accounts yet. Ask your TruckOpti administrator for access.'
      : 'Password sign-in is not available for partner accounts yet. Ask your TruckOpti contact for access.'
    : null

  return (
    <div className="p-6 animate-fade-in">
      {/* Animated Feature Badge */}
      <div className="flex justify-center mb-6">
        <div className="inline-flex items-center gap-2 px-4 py-2 bg-gradient-to-r from-primary-50 to-saffron/10 dark:from-primary-900/30 dark:to-saffron/10 rounded-full border border-primary-100 dark:border-primary-800 animate-scale-in">
          <Sparkles className="w-4 h-4 text-saffron animate-pulse" />
          <span className="text-sm font-medium text-primary-700 dark:text-primary-300 transition-all duration-500">
            {activeBadgeText}
          </span>
        </div>
      </div>

      {/* Header */}
      <div className="text-center mb-8">
        {surfaceMode === 'driver' && (
          <div className="flex justify-end mb-2"><LanguageToggle /></div>
        )}
        <div className={`w-14 h-14 bg-gradient-to-br ${surface.iconClasses} rounded-2xl flex items-center justify-center mx-auto mb-4 shadow-lg`}>
          <SurfaceIcon className="w-7 h-7 text-white" />
        </div>
        <h2 className="text-2xl font-bold text-slate-900 dark:text-white mb-2">
          {surface.title}
        </h2>
        <p className="text-slate-500 dark:text-slate-400">
          {surface.subtitle}
        </p>
        {modeNotice && (
          <p className="mt-3 text-xs font-medium text-amber-600 dark:text-amber-400">
            {modeNotice}
          </p>
        )}
      </div>

      {isPasswordEnabled && hasOtpChannel && (
        <div className="animate-slide-up mb-6" style={{ animationDelay: '75ms' }}>
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
            Choose sign-in method
          </label>
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setAuthMode('otp')}
              aria-pressed={authMode === 'otp'}
              className={`relative flex items-center justify-center gap-2 py-3 px-3 rounded-xl border-2 transition-all duration-300 ${authMode === 'otp'
                ? 'border-primary-600 bg-primary-50 dark:bg-primary-900/30 text-primary-600 shadow-lg shadow-primary-500/20'
                : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:border-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
            >
              <Send className="w-4 h-4" />
              <span className="font-medium text-sm">OTP</span>
            </button>
            <button
              type="button"
              onClick={() => setAuthMode('password')}
              aria-pressed={authMode === 'password'}
              className={`relative flex items-center justify-center gap-2 py-3 px-3 rounded-xl border-2 transition-all duration-300 ${authMode === 'password'
                ? 'border-slate-900 bg-slate-900 text-white shadow-lg shadow-slate-900/20 dark:border-slate-200 dark:bg-slate-100 dark:text-slate-900'
                : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:border-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
            >
              <KeyRound className="w-4 h-4" />
              <span className="font-medium text-sm">Password</span>
            </button>
          </div>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
            {authMode === 'password'
              ? surface.passwordHint
              : 'We send a one-time code to your email or phone.'}
          </p>
        </div>
      )}

      {/* No usable method: honest maintenance state with a separate local workspace */}
      {hasNoUsableMethod ? (
        <div
          className="animate-slide-up mb-6 p-4 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-2xl"
          role="status"
        >
          <p className="text-sm font-medium text-amber-800 dark:text-amber-200 text-center">
            Sign-in is being set up and is not available right now.
          </p>
          <p className="mt-1 text-xs text-amber-700 dark:text-amber-300 text-center">
            You can still use TruckOpti on this device in the meantime.
          </p>
          <button onClick={() => navigate('/local-start')} className="btn btn-primary w-full mt-3">
            Start using TruckOpti on this device
          </button>
        </div>
      ) : authMode === 'password' || hasOtpChannel ? (
      <form onSubmit={handleSubmit} className="space-y-6">
        {authMode === 'password' ? (
          <>
            <div className="animate-slide-up" style={{ animationDelay: '100ms' }}>
              <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
                Email or Login ID
              </label>
              <div className={`relative transition-all duration-300 ${focusedField === 'password-email' ? 'scale-[1.02]' : ''}`}>
                <input
                  type="text"
                  inputMode="email"
                  autoComplete="username"
                  value={passwordIdentifier}
                  onChange={(event) => {
                    setPasswordIdentifier(event.target.value)
                    if (emailError) setEmailError('')
                  }}
                  onFocus={() => setFocusedField('password-email')}
                  onBlur={() => setFocusedField(null)}
                  placeholder="your@email.com or login ID"
                  className={`input text-lg tracking-wide font-medium ${emailError ? 'border-red-500 focus:border-red-500 focus:ring-red-500' : ''}`}
                  autoFocus
                  aria-invalid={!!emailError}
                  aria-describedby={emailError ? 'login-identifier-error' : undefined}
                />
              </div>
              {emailError ? (
                <p id="login-identifier-error" role="alert" className="mt-2 text-sm text-red-500 flex items-center gap-1">
                  <span>⚠️</span>
                  {emailError}
                </p>
              ) : (
                <p className="mt-2 text-xs text-slate-500 flex items-center gap-1">
                  <Shield className="w-3 h-3" />
                  Use the registered email address or assigned login ID connected to your TruckOpti account.
                </p>
              )}
            </div>

            <div className="animate-slide-up" style={{ animationDelay: '150ms' }}>
              <div className="flex items-center justify-between mb-2">
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">
                  Password
                </label>
                <Link to={`/forgot-password${modeParam}`} className="text-xs font-medium text-primary-600 hover:text-primary-700 hover:underline">
                  Forgot password?
                </Link>
              </div>
              <div className={`relative transition-all duration-300 ${focusedField === 'password' ? 'scale-[1.02]' : ''}`}>
                <div className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none">
                  <KeyRound className="w-5 h-5" />
                </div>
                <input
                  type={isPasswordVisible ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value)
                    if (passwordError) setPasswordError('')
                  }}
                  onFocus={() => setFocusedField('password')}
                  onBlur={() => setFocusedField(null)}
                  placeholder="Enter your password"
                  className={`input pl-12 pr-12 text-lg tracking-wide font-medium ${passwordError ? 'border-red-500 focus:border-red-500 focus:ring-red-500' : ''}`}
                  aria-invalid={!!passwordError}
                  aria-describedby={passwordError ? 'login-password-error' : undefined}
                />
                <button
                  type="button"
                  onClick={() => setIsPasswordVisible((current) => !current)}
                  aria-label="Show password"
                  aria-pressed={isPasswordVisible}
                  className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
                >
                  {isPasswordVisible ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                </button>
              </div>
              {passwordError ? (
                <p id="login-password-error" role="alert" className="mt-2 text-sm text-red-500 flex items-center gap-1">
                  <span>⚠️</span>
                  {passwordError}
                </p>
              ) : (
                <p className="mt-2 text-xs text-slate-500 flex items-center gap-1">
                  <KeyRound className="w-3 h-3" />
                  Enter the password currently tied to this TruckOpti account.
                </p>
              )}
            </div>
          </>
        ) : hasOtpChannel ? (
          <>
            <div className="animate-slide-up" style={{ animationDelay: '100ms' }}>
              <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
                {channel === 'email' ? 'Email Address' : 'Mobile Number'}
              </label>
              <div className={`relative transition-all duration-300 ${focusedField === 'contact' ? 'scale-[1.02]' : ''}`}>
                {channel !== 'email' && (
                  <div className="absolute left-4 top-1/2 -translate-y-1/2 flex items-center gap-2 text-slate-500 pointer-events-none">
                    <span className="text-lg">🇮🇳</span>
                    <span className="font-semibold text-slate-700 dark:text-slate-300">+91</span>
                    <div className="w-px h-5 bg-slate-300 dark:bg-slate-600" />
                  </div>
                )}
                <input
                  type={channel === 'email' ? 'email' : 'tel'}
                  inputMode={channel === 'email' ? 'email' : 'numeric'}
                  autoComplete={channel === 'email' ? 'email' : 'tel'}
                  value={channel === 'email' ? contact : formatPhone(contact)}
                  onChange={(event) => handleContactChange(event.target.value)}
                  onFocus={() => setFocusedField('contact')}
                  onBlur={() => setFocusedField(null)}
                  placeholder={channel === 'email' ? 'your@email.com' : '98765 43210'}
                  className={`input ${channel !== 'email' ? 'pl-[105px]' : ''} text-lg tracking-wide font-medium ${contactError ? 'border-red-500 focus:border-red-500 focus:ring-red-500' : ''}`}
                  autoFocus
                  aria-label={channel === 'email' ? 'Enter your email address' : 'Enter your 10-digit mobile number'}
                  aria-invalid={!!contactError}
                  aria-describedby={contactError ? 'login-contact-error' : undefined}
                />
                {contact.length === 10 && !contactError && channel !== 'email' && (
                  <div className="absolute right-4 top-1/2 -translate-y-1/2 text-green-500 animate-scale-in">
                    <Shield className="w-5 h-5" />
                  </div>
                )}
              </div>
              {contactError ? (
                <p id="login-contact-error" role="alert" className="mt-2 text-sm text-red-500 flex items-center gap-1">
                  <span>⚠️</span>
                  {contactError}
                </p>
              ) : (
                <p className="mt-2 text-xs text-slate-500 flex items-center gap-1">
                  <Shield className="w-3 h-3" />
                  {channel === 'email' ? 'Your email is secure and never shared.' : 'Your number is secure and never shared.'}
                </p>
              )}
            </div>

            <div className="animate-slide-up" style={{ animationDelay: '200ms' }}>
              <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
                Receive OTP via
              </label>
              <div className={`grid gap-3 ${availableOtpChannelCount >= 3 ? 'grid-cols-3' : availableOtpChannelCount === 2 ? 'grid-cols-2' : 'grid-cols-1'}`}>
                {isEmailOtpEnabled && (
                  <button
                    type="button"
                    onClick={() => setChannel('email')}
                    className={`relative flex items-center justify-center gap-2 py-4 px-2 rounded-xl border-2 transition-all duration-300 ripple ${channel === 'email'
                      ? 'border-blue-600 bg-blue-50 dark:bg-blue-900/30 text-blue-600 shadow-lg shadow-blue-500/20 scale-[1.02]'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:border-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    aria-pressed={channel === 'email'}
                  >
                    <Send className={`w-4 h-4 ${channel === 'email' ? 'animate-bounce-subtle' : ''}`} />
                    <span className="font-medium text-sm">Email</span>
                    {channel === 'email' && (
                      <span className="absolute -top-1 -right-1 w-4 h-4 bg-blue-600 rounded-full flex items-center justify-center animate-scale-in">
                        <span className="text-white text-xs">✓</span>
                      </span>
                    )}
                  </button>
                )}
                {isPhoneOtpEnabled && (
                  <>
                    <button
                      type="button"
                      onClick={() => setChannel('whatsapp')}
                      className={`relative flex items-center justify-center gap-2 py-4 px-2 rounded-xl border-2 transition-all duration-300 ripple ${channel === 'whatsapp'
                        ? 'border-green-600 bg-green-50 dark:bg-green-900/30 text-green-600 shadow-lg shadow-green-500/20 scale-[1.02]'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:border-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      aria-pressed={channel === 'whatsapp'}
                    >
                      <MessageCircle className={`w-4 h-4 ${channel === 'whatsapp' ? 'animate-bounce-subtle' : ''}`} />
                      <span className="font-medium text-sm">WhatsApp</span>
                      {channel === 'whatsapp' && (
                        <span className="absolute -top-1 -right-1 w-4 h-4 bg-green-600 rounded-full flex items-center justify-center animate-scale-in">
                          <span className="text-white text-xs">✓</span>
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setChannel('sms')}
                      className={`relative flex items-center justify-center gap-2 py-4 px-2 rounded-xl border-2 transition-all duration-300 ripple ${channel === 'sms'
                        ? 'border-primary-600 bg-primary-50 dark:bg-primary-900/30 text-primary-600 shadow-lg shadow-primary-500/20 scale-[1.02]'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:border-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      aria-pressed={channel === 'sms'}
                    >
                      <Phone className={`w-4 h-4 ${channel === 'sms' ? 'animate-bounce-subtle' : ''}`} />
                      <span className="font-medium text-sm">SMS</span>
                      {channel === 'sms' && (
                        <span className="absolute -top-1 -right-1 w-4 h-4 bg-primary-600 rounded-full flex items-center justify-center animate-scale-in">
                          <span className="text-white text-xs">✓</span>
                        </span>
                      )}
                    </button>
                  </>
                )}
              </div>
              {!isPhoneOtpEnabled && isEmailOtpEnabled && (
                <p className="mt-2 text-xs text-slate-500">
                  Phone sign-in is not available yet — we will email your code.
                </p>
              )}
              {!isEmailOtpEnabled && isPhoneOtpEnabled && (
                <p className="mt-2 text-xs text-slate-500">
                  Email sign-in is not available yet — we will text your code.
                </p>
              )}
            </div>
          </>
        ) : null}

        {/* Submit Button */}
        <button
          type="submit"
          disabled={authMode === 'password'
            ? !isPasswordLoginValid || passwordLoginMutation.isPending
            : !isContactValid || sendOTPMutation.isPending}
          className="btn btn-primary w-full text-base shadow-lg shadow-primary-500/30 hover:shadow-xl hover:shadow-primary-500/40 transition-all duration-300 animate-slide-up disabled:shadow-none"
          style={{ animationDelay: '300ms' }}
        >
          {authMode === 'password' ? (passwordLoginMutation.isPending ? (
            <>
              <div className="spinner w-5 h-5" />
              <span>Signing you in...</span>
            </>
          ) : (
            <>
              <span>Sign In with Password</span>
              <ArrowRight className="w-5 h-5 group-hover:translate-x-1 transition-transform" />
            </>
          )) : sendOTPMutation.isPending ? (
            <>
              <div className="spinner w-5 h-5" />
              <span>Sending OTP...</span>
            </>
          ) : (
            <>
              <span>{channel === 'email' ? 'Send Email OTP' : 'Get OTP'}</span>
              <ArrowRight className="w-5 h-5 group-hover:translate-x-1 transition-transform" />
            </>
          )}
        </button>
      </form>
      ) : null}

      {/* Google sign-in (trusted Supabase OAuth) — shown only when enabled */}
      {isGoogleEnabled && (
        <>
          <div className="relative my-8 animate-fade-in" style={{ animationDelay: '400ms' }}>
            <div className="absolute inset-0 flex items-center">
              <div className="w-full border-t border-slate-200 dark:border-slate-700" />
            </div>
            <div className="relative flex justify-center text-sm">
              <span className="px-4 bg-white dark:bg-slate-800 text-slate-500">
                Or continue with
              </span>
            </div>
          </div>
          <GoogleSignInButton label="Continue with Google" />
        </>
      )}

      {/* Offline-first entry: shown only when the backend is unreachable and
          another sign-in method is offered (the no-method state carries its
          own device-local workspace entry) */}
      {backendDown && !hasNoUsableMethod && offersDeviceWorkspace && (
        <button
          onClick={() => navigate('/local-start')}
          className="btn w-full mt-4 border-2 border-dashed border-blue-300 bg-blue-50 text-blue-800 hover:bg-blue-100 transition-all duration-300"
        >
          <span>Continue offline on this device — no internet needed</span>
        </button>
      )}

      {surface.showTrustBadges ? (
        <div className="mt-8 flex items-center justify-center gap-6 text-slate-600 dark:text-slate-400 animate-fade-in" style={{ animationDelay: '600ms' }}>
          <div className="flex items-center gap-1 text-xs">
            <Shield className="w-4 h-4" />
            <span>Secure</span>
          </div>
          <div className="flex items-center gap-1 text-xs">
            <Truck className="w-4 h-4" />
            <span>Fleet Workflows</span>
          </div>
          <div className="flex items-center gap-1 text-xs">
            <span>🇮🇳</span>
            <span>Made in India</span>
          </div>
        </div>
      ) : surface.supportText ? (
        <div className="mt-8 p-4 bg-slate-50 dark:bg-slate-900/40 border border-slate-200 dark:border-slate-700 rounded-2xl animate-fade-in" style={{ animationDelay: '600ms' }}>
          <p className="text-sm text-slate-600 dark:text-slate-300 text-center">
            {surface.supportText}
          </p>
        </div>
      ) : null}

      {surface.signupHref && (
        <div className="mt-6 text-center animate-fade-in" style={{ animationDelay: '650ms' }}>
          <p className="text-slate-500 dark:text-slate-400">
            {surface.signupIntro}{' '}
            <Link to={surface.signupHref} state={returnTo ? { from: { pathname: returnTo } } : undefined} className="text-primary-600 hover:text-primary-700 font-semibold hover:underline">
              {surface.signupAction}
            </Link>
          </p>
        </div>
      )}

      {/* Terms */}
      <p className="mt-4 text-center text-xs text-slate-500 dark:text-slate-400 animate-fade-in" style={{ animationDelay: '700ms' }}>
        By continuing, you agree to our{' '}
        <Link to="/terms" className="text-primary-600 hover:underline font-medium">Terms</Link>
        {' '}and{' '}
        <Link to="/privacy" className="text-primary-600 hover:underline font-medium">Privacy Policy</Link>
      </p>
    </div>
  )
}

import { useState, useEffect } from 'react'
import { useNavigate, useLocation, Link } from 'react-router-dom'
import { ArrowRight, Eye, EyeOff, KeyRound, Send, Shield, Sparkles, UserPlus } from 'lucide-react'
import { useMutation } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { authSupabaseApi } from '../../services/supabaseApi'
import { useAuthStore } from '../../stores/authStore'
import { emailSchema, passwordSchema } from '../../utils/validators'
import { UserFacingError, toUserFacingErrorMessage } from '../../utils/userFacingError'
import { authSurfaceMethods } from '../../lib/authSurfaceMethods'
import GoogleSignInButton from '../../components/GoogleSignInButton'
import { useSendSignedInUserOn } from '../../hooks/useSendSignedInUserOn'
import { buildAuthReturnTo, storeAuthReturnTo, type AuthRouteState } from '../../utils/authReturnTo'

const features = [
  { icon: '📦', text: '3D Smart Packing' },
  { icon: '🚛', text: 'Route Optimization' },
  { icon: '📍', text: 'Live Trip Tracking' },
]

type SignupMode = 'otp' | 'password'

export default function SignupPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const { setPendingPhone } = useAuthStore()
  // AUTH-2: the return path comes only from router state; save it, or clear a path saved by an
  // earlier visit, before useSendSignedInUserOn runs.
  const returnTo = buildAuthReturnTo(location.state as AuthRouteState)
  useEffect(() => {
    storeAuthReturnTo(returnTo)
  }, [returnTo])
  useSendSignedInUserOn(returnTo)
  // AUTH-10: keep the return path on every link out of signup.
  const returnState = returnTo ? { from: { pathname: returnTo } } : undefined
  // Canonical method availability (TO-123): the signup surface renders only
  // the methods the capability model calls enabled.
  const isEmailOtpEnabled = authSurfaceMethods.emailOtp.enabled
  const isPasswordEnabled = authSurfaceMethods.officePassword.enabled
  const isGoogleEnabled = authSurfaceMethods.google.enabled
  const hasSignupMethod = isEmailOtpEnabled || isPasswordEnabled
  const hasNoUsableMethod = !hasSignupMethod && !isGoogleEnabled
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [emailError, setEmailError] = useState('')
  const [password, setPassword] = useState('')
  const [passwordError, setPasswordError] = useState('')
  const [signupMode, setSignupMode] = useState<SignupMode>(isEmailOtpEnabled ? 'otp' : 'password')
  const [isFocused, setIsFocused] = useState<string | null>(null)
  const [currentFeature, setCurrentFeature] = useState(0)
  const [isPasswordVisible, setIsPasswordVisible] = useState(false)

  // Rotate features
  useEffect(() => {
    const interval = setInterval(() => {
      setCurrentFeature(prev => (prev + 1) % features.length)
    }, 3000)
    return () => clearInterval(interval)
  }, [])

  useEffect(() => {
    document.title = 'Sign Up - TruckOpti'
  }, [])

  useEffect(() => {
    if (!isEmailOtpEnabled && isPasswordEnabled) {
      setSignupMode('password')
    }
  }, [isEmailOtpEnabled, isPasswordEnabled])

  useEffect(() => {
    setEmailError('')
    setPasswordError('')
  }, [signupMode])

  const signupMutation = useMutation({
    mutationFn: async () => {
      if (signupMode === 'password') {
        const data = await authSupabaseApi.signUpWithEmailPassword(email, password, name)
        return { mode: 'password' as const, data }
      }

      if (!isEmailOtpEnabled) {
        throw new UserFacingError('Email signup is disabled. Please use Google sign up.')
      }

      await authSupabaseApi.signUpWithEmail(email, name)
      return { mode: 'otp' as const }
    },
    onSuccess: (result) => {
      if (result.mode === 'password') {
        setPendingPhone(null)

        if (result.data.session) {
          toast.success('Account created. Completing sign in...')
          navigate('/auth/callback', { replace: true })
          return
        }

        toast.success('Account created. Check your email to confirm your new password.')
        navigate('/login', { replace: true, state: returnState })
        return
      }

      setPendingPhone(email)
      toast.success('Verification code sent to your email 📧', { duration: 3000 })
      navigate('/otp', { state: { channel: 'email', contact: email, isSignup: true, returnTo } })
    },
    onError: (error: unknown) => {
      toast.error(toUserFacingErrorMessage(error, 'Failed to create account'))
    }
  })

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()

    const result = emailSchema.safeParse(email)
    if (!result.success) {
      setEmailError(result.error.issues[0]?.message || 'Invalid email address')
      return
    }

    if (signupMode === 'password') {
      const passwordResult = passwordSchema.safeParse(password)
      if (!passwordResult.success) {
        setPasswordError(passwordResult.error.issues[0]?.message || 'Invalid password')
        return
      }
    } else if (!isEmailOtpEnabled) {
      toast.error('Email signup is disabled. Please use Google sign up.')
      return
    }

    setEmailError('')
    setPasswordError('')
    signupMutation.mutate()
  }

  const isEmailValid = emailSchema.safeParse(email).success
  const isPasswordValid = passwordSchema.safeParse(password).success

  return (
    <div className="p-6 animate-fade-in">
      {/* Animated Feature Badge */}
      <div className="flex justify-center mb-6">
        <div className="inline-flex items-center gap-2 px-4 py-2 bg-gradient-to-r from-primary-50 to-saffron/10 dark:from-primary-900/30 dark:to-saffron/10 rounded-full border border-primary-100 dark:border-primary-800 animate-scale-in">
          <Sparkles className="w-4 h-4 text-saffron animate-pulse" />
          <span className="text-sm font-medium text-primary-700 dark:text-primary-300 transition-all duration-500">
            {features[currentFeature].icon} {features[currentFeature].text}
          </span>
        </div>
      </div>

      {/* Header */}
      <div className="text-center mb-8">
        <div className="w-14 h-14 bg-gradient-to-br from-green-500 to-emerald-600 rounded-2xl flex items-center justify-center mx-auto mb-4 shadow-lg shadow-green-500/30">
          <UserPlus className="w-7 h-7 text-white" />
        </div>
        <h2 className="text-2xl font-bold text-slate-900 dark:text-white mb-2">
          Create Your Account
        </h2>
        <p className="text-slate-500 dark:text-slate-400">
          Plan, dispatch, and track logistics workflows in one place 🇮🇳
        </p>
      </div>

      {isPasswordEnabled && isEmailOtpEnabled && (
        <div className="animate-slide-up mb-6" style={{ animationDelay: '75ms' }}>
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
            Choose signup method
          </label>
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setSignupMode('otp')}
              aria-pressed={signupMode === 'otp'}
              className={`relative flex items-center justify-center gap-2 py-3 px-3 rounded-xl border-2 transition-all duration-300 ${signupMode === 'otp'
                ? 'border-primary-600 bg-primary-50 dark:bg-primary-900/30 text-primary-600 shadow-lg shadow-primary-500/20'
                : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:border-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'}`}
            >
              <Send className="w-4 h-4" />
              <span className="font-medium text-sm">Email OTP</span>
            </button>
            <button
              type="button"
              onClick={() => setSignupMode('password')}
              aria-pressed={signupMode === 'password'}
              className={`relative flex items-center justify-center gap-2 py-3 px-3 rounded-xl border-2 transition-all duration-300 ${signupMode === 'password'
                ? 'border-slate-900 bg-slate-900 text-white shadow-lg shadow-slate-900/20 dark:border-slate-200 dark:bg-slate-100 dark:text-slate-900'
                : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:border-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'}`}
            >
              <KeyRound className="w-4 h-4" />
              <span className="font-medium text-sm">Password</span>
            </button>
          </div>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
            {signupMode === 'password'
              ? 'Password signup assigns a login ID automatically and shows it in your profile after sign-in.'
              : 'We send a one-time code to your email to confirm your account.'}
          </p>
        </div>
      )}

      {/* Honest state when no email/password signup method is enabled */}
      {!hasSignupMethod && (
        <div
          className="animate-slide-up mb-6 p-4 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-2xl"
          role="status"
        >
          {hasNoUsableMethod ? (
            <>
              <p className="text-sm font-medium text-amber-800 dark:text-amber-200 text-center">
                Sign-up is being set up and is not available right now.
              </p>
              <p className="mt-1 text-xs text-amber-700 dark:text-amber-300 text-center">
                You can still use TruckOpti on this device in the meantime.
              </p>
              <button onClick={() => navigate('/local-start')} className="btn btn-primary w-full mt-3">
                Start using TruckOpti on this device
              </button>
            </>
          ) : (
            <p className="text-sm font-medium text-amber-800 dark:text-amber-200 text-center">
              Email signup is not available right now — you can sign up with Google below.
            </p>
          )}
        </div>
      )}

      {/* Signup Form */}
      {hasSignupMethod && (
      <form onSubmit={handleSubmit} className="space-y-5">
        {/* Name Input */}
        <div className="animate-slide-up" style={{ animationDelay: '100ms' }}>
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
            Full Name
          </label>
          <div className={`relative transition-all duration-300 ${isFocused === 'name' ? 'scale-[1.02]' : ''}`}>
            <input
              type="text"
              autoComplete="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onFocus={() => setIsFocused('name')}
              onBlur={() => setIsFocused(null)}
              placeholder="Enter your full name"
              className="input text-lg font-medium"
              autoFocus
              aria-label="Enter your full name"
            />
          </div>
          <p className="mt-1.5 text-xs text-slate-500">
            This will be shown on invoices & shipments
          </p>
        </div>

        {/* Email Input */}
        <div className="animate-slide-up" style={{ animationDelay: '200ms' }}>
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
            Email Address
          </label>
          <div className={`relative transition-all duration-300 ${isFocused === 'email' ? 'scale-[1.02]' : ''}`}>
            <input
              type="email"
              inputMode="email"
              autoComplete="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value)
                if (emailError) setEmailError('')
              }}
              onFocus={() => setIsFocused('email')}
              onBlur={() => setIsFocused(null)}
              placeholder="your@email.com"
              className={`input text-lg font-medium ${emailError ? 'border-red-500 focus:border-red-500 focus:ring-red-500' : ''}`}
              aria-label="Enter your email address"
              aria-invalid={!!emailError}
              aria-describedby={emailError ? 'signup-email-error' : undefined}
            />
            {isEmailValid && (
              <div className="absolute right-4 top-1/2 -translate-y-1/2 text-green-500 animate-scale-in">
                <Shield className="w-5 h-5" />
              </div>
            )}
          </div>
          {emailError ? (
            <p id="signup-email-error" role="alert" className="mt-2 text-sm text-red-500 flex items-center gap-1">
              <span>⚠️</span> {emailError}
            </p>
          ) : (
            <p className="mt-2 text-xs text-slate-500 flex items-center gap-1">
              <Send className="w-3 h-3" />
              We'll send a 6-digit verification code
            </p>
          )}
        </div>

        {signupMode === 'password' && (
          <div className="animate-slide-up" style={{ animationDelay: '250ms' }}>
            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
              Password
            </label>
            <div className={`relative transition-all duration-300 ${isFocused === 'password' ? 'scale-[1.02]' : ''}`}>
              <div className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none">
                <KeyRound className="w-5 h-5" />
              </div>
              <input
                type={isPasswordVisible ? 'text' : 'password'}
                autoComplete="new-password"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value)
                  if (passwordError) setPasswordError('')
                }}
                onFocus={() => setIsFocused('password')}
                onBlur={() => setIsFocused(null)}
                placeholder="Use at least 8 characters"
                className={`input pl-12 pr-12 text-lg font-medium ${passwordError ? 'border-red-500 focus:border-red-500 focus:ring-red-500' : ''}`}
                aria-invalid={!!passwordError}
                aria-describedby={passwordError ? 'signup-password-error' : undefined}
              />
              <button
                type="button"
                onClick={() => setIsPasswordVisible((current) => !current)}
                className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
              >
                {isPasswordVisible ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
              </button>
            </div>
            {passwordError ? (
              <p id="signup-password-error" role="alert" className="mt-2 text-sm text-red-500 flex items-center gap-1">
                <span>⚠️</span> {passwordError}
              </p>
            ) : (
              <p className="mt-2 text-xs text-slate-500 flex items-center gap-1">
                <KeyRound className="w-3 h-3" />
                Use letters and numbers for a stronger password.
              </p>
            )}
          </div>
        )}

        {/* Submit Button */}
        <button
          type="submit"
          disabled={signupMutation.isPending || !isEmailValid || (signupMode === 'otp' ? !isEmailOtpEnabled : !isPasswordValid)}
          className="btn btn-primary w-full text-base shadow-lg shadow-primary-500/30 hover:shadow-xl hover:shadow-primary-500/40 transition-all duration-300 animate-slide-up disabled:shadow-none"
          style={{ animationDelay: '300ms' }}
        >
          {signupMutation.isPending ? (
            <>
              <div className="spinner w-5 h-5" />
              <span>{signupMode === 'password' ? 'Creating password account...' : 'Creating account...'}</span>
            </>
          ) : (
            <>
              <span>{signupMode === 'password' ? 'Create Password Account' : 'Create Account'}</span>
              <ArrowRight className="w-5 h-5 group-hover:translate-x-1 transition-transform" />
            </>
          )}
        </button>
      </form>
      )}

      {/* Google signup (trusted Supabase OAuth) — shown only when enabled */}
      {isGoogleEnabled && (
        <>
          <div className="relative my-8 animate-fade-in" style={{ animationDelay: '400ms' }}>
            <div className="absolute inset-0 flex items-center">
              <div className="w-full border-t border-slate-200 dark:border-slate-700" />
            </div>
            <div className="relative flex justify-center text-sm">
              <span className="px-4 bg-white dark:bg-slate-800 text-slate-500">
                Or sign up with
              </span>
            </div>
          </div>
          <GoogleSignInButton label="Sign up with Google" />
        </>
      )}

      {/* Login Link */}
      <div className="mt-6 text-center animate-fade-in" style={{ animationDelay: '600ms' }}>
        <p className="text-slate-500 dark:text-slate-400">
          Already have an account?{' '}
          <Link to="/login" state={returnState} className="text-primary-600 hover:text-primary-700 font-semibold hover:underline">
            Log In
          </Link>
        </p>
        <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
          Run a transport agency?{' '}
          <Link to="/agency/register" className="text-primary-600 hover:text-primary-700 font-semibold hover:underline">
            Register your agency
          </Link>
        </p>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Drive a truck?{' '}
          <Link to="/driver/register" className="text-primary-600 hover:text-primary-700 font-semibold hover:underline">
            Register as a driver
          </Link>
        </p>
      </div>

      {/* Terms */}
      <p className="mt-4 text-center text-xs text-slate-500 dark:text-slate-400 animate-fade-in" style={{ animationDelay: '700ms' }}>
        By creating an account, you agree to our{' '}
        <Link to="/terms" className="text-primary-600 hover:underline font-medium">Terms</Link>
        {' '}and{' '}
        <Link to="/privacy" className="text-primary-600 hover:underline font-medium">Privacy Policy</Link>
      </p>
    </div>
  )
}

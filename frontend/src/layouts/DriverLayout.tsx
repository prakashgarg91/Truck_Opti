import { Outlet, NavLink, useNavigate } from 'react-router-dom'
import { LayoutDashboard, Clock, Wallet, User, Truck, LogOut } from 'lucide-react'
import { useAuthStore } from '../stores/authStore'
import toast from 'react-hot-toast'
import OfflineBanner from '../components/OfflineBanner'
import LanguageToggle from '../components/LanguageToggle'
import { useLanguageStore } from '../stores/languageStore'

const driverNavItems = [
  { path: '/driver/dashboard', icon: LayoutDashboard, label: 'Home', labelHi: 'होम' },
  { path: '/driver/history', icon: Clock, label: 'Trips', labelHi: 'यात्राएं' },
  { path: '/driver/earnings', icon: Wallet, label: 'Earnings', labelHi: 'कमाई' },
  { path: '/driver/profile', icon: User, label: 'Profile', labelHi: 'प्रोफाइल' },
]

export default function DriverLayout() {
  const { user, logout } = useAuthStore()
  const navigate = useNavigate()
  // AUTH-7: drivers can read the portal in Hindi; the choice is kept by the language store.
  const { t } = useLanguageStore()

  // AUTH-5: the app's own logout ends the session on this device even when the revoke
  // call fails offline, and clears a device-local session too. "Signed out" only after it.
  const handleLogout = async () => {
    try {
      await logout()
    } catch {
      toast.error(t('Could not sign out. Check your connection and try again.', 'साइन आउट नहीं हो सका। इंटरनेट जांचें और फिर कोशिश करें।'))
      return
    }
    navigate('/login', { replace: true })
    toast.success(t('Signed out', 'साइन आउट हो गया'))
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-900 flex flex-col md:flex-row">
      <OfflineBanner />

      {/* ── Desktop Sidebar (lg+) ────────────────────────────── */}
      <aside className="hidden md:flex md:fixed md:inset-y-0 md:left-0 md:w-64 md:flex-col bg-white dark:bg-slate-800 border-r border-slate-200 dark:border-slate-700 z-30">
        {/* Brand */}
        <div className="p-5 border-b border-slate-200 dark:border-slate-700">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-600 flex items-center justify-center shadow-lg shadow-blue-500/30">
              <Truck size={20} className="text-white" />
            </div>
            <div>
              <p className="font-bold text-slate-800 dark:text-slate-100 leading-none">{t('Driver Portal', 'ड्राइवर पोर्टल')}</p>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 truncate max-w-[140px]">
                {user?.name || user?.email || t('Driver', 'ड्राइवर')}
              </p>
            </div>
          </div>
        </div>

        {/* Nav */}
        <nav className="flex-1 p-4 space-y-1 overflow-y-auto">
          <p className="text-xs font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider px-3 mb-3">{t('Menu', 'मेनू')}</p>
          {driverNavItems.map(({ path, icon: Icon, label, labelHi }) => (
            <NavLink
              key={path}
              to={path}
              end={path === '/driver/dashboard'}
              className={({ isActive }) =>
                `flex items-center gap-3 px-4 py-3 rounded-xl transition-all duration-200 ${isActive
                  ? 'bg-blue-600 text-white shadow-lg shadow-blue-500/30'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700'
                }`
              }
            >
              <Icon size={20} />
              <span className="font-medium">{t(label, labelHi)}</span>
            </NavLink>
          ))}
        </nav>

        {/* Logout */}
        <div className="p-4 border-t border-slate-200 dark:border-slate-700">
          <button
            onClick={handleLogout}
            className="w-full flex items-center gap-3 px-4 py-3 rounded-xl text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors"
          >
            <LogOut size={20} />
            <span className="font-medium">{t('Sign Out', 'साइन आउट')}</span>
          </button>
          <LanguageToggle className="mt-2 w-full justify-center" />
        </div>
      </aside>

      {/* ── Mobile Top Header (hidden on lg+) ───────────────── */}
      <header className="md:hidden sticky top-0 z-30 bg-white dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 px-4 py-3 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-full bg-blue-600 flex items-center justify-center text-white font-bold text-sm">
            {(user?.name || user?.email || 'D')[0].toUpperCase()}
          </div>
          <div>
            <p className="font-semibold text-slate-800 dark:text-slate-100 text-sm leading-tight">
              {user?.name || t('Driver', 'ड्राइवर')}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">{t('TruckOpti Driver', 'TruckOpti ड्राइवर')}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
        <LanguageToggle />
        <button
          type="button"
          onClick={handleLogout}
          aria-label={t('Sign out', 'साइन आउट')}
          className="flex min-h-[44px] items-center gap-2 rounded-xl px-3 text-sm font-semibold text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-900/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
        >
          <LogOut size={18} aria-hidden="true" />
          {t('Sign out', 'साइन आउट')}
        </button>
        </div>
      </header>

      {/* ── Main Content ─────────────────────────────────────── */}
      <main className="flex-1 pb-20 md:pb-8 md:ml-64 overflow-y-auto">
        <Outlet />
      </main>

      {/* ── Mobile Bottom Nav (hidden on lg+) ────────────────── */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 bg-white dark:bg-slate-800 border-t border-slate-200 dark:border-slate-700 z-40 safe-area-inset-bottom">
        <div className="flex items-center justify-around h-16 max-w-md mx-auto">
          {driverNavItems.map(({ path, icon: Icon, label, labelHi }) => (
            <NavLink
              key={path}
              to={path}
              end
              className={({ isActive }) =>
                `flex flex-col items-center gap-0.5 px-4 py-2 rounded-xl transition-colors ${isActive
                  ? 'text-blue-600 dark:text-blue-400'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  <Icon size={20} className={isActive ? 'text-blue-600 dark:text-blue-400' : ''} />
                  <span className="text-xs font-medium">{t(label, labelHi)}</span>
                </>
              )}
            </NavLink>
          ))}
        </div>
      </nav>
    </div>
  )
}

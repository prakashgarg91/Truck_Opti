﻿import { Outlet, NavLink, useLocation, useNavigate } from 'react-router-dom'
import OfflineBanner from '../components/OfflineBanner'
import InstallPrompt from '../components/InstallPrompt'
import {
  LayoutDashboard,
  Package,
  Route,
  MapPin,
  Menu,
  X,
  Bell,
  Settings,
  HelpCircle,
  LogOut,
  Moon,
  Sun,
  CreditCard,
  Check,
  Trash2,
  Loader2,
  FileText,
  Wrench,
  Building2,
  ShieldCheck,
  History,
  Users,
  DollarSign,
  MessageSquare,
  Activity,
  LifeBuoy
} from 'lucide-react'
import { useState, useEffect } from 'react'
import clsx from 'clsx'
import { useAuthStore } from '../stores/authStore'
import { isSupabaseConfigured } from '../lib/supabase'
import { notificationsSupabaseApi } from '../services/supabaseApi'
import { useSubscription } from '../hooks/useSubscription'
import toast from 'react-hot-toast'
import { logger } from '../utils/logger'

const navItems = [
  { path: '/dashboard', icon: LayoutDashboard, label: 'Home', labelHi: 'होम' },
  { path: '/sale-orders', icon: FileText, label: 'Sale orders', labelHi: 'ऑर्डर्स' },
  { path: '/packing', icon: Package, label: 'Packing', labelHi: 'पैकिंग' },
  { path: '/routes', icon: Route, label: 'Routes', labelHi: 'रूट' },
  { path: '/tracking', icon: MapPin, label: 'Track', labelHi: 'ट्रैक' },
  { path: '/history', icon: History, label: 'History', labelHi: 'इतिहास' },
]

const adminNavItems = [
  { path: '/admin', icon: LayoutDashboard, label: 'Admin Dashboard', end: true },
  { path: '/admin/drivers', icon: ShieldCheck, label: 'Driver Approvals' },
  { path: '/admin/agencies', icon: Building2, label: 'Agency Approvals' },
  { path: '/admin/users', icon: Users, label: 'Users' },
  { path: '/admin/payouts', icon: DollarSign, label: 'Payouts' },
  { path: '/admin/subscriptions', icon: CreditCard, label: 'Subscriptions' },
  { path: '/admin/billing-settings', icon: FileText, label: 'Billing Settings' },
  { path: '/admin/billing-ops', icon: Activity, label: 'Billing Ops' },
  { path: '/admin/support-access', icon: LifeBuoy, label: 'Support access' },
  { path: '/admin/contact', icon: MessageSquare, label: 'Contact' },
]

// Roles allowed by the RoleGate in App.tsx for each menu link (mirrors the route gates).
// A path with no entry has no role gate, so every signed-in role may open it.
// Keep in sync with App.tsx: a role not listed here is bounced by that route to its own home.
const CUSTOMER_ROLES = ['user', 'admin']
const LINK_ROLES: Record<string, string[]> = {
  '/dashboard': CUSTOMER_ROLES,
  '/sale-orders': CUSTOMER_ROLES,
  '/packing': CUSTOMER_ROLES,
  '/routes': [...CUSTOMER_ROLES, 'agency'],
  '/tracking': CUSTOMER_ROLES,
  '/history': CUSTOMER_ROLES,
  '/management': CUSTOMER_ROLES,
  '/profile': [...CUSTOMER_ROLES, 'driver'],
  '/settings/company': [...CUSTOMER_ROLES, 'agency'],
}

function canOpenMenuLink(path: string, role: string | undefined): boolean {
  const allowed = LINK_ROLES[path]
  return !allowed || (!!role && allowed.includes(role))
}

interface Notification {
  id: string
  title: string
  message: string
  type: 'info' | 'success' | 'warning' | 'error'
  is_read: boolean
  created_at: string
  action_url?: string
}

export default function MobileLayout() {
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [isDark, setIsDark] = useState(false)
  const [notificationCount, setNotificationCount] = useState(0)
  const [notifications, setNotifications] = useState<Notification[]>([])
  const [loadingNotifications, setLoadingNotifications] = useState(false)
  const location = useLocation()
  const navigate = useNavigate()
  const { logout, user } = useAuthStore()
  const { isActive, isTrial, isExpired, trialDaysRemaining, plan, isLoading: subLoading } = useSubscription()
  const canOpen = (path: string) => canOpenMenuLink(path, user?.role)

  const currentPage = [...navItems, ...adminNavItems].find(item => item.path === location.pathname)

  // Fetch notifications on mount and periodically
  useEffect(() => {
    fetchNotifications()

    // Poll for new notifications every 30 seconds
    const interval = setInterval(fetchNotifications, 30000)
    return () => clearInterval(interval)
    // fetchNotifications reads notificationsOpen but the interval handles freshness;
    // restarting it on every panel toggle would cause excessive API calls
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Subscribe to real-time notifications. Realtime needs a configured cloud
  // backend; in local-first mode the placeholder client would otherwise open
  // a WebSocket to an unresolvable host on every signed-in page.
  useEffect(() => {
    if (!isSupabaseConfigured || !user?.id) return

    // Initial fetch
    fetchNotifications()

    const subscription = notificationsSupabaseApi.subscribeToNotifications(
      user.id,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Supabase realtime payload shape varies by table
      (payload: any) => {
        // When a new notification is received, immediately update the count
        if (payload.eventType === 'INSERT') {
          setNotificationCount(prev => prev + 1)
          // Also fetch full list to keep data fresh
          fetchNotifications()
        } else if (payload.eventType === 'DELETE') {
          setNotificationCount(prev => Math.max(0, prev - 1))
          fetchNotifications()
        } else {
          // UPDATE or other events
          fetchNotifications()
        }
      }
    )

    return () => {
      notificationsSupabaseApi.unsubscribe(subscription)
    }
    // fetchNotifications intentionally excluded: adding it would recreate the realtime
    // subscription on every notification panel open/close, causing connection churn
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id])

  const fetchNotifications = async () => {
    try {
      const count = await notificationsSupabaseApi.getUnreadCount()
      setNotificationCount(count)

      if (notificationsOpen) {
        const data = await notificationsSupabaseApi.getNotifications(20)
        setNotifications(data)
      }
    } catch (error) {
      logger.error('Failed to fetch notifications:', error)
    }
  }

  const handleOpenNotifications = async () => {
    setNotificationsOpen(true)
    setLoadingNotifications(true)
    try {
      const data = await notificationsSupabaseApi.getNotifications(20)
      setNotifications(data)
      // Recalculate unread count from fetched data to ensure accuracy
      const unreadCount = data.filter(n => !n.is_read).length
      setNotificationCount(unreadCount)
    } catch (error) {
      logger.error('Failed to load notifications:', error)
    } finally {
      setLoadingNotifications(false)
    }
  }

  const handleMarkAsRead = async (id: string) => {
    try {
      await notificationsSupabaseApi.markAsRead(id)
      setNotifications(prev => prev.map(n =>
        n.id === id ? { ...n, is_read: true } : n
      ))
      setNotificationCount(prev => Math.max(0, prev - 1))
    } catch (error) {
      logger.error('Failed to mark as read:', error)
    }
  }

  const handleMarkAllAsRead = async () => {
    try {
      await notificationsSupabaseApi.markAllAsRead()
      setNotifications(prev => prev.map(n => ({ ...n, is_read: true })))
      setNotificationCount(0)
      toast.success('All notifications marked as read')
    } catch (error) {
      logger.error('Failed to mark all as read:', error)
    }
  }

  const handleClearAll = async () => {
    try {
      await notificationsSupabaseApi.clearAll()
      setNotifications([])
      setNotificationCount(0)
      toast.success('All notifications cleared')
    } catch (error) {
      logger.error('Failed to clear notifications:', error)
    }
  }

  const handleNotificationClick = (notification: Notification) => {
    if (!notification.is_read) {
      handleMarkAsRead(notification.id)
    }
    if (notification.action_url) {
      navigate(notification.action_url)
      setNotificationsOpen(false)
    }
  }

  // Handle theme toggle
  useEffect(() => {
    if (isDark) {
      document.documentElement.classList.add('dark')
    } else {
      document.documentElement.classList.remove('dark')
    }
  }, [isDark])

  // Close sidebar on route change
  useEffect(() => {
    setSidebarOpen(false)
  }, [location.pathname])

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-900">
      {/* Offline Banner */}
      <OfflineBanner />

      {/* Install Prompt */}
      <InstallPrompt />

      {/* Mobile Header - Hidden on desktop */}
      <header className="glass border-b border-slate-200/50 dark:border-slate-700/50 sticky top-0 z-40 safe-area-inset-top md:hidden">
        <div className="flex items-center justify-between px-4 h-14">
          <button
            onClick={() => setSidebarOpen(true)}
            className="p-2 -ml-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-xl transition-colors active:scale-95"
            aria-label="Open menu"
          >
            <Menu className="w-5 h-5" />
          </button>

          <div className="flex items-center gap-2">
            <div className="w-8 h-8 bg-gradient-to-br from-primary-500 to-primary-600 rounded-lg flex items-center justify-center">
              <Package className="w-4 h-4 text-white" />
            </div>
            <h2 className="font-bold text-slate-900 dark:text-slate-100">
              {currentPage?.label || 'TruckOpti'}
            </h2>
          </div>

          <button
            onClick={handleOpenNotifications}
            className="p-2 -mr-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-xl relative transition-colors active:scale-95"
            aria-label={`${notificationCount} notifications`}
          >
            <Bell className="w-5 h-5" />
            {notificationCount > 0 && (
              <span className="absolute top-1 right-1 w-4 h-4 bg-red-500 rounded-full text-[10px] font-bold text-white flex items-center justify-center animate-scale-in">
                {notificationCount > 9 ? '9+' : notificationCount}
              </span>
            )}
          </button>
        </div>
      </header>

      {/* Sidebar Overlay */}
      <div
        className={clsx(
          "fixed inset-0 bg-black/60 backdrop-blur-sm z-50 md:hidden transition-opacity duration-300",
          sidebarOpen ? "opacity-100" : "opacity-0 pointer-events-none"
        )}
        onClick={() => setSidebarOpen(false)}
        aria-hidden="true"
      />

      {/* Notifications Drawer Overlay */}
      <div
        className={clsx(
          "fixed inset-0 bg-black/60 backdrop-blur-sm z-50 transition-opacity duration-300",
          notificationsOpen ? "opacity-100" : "opacity-0 pointer-events-none"
        )}
        onClick={() => setNotificationsOpen(false)}
        aria-hidden="true"
      />

      {/* Notifications Drawer */}
      <aside aria-label="Notifications" className={clsx(
        "fixed top-0 right-0 bottom-0 w-full max-w-sm bg-white dark:bg-slate-800 z-50 transform transition-transform duration-300 ease-out shadow-2xl",
        notificationsOpen ? "translate-x-0" : "translate-x-full"
      )}>
        <div className="flex flex-col h-full">
          {/* Drawer Header */}
          <div className="flex items-center justify-between p-4 border-b border-slate-200 dark:border-slate-700">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-primary-100 dark:bg-primary-900/30 rounded-xl flex items-center justify-center">
                <Bell className="w-5 h-5 text-primary-600" />
              </div>
              <div>
                <h2 className="font-bold text-slate-900 dark:text-white">
                  {'Notifications'}
                </h2>
                <p className="text-xs text-slate-500">
                  {notificationCount} {'unread'}
                </p>
              </div>
            </div>
            <button
              onClick={() => setNotificationsOpen(false)}
              className="p-2 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-xl transition-colors"
              aria-label="Close notifications"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Notifications Actions */}
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/50">
            <button
              onClick={handleMarkAllAsRead}
              disabled={notificationCount === 0}
              className="flex items-center gap-2 text-sm text-primary-600 hover:text-primary-700 disabled:text-slate-400 disabled:cursor-not-allowed"
            >
              <Check className="w-4 h-4" />
              {'Mark all read'}
            </button>
            <button
              onClick={handleClearAll}
              disabled={notifications.length === 0}
              className="flex items-center gap-2 text-sm text-red-600 hover:text-red-700 disabled:text-slate-400 disabled:cursor-not-allowed"
            >
              <Trash2 className="w-4 h-4" />
              {'Clear all'}
            </button>
          </div>

          {/* Notifications List */}
          <div className="flex-1 overflow-y-auto">
            {loadingNotifications ? (
              <div className="flex items-center justify-center py-12">
                <Loader2 className="w-6 h-6 animate-spin text-primary-600" />
              </div>
            ) : notifications.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-center">
                <div className="w-16 h-16 bg-slate-100 dark:bg-slate-700 rounded-full flex items-center justify-center mb-4">
                  <Bell className="w-8 h-8 text-slate-400" />
                </div>
                <p className="text-slate-500 dark:text-slate-400">
                  {'No notifications yet'}
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-700">
                {notifications.map((notification) => (
                  <div
                    key={notification.id}
                    onClick={() => handleNotificationClick(notification)}
                    className={clsx(
                      "p-4 cursor-pointer transition-colors hover:bg-slate-50 dark:hover:bg-slate-700/50",
                      !notification.is_read && "bg-primary-50/50 dark:bg-primary-900/10"
                    )}
                  >
                    <div className="flex items-start gap-3">
                      <div className={clsx(
                        "w-2 h-2 rounded-full mt-2 flex-shrink-0",
                        notification.type === 'success' && "bg-green-500",
                        notification.type === 'warning' && "bg-amber-500",
                        notification.type === 'error' && "bg-red-500",
                        notification.type === 'info' && "bg-blue-500"
                      )} />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-slate-900 dark:text-white">
                          {notification.title}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                          {notification.message}
                        </p>
                        <p className="text-[10px] text-slate-600 dark:text-slate-400 mt-2">
                          {new Date(notification.created_at).toLocaleString()}
                        </p>
                      </div>
                      {!notification.is_read && (
                        <button aria-label="Mark notification as read"
                          onClick={(e) => {
                            e.stopPropagation()
                            handleMarkAsRead(notification.id)
                          }}
                          className="p-1.5 text-slate-400 hover:text-primary-600 hover:bg-primary-50 dark:hover:bg-primary-900/20 rounded-lg transition-colors"
                        >
                          <Check className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </aside>

      {/* Sidebar */}
      <aside aria-label="Sidebar navigation" className={clsx(
        "fixed top-0 left-0 bottom-0 w-80 bg-white dark:bg-slate-800 z-50 transform transition-transform duration-300 ease-out shadow-2xl",
        "md:fixed md:translate-x-0 md:w-64 md:shadow-lg md:border-r md:border-slate-200 dark:md:border-slate-700",
        sidebarOpen ? "translate-x-0" : "-translate-x-full md:translate-x-0"
      )}>
        <div className="flex flex-col h-full">
          {/* Sidebar Header */}
          <div className="flex items-center justify-between p-5 border-b border-slate-200 dark:border-slate-700">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 bg-gradient-to-br from-primary-500 to-primary-700 rounded-2xl flex items-center justify-center shadow-lg shadow-primary-500/30">
                <Package className="w-6 h-6 text-white" />
              </div>
              <div>
                <h2 className="font-bold text-slate-900 dark:text-white text-lg">TruckOpti</h2>
                <p className="text-xs text-slate-500 flex items-center gap-1">
                  <span className="w-2 h-2 bg-green-500 rounded-full animate-pulse"></span>
                  v2.0.0
                </p>
              </div>
            </div>
            <button
              onClick={() => setSidebarOpen(false)}
              className="p-2 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-xl md:hidden transition-colors"
              aria-label="Close menu"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* User Profile Section */}
          {user && (
            <div
              onClick={canOpen('/profile') ? () => { navigate('/profile'); setSidebarOpen(false) } : undefined}
              className="px-5 py-3 border-b border-slate-200 dark:border-slate-700 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-700/50 transition-colors"
            >
              <div className="flex items-center gap-3">
                {user.profile_picture || user.user_metadata?.avatar_url ? (
                  <img
                    src={user.profile_picture || user.user_metadata?.avatar_url}
                    alt="Profile"
                    className="w-10 h-10 rounded-full object-cover"
                  />
                ) : (
                  <div className="w-10 h-10 rounded-full bg-primary-100 dark:bg-primary-900/30 flex items-center justify-center">
                    <span className="text-primary-600 dark:text-primary-400 font-semibold text-sm">
                      {(user.name || user.user_metadata?.full_name || user.email || 'U').charAt(0).toUpperCase()}
                    </span>
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-slate-900 dark:text-white truncate">
                    {user.name || user.user_metadata?.full_name || user.email?.split('@')[0] || 'User'}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                    {user.email}
                  </p>
                </div>
              </div>

              {/* Subscription status pill */}
              {!subLoading && (
                <div className="mt-2">
                  {isTrial && trialDaysRemaining !== null && (
                    <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400 font-medium">
                      ⏳ Trial · {trialDaysRemaining}d left
                    </span>
                  )}
                  {isActive && plan && (
                    <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400 font-medium">
                      ✓ {plan.name} Plan
                    </span>
                  )}
                  {isExpired && (
                    <span
                      onClick={(e) => { e.stopPropagation(); navigate('/subscription'); setSidebarOpen(false) }}
                      className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-400 font-medium cursor-pointer hover:opacity-80"
                    >
                      ⚠ Subscription expired · Upgrade
                    </span>
                  )}
                  {!isActive && !isTrial && !isExpired && !subLoading && user?.role !== 'admin' && (
                    <span
                      onClick={(e) => { e.stopPropagation(); navigate('/subscription'); setSidebarOpen(false) }}
                      className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-400 font-medium cursor-pointer hover:opacity-80"
                    >
                      Free Plan · Upgrade
                    </span>
                  )}
                  {user?.role === 'admin' && (
                    <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 font-semibold">
                      ⚡ Admin
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Desktop Notification Bell */}
          <div className="hidden md:flex items-center justify-between px-5 py-3 border-b border-slate-200 dark:border-slate-700">
            <span className="text-sm font-medium text-slate-600 dark:text-slate-400">
              {'Notifications'}
            </span>
            <button
              onClick={handleOpenNotifications}
              aria-label="Notifications"
              className="relative p-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-xl transition-colors"
            >
              <Bell className="w-5 h-5" />
              {notificationCount > 0 && (
                <span className="absolute top-1 right-1 w-4 h-4 bg-red-500 rounded-full text-[10px] font-bold text-white flex items-center justify-center">
                  {notificationCount > 9 ? '9+' : notificationCount}
                </span>
              )}
            </button>
          </div>

          {/* Navigation */}
          <nav className="flex-1 p-4 space-y-1.5 overflow-y-auto">
            <p className="text-xs font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider px-4 mb-3">
              Menu
            </p>
            {navItems.filter((item) => canOpen(item.path)).map((item) => (
              <NavLink
                key={item.path}
                to={item.path}
                onClick={() => setSidebarOpen(false)}
                className={({ isActive }) => clsx(
                  "flex items-center gap-3 px-4 py-3.5 rounded-xl transition-all duration-200 group",
                  isActive
                    ? "bg-gradient-to-r from-primary-500 to-primary-600 text-white shadow-lg shadow-primary-500/30"
                    : "text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700/50"
                )}
              >
                <item.icon className={clsx(
                  "w-5 h-5 transition-transform duration-200",
                  "group-hover:scale-110"
                )} />
                <span className="font-medium">{item.label}</span>
              </NavLink>
            ))}

            {canOpen('/management') && (
              <button
                onClick={() => {
                  navigate('/management')
                  setSidebarOpen(false)
                }}
                className="w-full flex items-center gap-3 px-4 py-3.5 rounded-xl text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700/50 transition-colors"
              >
                <Wrench className="w-5 h-5" />
                <span className="font-medium">{'Management'}</span>
              </button>
            )}

            {user?.role === 'admin' && (
              <>
                <p className="text-xs font-semibold text-purple-700 dark:text-purple-400 uppercase tracking-wider px-4 pt-4 mb-2">
                  {'Admin'}
                </p>
                {adminNavItems.map(({ path, icon: Icon, label, end }) => (
                  <NavLink
                    key={path}
                    to={path}
                    end={end}
                    onClick={() => setSidebarOpen(false)}
                    className={({ isActive }) => clsx(
                      'flex items-center gap-3 px-4 py-3.5 rounded-xl transition-colors',
                      isActive
                        ? 'bg-purple-50 dark:bg-purple-900/20 text-purple-700 dark:text-purple-300'
                        : 'text-purple-600 dark:text-purple-400 hover:bg-purple-50 dark:hover:bg-purple-900/20'
                    )}
                  >
                    <Icon className="w-5 h-5" />
                    <span className="font-medium">{label}</span>
                  </NavLink>
                ))}
              </>
            )}

            <div className="pt-4 mt-4 border-t border-slate-200 dark:border-slate-700">
              <p className="text-xs font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider px-4 mb-3">
                {'Settings'}
              </p>
              <button
                onClick={() => {
                  navigate('/subscription')
                  setSidebarOpen(false)
                }}
                className="w-full flex items-center gap-3 px-4 py-3 rounded-xl text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700/50 transition-colors"
              >
                <CreditCard className="w-5 h-5" />
                <span className="font-medium">{'Subscription'}</span>
              </button>
              {canOpen('/settings/company') && (
                <button
                  onClick={() => {
                    navigate('/settings/company')
                    setSidebarOpen(false)
                  }}
                  className="w-full flex items-center gap-3 px-4 py-3 rounded-xl text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700/50 transition-colors"
                >
                  <Building2 className="w-5 h-5" />
                  <span className="font-medium">{'Company Profile'}</span>
                </button>
              )}
              {canOpen('/profile') && (
                <button
                  onClick={() => {
                    navigate('/profile')
                    setSidebarOpen(false)
                  }}
                  className="w-full flex items-center gap-3 px-4 py-3 rounded-xl text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700/50 transition-colors"
                >
                  <Settings className="w-5 h-5" />
                  <span className="font-medium">{'Settings'}</span>
                </button>
              )}
              <button
                onClick={() => {
                  navigate('/support')
                  setSidebarOpen(false)
                }}
                className="w-full flex items-center gap-3 px-4 py-3 rounded-xl text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700/50 transition-colors"
              >
                <HelpCircle className="w-5 h-5" />
                <span className="font-medium">{'Help & Support'}</span>
              </button>
            </div>
          </nav>

          {/* Theme Toggle */}
          <div className="p-4 border-t border-slate-200 dark:border-slate-700 space-y-3">
            {/* Theme Toggle */}
            <div className="flex items-center justify-between px-2">
              <span className="text-sm font-medium text-slate-600 dark:text-slate-400">Dark Mode</span>
              <button
                onClick={() => setIsDark(!isDark)}
                className={clsx(
                  "w-12 h-7 rounded-full transition-colors duration-300 relative",
                  isDark ? "bg-primary-600" : "bg-slate-300"
                )}
                aria-label="Toggle dark mode"
              >
                <span className={clsx(
                  "absolute top-1 w-5 h-5 bg-white rounded-full shadow-md transition-transform duration-300 flex items-center justify-center",
                  isDark ? "translate-x-6" : "translate-x-1"
                )}>
                  {isDark ? <Moon className="w-3 h-3 text-primary-600" /> : <Sun className="w-3 h-3 text-amber-500" />}
                </span>
              </button>
            </div>
          </div>

          {/* Logout */}
          <div className="p-4 border-t border-slate-200 dark:border-slate-700">
            <button
              onClick={() => {
                logout()
                toast.success('Logged out successfully')
                navigate('/login')
              }}
              className="w-full flex items-center justify-center gap-2 px-4 py-3 rounded-xl text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors font-medium"
            >
              <LogOut className="w-5 h-5" />
              <span>{'Sign Out'}</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 pb-24 md:pb-6 md:ml-64 overflow-x-hidden min-h-screen">
        <Outlet />
      </main>

      {/* Mobile Bottom Navigation */}
      <nav className="fixed bottom-0 left-0 right-0 glass border-t border-slate-200/50 dark:border-slate-700/50 px-2 py-2 md:hidden safe-area-inset-bottom z-40">
        <div className="flex items-center justify-around max-w-md mx-auto">
          {navItems.filter((item) => canOpen(item.path)).map((item) => {
            const isActive = location.pathname === item.path
            return (
              <NavLink
                key={item.path}
                to={item.path}
                className={clsx(
                  "flex flex-col items-center gap-0.5 py-1 px-3 rounded-xl transition-all duration-300 min-w-[60px]",
                  isActive
                    ? "text-primary-600 dark:text-primary-400"
                    : "text-slate-500 dark:text-slate-400"
                )}
                aria-current={isActive ? 'page' : undefined}
              >
                <div className={clsx(
                  "p-1.5 rounded-xl transition-all duration-300",
                  isActive && "bg-primary-100 dark:bg-primary-900/40"
                )}>
                  <item.icon className={clsx(
                    "w-5 h-5 transition-transform duration-300",
                    isActive && "scale-110"
                  )} />
                </div>
                <span className={clsx(
                  "text-[10px] font-medium transition-all duration-300",
                  isActive && "font-semibold"
                )}>
                  {item.label}
                </span>
              </NavLink>
            )
          })}
        </div>
      </nav>
    </div>
  )
}

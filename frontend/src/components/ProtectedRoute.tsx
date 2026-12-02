import { Navigate, useLocation } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'
import AccessRetryScreen from './AccessRetryScreen'
import PageSkeleton from './PageSkeleton'
import PermissionDeniedState from './PermissionDeniedState'

interface ProtectedRouteProps {
  children: React.ReactNode
  allowedRoles?: string[]
}

// Literal mirrors UNRESOLVED_ROLE / 'role_lookup_failed' in stores/authStore.ts. They are
// not imported: some route tests mock the store module with only useAuthStore.
const UNRESOLVED_ROLE = 'unresolved'
const ROLE_LOOKUP_FAILED = 'role_lookup_failed'

/**
 * True when the signed-in user's access is unknown because the role lookup failed.
 * Such a user must see the retry / sign-out screen, never a shell or a redirect.
 */
export function isAccessUnresolved(
  user: { role?: string | null } | null | undefined,
  accessError?: string | null,
): boolean {
  return accessError === ROLE_LOOKUP_FAILED || user?.role === UNRESOLVED_ROLE
}

export function getDefaultHomePathForRole(role?: string | null) {
  if (!role) return '/'
  // Unknown access is never sent to a shell; callers render AccessRetryScreen instead.
  if (role === UNRESOLVED_ROLE) return '/'
  if (role === 'admin') return '/admin'
  if (role === 'driver') return '/driver/dashboard'
  if (role === 'agency') return '/agency/dashboard'
  return '/dashboard'
}

/**
 * ProtectedRoute - Guards routes that require authentication
 * 
 * - Shows loading skeleton while auth state is initializing
 * - Redirects to /login if not authenticated
 * - Renders the retry / sign-out screen when the role lookup failed (access unknown)
 * - Renders a permission-denied state if the route is outside the user's allowed roles
 * - Renders children if authenticated
 */
export default function ProtectedRoute({ children, allowedRoles }: ProtectedRouteProps) {
  const { isAuthenticated, isLoading, user, accessError } = useAuthStore()
  const location = useLocation()

  // Show loading state while checking auth
  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <PageSkeleton />
      </div>
    )
  }

  // Redirect to login if not authenticated
  if (!isAuthenticated) {
    return <Navigate to="/login" state={{ from: location }} replace />
  }

  if (isAccessUnresolved(user, accessError)) {
    return <AccessRetryScreen />
  }

  if (allowedRoles && (!user || !allowedRoles.includes(user.role))) {
    return (
      <PermissionDeniedState
        attemptedPath={location.pathname}
        allowedRoles={allowedRoles}
        homePath={getDefaultHomePathForRole(user?.role)}
      />
    )
  }

  // Render protected content
  return <>{children}</>
}

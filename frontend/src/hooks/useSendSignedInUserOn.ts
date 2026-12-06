import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'
import { getDefaultHomePathForRole } from '../components/ProtectedRoute'
import { storeAuthReturnTo } from '../utils/authReturnTo'

/**
 * AUTH-6: a signed-in cloud user who reaches /login or /signup (a slow auth callback, a Login
 * link) is sent on to the saved return path or their role home instead of a sign-in form.
 * Device-local workspaces are left alone so they can still open a cloud sign-in.
 */
export function useSendSignedInUserOn(returnTo: string | null) {
  const navigate = useNavigate()
  const { isAuthenticated, isLoading, user, authMode } = useAuthStore()
  const role = user?.role ?? null

  useEffect(() => {
    if (isLoading || !isAuthenticated || !role || authMode === 'local') return
    storeAuthReturnTo(null)
    navigate(returnTo ?? getDefaultHomePathForRole(role), { replace: true })
  }, [isLoading, isAuthenticated, role, authMode, returnTo, navigate])
}

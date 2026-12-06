import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Phone, Mail, MapPin, Shield, Bell,
  Globe, ChevronRight, LogOut, Camera, Edit3, Save, X, RefreshCw, ExternalLink
} from 'lucide-react'
import toast from 'react-hot-toast'
import { useAuthStore } from '../stores/authStore'
import { gstinSchema } from '../utils/validators'
import { supabase } from '../lib/supabase'
import { logger } from '../utils/logger'
import { agencyIdentityApi } from '../services/agencyIdentityApi'

const t = {
  contactInfo: 'Contact Information',
  companyInfo: 'Company Information',
  companyName: 'Company Name',
  gstin: 'GSTIN',
  gstinPlaceholder: 'e.g., 27AABCU9603R1ZX',
  companyAddress: 'Company Address',
  companyAddressPlaceholder: 'e.g., Mumbai, Maharashtra - 400001',
  phone: 'Phone',
  email: 'Email',
  location: 'Location',
  verified: 'Verified',
  verifiedAccount: 'Verified Account',
  settings: 'Settings',
  notifications: 'Notifications',
  notificationDesc: 'Manage notification preferences',
  locationSharing: 'Live Location Sharing',
  locationDesc: 'Allow fleet tracking while delivering',
  logout: 'Logout',
  signOut: 'Sign out of your account',
  user: 'TruckOpti User',
  notAdded: 'Not added yet',
  tapToSet: 'Tap to set'
}

export default function ProfilePage() {
  const { user, logout, updateUser } = useAuthStore()

  useEffect(() => {
    document.title = 'Profile - TruckOpti'
  }, [])

  // Initialize notification preferences from user metadata
  const [isLocationSharing, setIsLocationSharing] = useState(() => {
    return user?.user_metadata?.location_sharing ?? true
  })
  const [notifications, setNotifications] = useState(() => {
    const prefs = user?.user_metadata?.notification_prefs
    return prefs || { sms: true, push: true, email: false }
  })

  // Persist location sharing preference to user_metadata
  const handleLocationSharingChange = async (enabled: boolean) => {
    setIsLocationSharing(enabled)
    try {
      await supabase.auth.updateUser({
        data: { location_sharing: enabled }
      })
    } catch (_err) {
      toast.error('Failed to update preference')
    }
  }

  // Persist notification preference to user_metadata
  const handleNotificationChange = async (key: string, enabled: boolean) => {
    const newPrefs = { ...notifications, [key]: enabled }
    setNotifications(newPrefs)
    try {
      await supabase.auth.updateUser({
        data: { notification_prefs: newPrefs }
      })
    } catch (_err) {
      toast.error('Failed to update preference')
    }
  }

  // Company info from user metadata
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Supabase user_metadata is typed as unknown; company shape is known at runtime
  const companyInfo = (user?.user_metadata as any)?.company || {}
  const navigate = useNavigate()

  // Edit profile state
  const [isEditing, setIsEditing] = useState(false)
  const [isEditingCompany, setIsEditingCompany] = useState(false)
  const [editName, setEditName] = useState(user?.name || '')
  const [editPhone, setEditPhone] = useState(user?.phone?.replace('+91', '') || '')
  const [editCompanyName, setEditCompanyName] = useState(companyInfo.name || '')
  const [editGstin, setEditGstin] = useState(companyInfo.gstin || '')
  // PAN is read from the agency row (transport_agencies.pan_number), never from login metadata.
  const [agencyId, setAgencyId] = useState<string | null>(null)
  // false until the agency lookup finishes, so an owner never sees the "added by agency owner" note while loading.
  const [agencyChecked, setAgencyChecked] = useState(false)
  const [savedPan, setSavedPan] = useState('')
  const [editPan, setEditPan] = useState('')
  const [editCompanyAddress, setEditCompanyAddress] = useState(companyInfo.address || '')
  const [isSaving, setIsSaving] = useState(false)
  const [isUploadingAvatar, setIsUploadingAvatar] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Agency owners: load PAN from their agency row. Staff and other accounts get no row and show "Not added yet".
  useEffect(() => {
    if (!user?.id) return
    let cancelled = false
    agencyIdentityApi.load(user.id)
      .then(row => {
        if (cancelled) return
        if (row) {
          setAgencyId(row.agencyId)
          setSavedPan(row.pan)
          setEditPan(row.pan)
        }
        setAgencyChecked(true)
      })
      .catch(err => logger.error('[ProfilePage] load PAN', err))
    return () => { cancelled = true }
  }, [user?.id])

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file || !user) return
    if (!file.type.startsWith('image/')) { toast.error('Please select an image file'); return }
    if (file.size > 2 * 1024 * 1024) { toast.error('Image must be under 2 MB'); return }
    setIsUploadingAvatar(true)
    try {
      const ext = file.name.split('.').pop()
      const path = `${user.id}/avatar.${ext}`
      const { error: upErr } = await supabase.storage.from('avatars').upload(path, file, { upsert: true })
      if (upErr) throw upErr
      const { data } = supabase.storage.from('avatars').getPublicUrl(path)
      const publicUrl = data.publicUrl + '?t=' + Date.now()
      const { error: metaErr } = await supabase.auth.updateUser({ data: { avatar_url: publicUrl, profile_picture: publicUrl } })
      if (metaErr) throw metaErr
      updateUser({ profile_picture: publicUrl })
      toast.success('Profile photo updated!')
    } catch (err: unknown) {
      logger.error('[ProfilePage]', err)
      toast.error('Upload failed. Please try again.')
    } finally {
      setIsUploadingAvatar(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const handleSaveProfile = async () => {
    setIsSaving(true)
    try {
      const trimmedName = editName.trim()
      const trimmedPhone = editPhone.trim()
      if (trimmedPhone && !/^\d{10}$/.test(trimmedPhone)) {
        toast.error('Phone must be 10 digits')
        return
      }
      const { error } = await supabase.auth.updateUser({
        data: {
          full_name: trimmedName,
          name: trimmedName,
          phone: trimmedPhone ? `+91${trimmedPhone}` : undefined
        }
      })
      if (error) throw error

      // Update local store
      updateUser({
        name: trimmedName || null,
        phone: trimmedPhone ? `+91${trimmedPhone}` : null
      })

      setIsEditing(false)
      toast.success('Profile updated!')
    } catch (err: unknown) {
      logger.error('[ProfilePage] handleSaveProfile:', err)
      toast.error('Failed to update profile')
    } finally {
      setIsSaving(false)
    }
  }

  const handleSaveCompany = async () => {
    // AUTH-8: the same GSTIN format check as the company profile page and agency registration.
    const normalizedGstin = editGstin.toUpperCase().trim()
    if (normalizedGstin && !gstinSchema.safeParse(normalizedGstin).success) {
      toast.error('Invalid GSTIN format')
      return
    }

    setIsSaving(true)
    try {
      // PAN is only edited (and required) for an agency owner. Accounts without an agency row never see a PAN field.
      if (agencyId) {
        if (!editPan.trim()) {
          toast.error('PAN is required')
          return
        }

        const normalizedPan = editPan.toUpperCase().trim()
        if (!/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/.test(normalizedPan)) {
          toast.error('Invalid PAN format')
          return
        }

        // PAN goes to the agency row only, never to login metadata.
        if (normalizedPan !== savedPan) {
          await agencyIdentityApi.savePan(agencyId, normalizedPan)
          setSavedPan(normalizedPan)
        }
      }

      // Read current user data to MERGE (not overwrite) CompanyProfilePage fields
      const { data: { user: freshUser } } = await supabase.auth.getUser()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Supabase user_metadata typed as unknown; merging with runtime company shape
      const { pan: _panNotInMetadata, ...existingCompany } = ((freshUser?.user_metadata as any)?.company || {}) as Record<string, unknown>
      const company = {
        ...existingCompany,          // Preserve address_line1/city/state/pincode etc.
        name: editCompanyName.trim(),
        gstin: normalizedGstin,
        address: editCompanyAddress.trim()  // legacy flat-string field
      }
      const { error } = await supabase.auth.updateUser({ data: { company } })
      if (error) throw error

      // AUTH-8: the card reads the store's user_metadata, and USER_UPDATED does not refresh it.
      updateUser({
        user_metadata: { ...(user?.user_metadata ?? {}), company: company as NonNullable<NonNullable<typeof user>['user_metadata']>['company'] },
      })

      setIsEditingCompany(false)
      toast.success('Company info updated!')
    } catch (err: unknown) {
      logger.error('[ProfilePage] handleSaveCompany:', err)
      toast.error('Failed to update company')
    } finally {
      setIsSaving(false)
    }
  }

  const handleLogout = async () => {
    try {
      await logout()
    } catch (err) {
      logger.error('[ProfilePage] logout error:', err)
    }
    window.location.href = '/login'
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-900">
      <div className="mx-auto max-w-7xl space-y-6 px-4 pb-8 pt-4 md:px-8 md:pb-10 md:pt-8">
        <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div>
            <p className="text-sm font-semibold uppercase tracking-[0.2em] text-primary-600/80">Account Center</p>
            <h1 className="mt-2 text-3xl font-bold text-slate-900 dark:text-white">Profile & Settings</h1>
            <p className="mt-2 max-w-2xl text-sm text-slate-500 dark:text-slate-400 md:text-base">
              Manage your identity, company records, notification preferences, and linked services from one place.
            </p>
          </div>
          <div className="inline-flex items-center gap-3 self-start rounded-2xl border border-emerald-100 bg-white px-4 py-3 text-sm shadow-sm dark:border-emerald-900/40 dark:bg-slate-800">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-400">
              <Shield className="h-5 w-5" />
            </div>
            <div>
              <p className="font-semibold text-slate-900 dark:text-white">{t.verifiedAccount}</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">Profile security and settings are in sync.</p>
            </div>
          </div>
        </div>

        <div className="grid gap-6 xl:grid-cols-[340px_minmax(0,1fr)]">
          <div className="space-y-6 xl:sticky xl:top-24 xl:self-start">
            {/* Profile Header */}
            <div className="card p-6 text-center">
              <div className="relative inline-block mb-4">
                {user?.profile_picture ? (
                  <img
                    src={user.profile_picture}
                    alt={user?.name || 'Profile'}
                    className="w-24 h-24 rounded-full object-cover border-4 border-white shadow-lg"
                  />
                ) : (
                  <div className="w-24 h-24 rounded-full bg-gradient-to-br from-primary-500 to-saffron-500 flex items-center justify-center text-white text-3xl font-bold">
                    {user?.name?.charAt(0) || user?.email?.charAt(0)?.toUpperCase() || 'U'}
                  </div>
                )}
                <button
                  type="button"
                  aria-label="Change profile photo"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isUploadingAvatar}
                  className="absolute bottom-0 right-0 w-8 h-8 bg-white dark:bg-slate-700 rounded-full shadow-lg flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-600 transition-colors disabled:opacity-50"
                >
                  {isUploadingAvatar
                    ? <RefreshCw className="w-4 h-4 animate-spin" />
                    : <Camera className="w-4 h-4" />}
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  aria-label="Upload profile photo"
                  onChange={handleAvatarUpload}
                />
              </div>
              <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                {user?.name || user?.email?.split('@')[0] || 'TruckOpti User'}
              </h2>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                {user?.email || ''}
              </p>
              {user?.login_id && (
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  {'Login ID:'} <span className="font-semibold text-slate-700 dark:text-slate-200">{user.login_id}</span>
                </p>
              )}
              <div className="flex items-center justify-center gap-2 mt-2 text-sm text-green-600">
                <Shield className="w-4 h-4" />
                <span>{t.verifiedAccount}</span>
              </div>
              <button
                onClick={() => {
                  setIsEditing(!isEditing)
                  setEditName(user?.name || '')
                  setEditPhone(user?.phone?.replace('+91', '') || '')
                }}
                className="mt-3 inline-flex items-center gap-1.5 text-sm text-primary-600 hover:text-primary-700 font-medium"
              >
                <Edit3 className="w-4 h-4" />
                {isEditing ? ('Cancel') : ('Edit Profile')}
              </button>
            </div>

            {/* Edit Profile Form */}
            {isEditing && (
              <div className="card p-4 space-y-4 border-2 border-primary-200 dark:border-primary-800">
                <h2 className="font-semibold text-slate-900 dark:text-white">
                  {'Edit Profile'}
                </h2>
                <div>
                  <label htmlFor="profile-field-1" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {'Full Name'}
                  </label>
                  <input id="profile-field-1"
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="input w-full"
                    placeholder={'Enter your name'}
                  />
                </div>
                <div>
                  <label htmlFor="profile-field-2" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {'Phone Number'}
                  </label>
                  <div className="flex items-center gap-2">
                    <span className="text-sm text-slate-500 font-medium">+91</span>
                    <input id="profile-field-2"
                      type="tel"
                      inputMode="numeric"
                      value={editPhone}
                      onChange={(e) => setEditPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                      className="input flex-1"
                      placeholder="98765 43210"
                    />
                  </div>
                </div>
                <div className="flex gap-3">
                  <button
                    onClick={handleSaveProfile}
                    disabled={isSaving}
                    className="btn btn-primary flex-1"
                  >
                    {isSaving ? (
                      <div className="spinner w-4 h-4" />
                    ) : (
                      <Save className="w-4 h-4" />
                    )}
                    <span>{'Save'}</span>
                  </button>
                  <button aria-label="Close edit profile"
                    onClick={() => setIsEditing(false)}
                    className="btn btn-secondary"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}

            {/* Location Sharing */}
            <div className="card p-4">
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-saffron-100 dark:bg-saffron-900/30 flex items-center justify-center text-saffron-600">
                    <Globe className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="font-medium text-slate-900 dark:text-white">
                      {t.locationSharing}
                    </p>
                    <p className="text-sm text-slate-500">
                      {t.locationDesc}
                    </p>
                  </div>
                </div>
                <label className="relative inline-flex items-center cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isLocationSharing}
                    onChange={(e) => handleLocationSharingChange(e.target.checked)}
                    className="sr-only peer"
                  />
                  <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-primary-300 dark:peer-focus:ring-primary-800 rounded-full peer dark:bg-slate-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-slate-600 peer-checked:bg-primary-600"></div>
                </label>
              </div>
            </div>

            {/* App Info */}
            <div className="card p-4 space-y-3">
              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-500">{'App Version'}</span>
                <span className="text-slate-700 dark:text-slate-300">2.0.0-beta</span>
              </div>
              <div className="rounded-2xl bg-slate-50 px-3 py-2 text-xs text-slate-500 dark:bg-slate-800/70 dark:text-slate-400">
                Changes here sync with your current account metadata and linked workspace settings.
              </div>
            </div>

            {/* Logout Button */}
            <button
              onClick={handleLogout}
              className="w-full btn bg-red-50 text-red-600 hover:bg-red-100 dark:bg-red-900/20 dark:hover:bg-red-900/30"
            >
              <LogOut className="w-5 h-5" />
              <span>{t.logout}</span>
            </button>
          </div>

          <div className="space-y-6">
            {/* Contact Info */}
            <div className="card divide-y divide-slate-100 dark:divide-slate-700">
              <h2 className="px-4 py-3 font-semibold text-slate-900 dark:text-white">
                {t.contactInfo}
              </h2>
              <div className="grid gap-0 md:grid-cols-2">
                <div className="p-4 flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-green-100 dark:bg-green-900/30 flex items-center justify-center text-green-600">
                    <Phone className="w-5 h-5" />
                  </div>
                  <div className="flex-1">
                    <p className="text-sm text-slate-500">{t.phone}</p>
                    <p className="font-medium text-slate-900 dark:text-white">
                      {user?.phone || ('Not added yet')}
                    </p>
                  </div>
                  {user?.phone_verified ? (
                    <span className="badge badge-success">{t.verified}</span>
                  ) : (
                    <span className="text-xs text-slate-600 dark:text-slate-400">{'Add phone'}</span>
                  )}
                </div>
                <div className="p-4 flex items-center gap-3 border-t border-slate-100 dark:border-slate-700 md:border-l md:border-t-0">
                  <div className="w-10 h-10 rounded-full bg-blue-100 dark:bg-blue-900/30 flex items-center justify-center text-blue-600">
                    <Mail className="w-5 h-5" />
                  </div>
                  <div className="flex-1">
                    <p className="text-sm text-slate-500">{t.email}</p>
                    <p className="font-medium text-slate-900 dark:text-white">
                      {user?.email || ('Not added yet')}
                    </p>
                  </div>
                  {user?.email ? (
                    <span className="badge badge-success">{t.verified}</span>
                  ) : (
                    <ChevronRight className="w-5 h-5 text-slate-400" />
                  )}
                </div>
                {user?.login_id && (
                  <div className="p-4 flex items-center gap-3 border-t border-slate-100 dark:border-slate-700">
                    <div className="w-10 h-10 rounded-full bg-amber-100 dark:bg-amber-900/30 flex items-center justify-center text-amber-600">
                      <Shield className="w-5 h-5" />
                    </div>
                    <div className="flex-1">
                      <p className="text-sm text-slate-500">{'Login ID'}</p>
                      <p className="font-medium text-slate-900 dark:text-white">{user.login_id}</p>
                    </div>
                  </div>
                )}
                <div className={`p-4 flex items-center gap-3 border-t border-slate-100 dark:border-slate-700 ${user?.login_id ? 'md:border-l' : ''}`}>
                  <div className="w-10 h-10 rounded-full bg-purple-100 dark:bg-purple-900/30 flex items-center justify-center text-purple-600">
                    <MapPin className="w-5 h-5" />
                  </div>
                  <div className="flex-1">
                    <p className="text-sm text-slate-500">{t.location}</p>
                    <p className="font-medium text-slate-900 dark:text-white">
                      {'Tap to set location'}
                    </p>
                  </div>
                  <ChevronRight className="w-5 h-5 text-slate-400" />
                </div>
              </div>
            </div>

            {/* Company Information */}
            <div className="card divide-y divide-slate-100 dark:divide-slate-700">
              <div className="px-4 py-3 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                <h2 className="font-semibold text-slate-900 dark:text-white">
                  {t.companyInfo}
                </h2>
                <div className="flex items-center gap-3">
                  <button
                    onClick={() => navigate('/settings/company')}
                    className="text-xs text-primary-600 hover:text-primary-700 font-medium flex items-center gap-1"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    {'Full Profile'}
                  </button>
                  <button
                    onClick={() => {
                      setIsEditingCompany(!isEditingCompany)
                      if (!isEditingCompany) {
                        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- user_metadata is untyped; accessing runtime company data
                        const company = (user?.user_metadata as any)?.company || {}
                        setEditCompanyName(company.name || '')
                        setEditGstin(company.gstin || '')
                        setEditPan(savedPan)
                        setEditCompanyAddress(company.address || '')
                      }
                    }}
                    className="text-sm text-primary-600 hover:text-primary-700 font-medium flex items-center gap-1"
                  >
                    <Edit3 className="w-4 h-4" />
                    {isEditingCompany ? ('Cancel') : ('Edit')}
                  </button>
                </div>
              </div>

              {!isEditingCompany && (
                <div className="grid gap-0 md:grid-cols-2">
                  <div className="p-4 flex items-center gap-3">
                    <div className="w-10 h-10 rounded-full bg-orange-100 dark:bg-orange-900/30 flex items-center justify-center text-orange-600">
                      <Globe className="w-5 h-5" />
                    </div>
                    <div className="flex-1">
                      <p className="text-sm text-slate-500">{t.companyName}</p>
                      <p className="font-medium text-slate-900 dark:text-white">
                        {companyInfo.name || t.notAdded}
                      </p>
                    </div>
                  </div>
                  <div className="p-4 flex items-center gap-3 border-t border-slate-100 dark:border-slate-700 md:border-l md:border-t-0">
                    <div className="w-10 h-10 rounded-full bg-indigo-100 dark:bg-indigo-900/30 flex items-center justify-center text-indigo-600">
                      <Shield className="w-5 h-5" />
                    </div>
                    <div className="flex-1">
                      <p className="text-sm text-slate-500">{t.gstin}</p>
                      <p className="font-medium text-slate-900 dark:text-white">
                        {companyInfo.gstin || t.notAdded}
                      </p>
                    </div>
                  </div>
                  <div className="p-4 flex items-center gap-3 border-t border-slate-100 dark:border-slate-700">
                    <div className="w-10 h-10 rounded-full bg-amber-100 dark:bg-amber-900/30 flex items-center justify-center text-amber-600">
                      <Shield className="w-5 h-5" />
                    </div>
                    <div className="flex-1">
                      <p className="text-sm text-slate-500">{'PAN Number'}</p>
                      <p className="font-medium text-slate-900 dark:text-white" data-testid="profile-pan-value">
                        {agencyId
                          ? (savedPan || t.notAdded)
                          : (agencyChecked ? 'Added by the agency owner' : t.notAdded)}
                      </p>
                    </div>
                  </div>
                  <div className="p-4 flex items-center gap-3 border-t border-slate-100 dark:border-slate-700 md:border-l">
                    <div className="w-10 h-10 rounded-full bg-teal-100 dark:bg-teal-900/30 flex items-center justify-center text-teal-600">
                      <MapPin className="w-5 h-5" />
                    </div>
                    <div className="flex-1">
                      <p className="text-sm text-slate-500">{t.companyAddress}</p>
                      <p className="font-medium text-slate-900 dark:text-white">
                        {companyInfo.address ||
                          [companyInfo.address_line1, companyInfo.city, companyInfo.state, companyInfo.pincode]
                            .filter(Boolean).join(', ') ||
                          t.notAdded}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {isEditingCompany && (
                <div className="p-4 grid gap-4 md:grid-cols-2">
                  <div>
                    <label htmlFor="profile-field-3" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                      {t.companyName}
                    </label>
                    <input id="profile-field-3"
                      type="text"
                      value={editCompanyName}
                      onChange={(e) => setEditCompanyName(e.target.value)}
                      className="input w-full"
                      placeholder={'Enter company name'}
                    />
                  </div>
                  <div>
                    <label htmlFor="profile-field-4" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                      {t.gstin}
                    </label>
                    <input id="profile-field-4"
                      type="text"
                      value={editGstin}
                      onChange={(e) => setEditGstin(e.target.value.replace(/[^a-zA-Z0-9]/g, '').slice(0, 15))}
                      className="input w-full font-mono"
                      placeholder={t.gstinPlaceholder}
                    />
                    <p className="text-xs text-slate-500 mt-1">15 characters (e.g., 27AABCU9603R1ZX)</p>
                  </div>
                  {agencyId ? (
                    <div>
                      <label htmlFor="profile-field-5" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                        {'PAN Number'}
                      </label>
                      <input id="profile-field-5"
                        type="text"
                        value={editPan}
                        onChange={(e) => setEditPan(e.target.value.replace(/[^a-zA-Z0-9]/g, '').slice(0, 10))}
                        className="input w-full font-mono"
                        placeholder={'ABCDE1234F'}
                      />
                      <p className="text-xs text-slate-500 mt-1">10 characters (e.g., ABCDE1234F)</p>
                    </div>
                  ) : (
                    <div data-testid="profile-pan-note">
                      <p className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">{'PAN Number'}</p>
                      <p className="text-xs text-slate-500">PAN is added by the agency owner.</p>
                    </div>
                  )}
                  <div className="md:col-span-2">
                    <label htmlFor="profile-field-6" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                      {t.companyAddress}
                    </label>
                    <textarea id="profile-field-6"
                      value={editCompanyAddress}
                      onChange={(e) => setEditCompanyAddress(e.target.value)}
                      className="input w-full"
                      rows={3}
                      placeholder={t.companyAddressPlaceholder}
                    />
                  </div>
                  <div className="flex gap-3 md:col-span-2">
                    <button
                      onClick={handleSaveCompany}
                      disabled={isSaving}
                      className="btn btn-primary flex-1"
                    >
                      {isSaving ? (
                        <div className="spinner w-4 h-4" />
                      ) : (
                        <Save className="w-4 h-4" />
                      )}
                      <span>{'Save'}</span>
                    </button>
                    <button aria-label="Close edit company"
                      onClick={() => setIsEditingCompany(false)}
                      className="btn btn-secondary"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Google Account */}
            {user?.google_linked && (
              <div className="card divide-y divide-slate-100 dark:divide-slate-700">
                <h2 className="px-4 py-3 font-semibold text-slate-900 dark:text-white">
                  Connected Accounts
                </h2>
                <div className="p-4">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-full bg-white border border-slate-200 flex items-center justify-center">
                      <svg viewBox="0 0 24 24" className="w-6 h-6">
                        <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                        <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                        <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                        <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
                      </svg>
                    </div>
                    <div className="flex-1">
                      <p className="font-medium text-slate-900 dark:text-white">Google Account</p>
                      <p className="text-sm text-slate-500">{user?.email || 'Connected'}</p>
                    </div>
                    <span className="badge badge-success text-xs">Linked</span>
                  </div>
                </div>
              </div>
            )}

            {/* Notifications */}
            <div className="card divide-y divide-slate-100 dark:divide-slate-700">
              <h2 className="px-4 py-3 font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                <Bell className="w-5 h-5" />
                {t.notifications}
              </h2>
              {Object.entries(notifications).map(([key, value]) => (
                <div key={key} className="p-4 flex items-center justify-between gap-4">
                  <div>
                    <span className="text-slate-700 dark:text-slate-300 capitalize font-medium">
                      {key === 'sms' ? ('SMS Alerts') :
                        key === 'push' ? ('Push Notifications') :
                          ('Email Updates')}
                    </span>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">{t.notificationDesc}</p>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      checked={value as boolean}
                      onChange={(e) => handleNotificationChange(key, e.target.checked)}
                      className="sr-only peer"
                    />
                    <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-primary-300 dark:peer-focus:ring-primary-800 rounded-full peer dark:bg-slate-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-slate-600 peer-checked:bg-primary-600"></div>
                  </label>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="text-center text-xs text-slate-600 dark:text-slate-400 pb-4">
          <p>TruckOpti India • Made with ❤️ in India</p>
          <p className="mt-1">© 2026 All Rights Reserved</p>
        </div>
      </div>
    </div>
  )
}

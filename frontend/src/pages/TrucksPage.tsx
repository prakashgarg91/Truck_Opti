import { useState, useEffect } from 'react'
import { Truck, Plus, Edit2, Trash2, ChevronLeft, Search, X, Save, Database } from 'lucide-react'
import EmptyState from '../components/EmptyState'
import AdminLoadError from './AdminLoadError'
import { useNavigate } from 'react-router-dom'
import { useQuery, useMutation } from '@tanstack/react-query'
import { trucksLocalApi } from '../services/localApi'
import { truckTypeSchema, validateWithZod } from '../utils/validators'
import toast from 'react-hot-toast'
import { queryClient } from '../lib/queryClient'
import { useAuthStore } from '../stores/authStore'
import { useDebouncedCallback } from '../hooks/useDebounce'
import { logger } from '../utils/logger'
import { formatCurrency } from '../utils/formatters'

interface TruckType {
  id: string
  name: string
  name_hi?: string
  length: number
  width: number
  height: number
  capacity: number
  cost_per_km?: number
  available?: number
  category?: string
}

const DEFAULT_INDIAN_TRUCKS = [
  {
    name: 'Tata Ace 7.5ft',
    length: 228, // 7.5 ft in cm
    width: 152,  // 5 ft in cm
    height: 152, // 5 ft in cm
    capacity: 750,
    cost_per_km: 12,
    available: 10,
    category: 'Mini Truck'
  },
  {
    name: 'Tata 407 9ft',
    length: 274, // 9 ft in cm
    width: 183,  // 6 ft in cm
    height: 183, // 6 ft in cm
    capacity: 2500,
    cost_per_km: 18,
    available: 8,
    category: 'Light Commercial'
  },
  {
    name: 'Eicher 14ft',
    length: 427, // 14 ft in cm
    width: 198,  // 6.5 ft in cm
    height: 198, // 6.5 ft in cm
    capacity: 4000,
    cost_per_km: 22,
    available: 6,
    category: 'Medium Commercial'
  },
  {
    name: 'Eicher 17ft',
    length: 518, // 17 ft in cm
    width: 213,  // 7 ft in cm
    height: 213, // 7 ft in cm
    capacity: 6000,
    cost_per_km: 28,
    available: 5,
    category: 'Medium Commercial'
  },
  {
    name: 'Eicher 19ft',
    length: 579, // 19 ft in cm
    width: 213,  // 7 ft in cm
    height: 213, // 7 ft in cm
    capacity: 7500,
    cost_per_km: 32,
    available: 4,
    category: 'Heavy Commercial'
  },
  {
    name: 'BharatBenz 32ft',
    length: 975, // 32 ft in cm
    width: 244,  // 8 ft in cm
    height: 244, // 8 ft in cm
    capacity: 15000,
    cost_per_km: 45,
    available: 3,
    category: 'Heavy Commercial'
  },
  {
    name: 'Tata LPT 3718 36ft',
    length: 1097, // 36 ft in cm
    width: 259,   // 8.5 ft in cm
    height: 259,  // 8.5 ft in cm
    capacity: 20000,
    cost_per_km: 55,
    available: 2,
    category: 'Extra Heavy'
  }
]

export default function TrucksPage() {
  const navigate = useNavigate()
  const { user } = useAuthStore()
  const [search, setSearch] = useState('')
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [editingTruck, setEditingTruck] = useState<TruckType | null>(null)
  const [formData, setFormData] = useState({
    name: '',
    name_hi: '',
    length: 0,
    width: 0,
    height: 0,
    capacity: 0,
    cost_per_km: 0,
    available: 1
  })

  useEffect(() => {
    document.title = 'Vehicle types - TruckOpti'
  }, [])

  // React Query: Fetch trucks data
  const {
    data: trucks = [],
    isLoading: loading,
    isError: loadError,
    refetch
  } = useQuery({
    queryKey: ['trucks'],
    queryFn: trucksLocalApi.getAll,
  })

  // React Query: Create truck mutation
  const createMutation = useMutation({
    mutationFn: trucksLocalApi.create,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['trucks'] })
      toast.success('Vehicle type added successfully')
      setIsModalOpen(false)
      resetForm()
    },
    onError: (error: Error) => {
      logger.error('Failed to create truck:', error)
      toast.error('Failed to create truck')
    },
  })

  // React Query: Update truck mutation
  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<TruckType> }) =>
      trucksLocalApi.update(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['trucks'] })
      toast.success('Vehicle type updated successfully')
      setIsModalOpen(false)
      resetForm()
    },
    onError: (error: Error) => {
      logger.error('Failed to update truck:', error)
      toast.error('Failed to update truck')
    },
  })

  // React Query: Delete truck mutation
  const deleteMutation = useMutation({
    mutationFn: trucksLocalApi.delete,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['trucks'] })
      toast.success('Vehicle type deleted successfully')
    },
    onError: (error: Error) => {
      logger.error('Failed to delete truck:', error)
      toast.error('Failed to delete truck')
    },
  })

  // React Query: Seed default trucks mutation
  const seedMutation = useMutation({
    mutationFn: async () => {
      if (!user) {
        throw new Error('Please login to seed trucks')
      }

      // Check if trucks already exist
      const existingNamesList = await trucksLocalApi.getExistingNames(DEFAULT_INDIAN_TRUCKS.map(t => t.name))
      const existingNames = new Set(existingNamesList)
      const trucksToAdd = DEFAULT_INDIAN_TRUCKS.filter(t => !existingNames.has(t.name))

      if (trucksToAdd.length === 0) {
        throw new Error('All default trucks already exist!')
      }

      // Insert trucks
      await trucksLocalApi.createMany(trucksToAdd as Array<Record<string, unknown>>)
      return trucksToAdd.length
    },
    onSuccess: (count) => {
      queryClient.invalidateQueries({ queryKey: ['trucks'] })
      toast.success(`Added ${count} default Indian trucks!`)
    },
    onError: (error: Error) => {
      logger.error('Failed to seed trucks:', error)
      if (error.message === 'All default trucks already exist!') {
        toast('Default trucks already added.')
      } else {
        toast.error('Failed to add default trucks')
      }
    },
  })

  const resetForm = () => {
    setEditingTruck(null)
    setFormData({
      name: '',
      name_hi: '',
      length: 0,
      width: 0,
      height: 0,
      capacity: 0,
      cost_per_km: 0,
      available: 1
    })
  }

  // Debounced update functions for dimension inputs to improve performance
  const debouncedSetLength = useDebouncedCallback((value: number) => {
    setFormData(prev => ({ ...prev, length: value }))
  }, 300)

  const debouncedSetWidth = useDebouncedCallback((value: number) => {
    setFormData(prev => ({ ...prev, width: value }))
  }, 300)

  const debouncedSetHeight = useDebouncedCallback((value: number) => {
    setFormData(prev => ({ ...prev, height: value }))
  }, 300)

  const debouncedSetCapacity = useDebouncedCallback((value: number) => {
    setFormData(prev => ({ ...prev, capacity: value }))
  }, 300)

  const debouncedSetCostPerKm = useDebouncedCallback((value: number) => {
    setFormData(prev => ({ ...prev, cost_per_km: value }))
  }, 300)

  const handleOpenModal = (truck?: TruckType) => {
    if (truck) {
      setEditingTruck(truck)
      setFormData({
        name: truck.name,
        name_hi: truck.name_hi || '',
        length: truck.length,
        width: truck.width,
        height: truck.height,
        capacity: truck.capacity,
        cost_per_km: truck.cost_per_km || 0,
        available: truck.available || 1
      })
    } else {
      resetForm()
    }
    setIsModalOpen(true)
  }

  const [formErrors, setFormErrors] = useState<Record<string, string>>({})

  const handleSave = () => {
    // Validate with Zod
    const result = validateWithZod(truckTypeSchema, {
      name: formData.name,
      length: formData.length,
      width: formData.width,
      height: formData.height,
      capacity: formData.capacity,
    })

    if (!result.success) {
      const errors = result.errors?.reduce((acc: Record<string, string>, err: string) => {
        const [field, msg] = err.split(': ')
        acc[field] = msg
        return acc
      }, {}) || {}
      setFormErrors(errors)
      return
    }

    setFormErrors({})
    if (editingTruck) {
      updateMutation.mutate({ id: editingTruck.id, data: formData })
    } else {
      createMutation.mutate(formData)
    }
  }

  // Inline confirm (no native window.confirm): delete is staged, then confirmed in the dialog below.
  const [pendingDelete, setPendingDelete] = useState<TruckType | null>(null)

  const handleDelete = (truck: TruckType) => {
    setPendingDelete(truck)
  }

  const confirmDelete = () => {
    if (!pendingDelete) return
    deleteMutation.mutate(pendingDelete.id)
    setPendingDelete(null)
  }

  const filteredTrucks = trucks.filter((t: TruckType) =>
    t.name.toLowerCase().includes(search.toLowerCase())
  )

  const formatDimension = (cm: number) => {
    const feet = cm / 30.48
    return `${Math.round(feet)}ft`
  }

  const isMutating = createMutation.isPending || updateMutation.isPending || deleteMutation.isPending || seedMutation.isPending

  return (
    <div className="p-4 md:p-8 max-w-7xl mx-auto space-y-6 pb-8 md:pb-12">
      <div className="flex items-center gap-4">
        <button aria-label="Back to management"
          onClick={() => navigate('/management')}
          className="min-h-[44px] min-w-[44px] p-2 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-full transition-colors"
        >
          <ChevronLeft className="w-6 h-6" />
        </button>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
          {'Vehicle types'}
        </h1>
      </div>

      {/* Seed Default Trucks Button */}
      {trucks.length === 0 && !loading && (
        <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-2xl p-6 text-center">
          <Database className="w-12 h-12 text-blue-500 mx-auto mb-3" />
          <h3 className="font-semibold text-slate-900 dark:text-white mb-2">
            {'No vehicle types found'}
          </h3>
          <p className="text-sm text-slate-500 dark:text-slate-400 mb-4">
            Seed common Indian truck types to get started.
          </p>
          <button
            onClick={() => seedMutation.mutate()}
            disabled={seedMutation.isPending}
            className="btn btn-primary"
          >
            {seedMutation.isPending ? (
              <>
                <div className="spinner w-4 h-4" />
                {'Seeding...'}
              </>
            ) : (
              <>
                <Database className="w-4 h-4" />
                {'Add default vehicle types'}
              </>
            )}
          </button>
        </div>
      )}

      <div className="flex gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
          <input aria-label={'Search trucks...'}
            type="text"
            placeholder={'Search trucks...'}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-10 pr-4 py-2.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 outline-none transition-all"
          />
        </div>
        {trucks.length > 0 && (
          <button
            onClick={() => seedMutation.mutate()}
            disabled={seedMutation.isPending}
            className="bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 p-2.5 rounded-xl transition-all"
            title={'Seed default trucks'}
          >
            {seedMutation.isPending ? <div className="spinner w-5 h-5" /> : <Database className="w-5 h-5" />}
          </button>
        )}
        <button aria-label="Add truck type"
          onClick={() => handleOpenModal()}
          className="bg-primary-600 hover:bg-primary-700 text-white p-2.5 rounded-xl shadow-lg shadow-primary-600/20 transition-all"
        >
          <Plus className="w-6 h-6" />
        </button>
      </div>

      {loading ? (
        <div role="status" className="flex flex-col items-center justify-center py-12 space-y-4">
          <div className="w-12 h-12 border-4 border-primary-500 border-t-transparent rounded-full animate-spin" />
          <p className="text-slate-500">Loading fleet data...</p>
        </div>
      ) : loadError ? (
        <AdminLoadError what="truck types" onRetry={() => { void refetch() }} />
      ) : filteredTrucks.length === 0 ? (
        <EmptyState
          icon={Truck}
          title={'No trucks found'}
          description={'Try a different search or add a new truck type.'}
          actionLabel={'Add Truck'}
          onAction={() => handleOpenModal()}
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {filteredTrucks.map((truck: TruckType) => (
            <div
              key={truck.id}
              className="bg-white dark:bg-slate-800 rounded-2xl p-4 border border-slate-200 dark:border-slate-700 shadow-sm"
            >
              <div className="flex items-start justify-between">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 bg-blue-100 dark:bg-blue-900/30 rounded-xl text-blue-600">
                    <Truck className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 className="font-bold text-slate-900 dark:text-white">{truck.name}</h3>
                    {truck.category && (
                      <span className="inline-block mt-1 text-[10px] bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-400 px-2 py-0.5 rounded-full">
                        {truck.category}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex gap-1">
                  <button aria-label={`Edit ${truck.name}`}
                    onClick={() => handleOpenModal(truck)}
                    disabled={isMutating}
                    className="min-h-[44px] min-w-[44px] p-2 text-slate-400 hover:text-primary-500 hover:bg-primary-50 dark:hover:bg-primary-900/20 rounded-lg transition-all"
                  >
                    <Edit2 className="w-4 h-4" />
                  </button>
                  <button aria-label={`Delete ${truck.name}`}
                    onClick={() => handleDelete(truck)}
                    disabled={deleteMutation.isPending}
                    className="min-h-[44px] min-w-[44px] p-2 text-slate-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-lg transition-all"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-4 gap-2">
                <div className="bg-slate-50 dark:bg-slate-900/50 p-2 rounded-lg text-center">
                  <p className="text-[10px] uppercase text-slate-600 dark:text-slate-400 font-bold">Dimensions</p>
                  <p className="text-xs font-medium">{formatDimension(truck.length)} × {formatDimension(truck.width)} × {formatDimension(truck.height)}</p>
                </div>
                <div className="bg-slate-50 dark:bg-slate-900/50 p-2 rounded-lg text-center">
                  <p className="text-[10px] uppercase text-slate-600 dark:text-slate-400 font-bold">Capacity</p>
                  <p className="text-xs font-medium">{(truck.capacity / 1000).toFixed(1)}T</p>
                </div>
                <div className="bg-slate-50 dark:bg-slate-900/50 p-2 rounded-lg text-center min-w-0">
                  <p className="text-[10px] uppercase text-slate-600 dark:text-slate-400 font-bold">Volume</p>
                  <p className="text-xs font-medium truncate">{(truck.length * truck.width * truck.height / 1000000).toFixed(1)}m³</p>
                </div>
                <div className="bg-slate-50 dark:bg-slate-900/50 p-2 rounded-lg text-center min-w-0">
                  <p className="text-[10px] uppercase text-slate-600 dark:text-slate-400 font-bold">Cost/km</p>
                  <p className="text-xs font-medium truncate">{formatCurrency(truck.cost_per_km || 0)}</p>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Delete confirmation */}
      {pendingDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div role="alertdialog" aria-modal="true" aria-labelledby="delete-truck-title" aria-describedby="delete-truck-desc" className="bg-white dark:bg-slate-800 w-full max-w-sm rounded-2xl p-6 space-y-4 shadow-xl">
            <h2 id="delete-truck-title" className="text-lg font-bold">Delete this truck type?</h2>
            <p id="delete-truck-desc" className="text-sm text-slate-500 dark:text-slate-400">{`"${pendingDelete.name}" will be removed from the truck list.`}</p>
            <div className="flex gap-3">
              <button type="button" onClick={() => setPendingDelete(null)} className="flex-1 min-h-[44px] px-4 py-2.5 border border-slate-200 dark:border-slate-700 rounded-xl font-medium hover:bg-slate-100 dark:hover:bg-slate-800">
                Cancel
              </button>
              <button type="button" onClick={confirmDelete} className="flex-1 min-h-[44px] px-4 py-2.5 bg-red-600 text-white rounded-xl font-medium hover:bg-red-700">
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add/Edit Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div role="dialog" aria-modal="true" aria-labelledby="truck-dialog-title" className="bg-white dark:bg-slate-800 w-full max-w-md rounded-3xl shadow-2xl overflow-hidden animate-scale-in">
            <div className="p-6 border-b border-slate-100 dark:border-slate-700 flex items-center justify-between">
              <h2 id="truck-dialog-title" className="text-xl font-bold">{editingTruck ? 'Edit Truck' : 'Add New Truck'}</h2>
              <button aria-label="Close truck dialog" onClick={() => setIsModalOpen(false)} className="min-h-[44px] min-w-[44px] p-2 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-full">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div>
                <label htmlFor="trucks-field-1" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Truck Name (English)</label>
                <input id="trucks-field-1"
                  type="text"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  className="w-full px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 outline-none"
                  placeholder="e.g. Tata 407, Eicher 10.50"
                />
                {formErrors.name && <p className="text-red-500 text-xs mt-1">{formErrors.name}</p>}
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label htmlFor="trucks-field-2" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Capacity (kg)</label>
                  <input id="trucks-field-2"
                    type="number"
                    defaultValue={formData.capacity}
                    onChange={(e) => debouncedSetCapacity(Number(e.target.value))}
                    className="w-full px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 outline-none"
                  />
                  {formErrors.capacity && <p className="text-red-500 text-xs mt-1">{formErrors.capacity}</p>}
                </div>
                <div>
                  <label htmlFor="trucks-field-3" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Cost per km (?)</label>
                  <input id="trucks-field-3"
                    type="number"
                    defaultValue={formData.cost_per_km}
                    onChange={(e) => debouncedSetCostPerKm(Number(e.target.value))}
                    className="w-full px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label htmlFor="trucks-field-4" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Length (cm)</label>
                  <input id="trucks-field-4"
                    type="number"
                    defaultValue={formData.length}
                    onChange={(e) => debouncedSetLength(Number(e.target.value))}
                    className="w-full px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 outline-none"
                    placeholder="e.g. 427 for 14ft"
                  />
                  {formErrors.length && <p className="text-red-500 text-xs mt-1">{formErrors.length}</p>}
                </div>
                <div>
                  <label htmlFor="trucks-field-5" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Width (cm)</label>
                  <input id="trucks-field-5"
                    type="number"
                    defaultValue={formData.width}
                    onChange={(e) => debouncedSetWidth(Number(e.target.value))}
                    className="w-full px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 outline-none"
                  />
                  {formErrors.width && <p className="text-red-500 text-xs mt-1">{formErrors.width}</p>}
                </div>
                <div>
                  <label htmlFor="trucks-field-6" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Height (cm)</label>
                  <input id="trucks-field-6"
                    type="number"
                    defaultValue={formData.height}
                    onChange={(e) => debouncedSetHeight(Number(e.target.value))}
                    className="w-full px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 outline-none"
                  />
                  {formErrors.height && <p className="text-red-500 text-xs mt-1">{formErrors.height}</p>}
                </div>
              </div>

              <div>
                <label htmlFor="trucks-field-7" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Available Count</label>
                <input id="trucks-field-7"
                  type="number"
                  value={formData.available}
                  onChange={(e) => setFormData({ ...formData, available: Number(e.target.value) })}
                  className="w-full px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 outline-none"
                  min={0}
                />
              </div>
            </div>

            <div className="p-6 bg-slate-50 dark:bg-slate-900/50 flex gap-3">
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="flex-1 min-h-[44px] px-4 py-2.5 border border-slate-200 dark:border-slate-700 rounded-xl font-medium hover:bg-slate-100 dark:hover:bg-slate-800 transition-all"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSave}
                disabled={createMutation.isPending || updateMutation.isPending}
                className="flex-1 min-h-[44px] px-4 py-2.5 bg-primary-600 text-white rounded-xl font-medium hover:bg-primary-700 shadow-lg shadow-primary-600/20 flex items-center justify-center gap-2 transition-all disabled:opacity-50"
              >
                {(createMutation.isPending || updateMutation.isPending) ? (
                  <div className="spinner w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                ) : (
                  <Save className="w-4 h-4" />
                )}
                Save Truck
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

import { createElement } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import toast from 'react-hot-toast'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routeCost } from '../lib/routeBooking'
import { estimatedRoadKm, locateCity } from '../lib/routeOptimizer/distance'
import { BUILTIN_TRUCK_CATALOG } from '../lib/truckCatalog'

// Book shipment (/booking/new). Covers the booking form states and the e-way bill step
// shown after a booking. The e-way bill "NIC API integration coming soon" copy is pinned
// on purpose: it documents a known limitation (evidence gap 4) until NIC is wired.

const api = vi.hoisted(() => ({
    createBooking: vi.fn(),
    updateEWayBill: vi.fn(),
    rpc: vi.fn(),
    saleOrderStatus: vi.fn(),
}))

vi.mock('../lib/supabase', () => ({
    supabase: { rpc: api.rpc },
}))
vi.mock('../services/supabaseApi', () => ({
    customerShipmentsApi: { createBooking: api.createBooking, updateEWayBill: api.updateEWayBill },
    saleOrdersSupabaseApi: { updateStatus: api.saleOrderStatus },
}))
vi.mock('../stores/authStore', () => ({
    useAuthStore: () => ({ user: { id: 'user-1', role: 'user' } }),
}))
vi.mock('../hooks/useSubscription', () => ({
    useSubscription: () => ({ isExpired: false }),
}))
vi.mock('react-hot-toast', () => ({
    default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}))

import NewShipmentPage, { freightEstimate } from './NewShipmentPage'
import { parsePincodeTable, placeLocator } from '../lib/routeOptimizer/pincodes'

function renderPage() {
    return render(createElement(MemoryRouter, null, createElement(NewShipmentPage)))
}

function fillRequiredFields() {
    fireEvent.change(document.getElementById('ship-pickup-city') as HTMLElement, { target: { value: 'Mumbai' } })
    fireEvent.change(document.getElementById('ship-delivery-city') as HTMLElement, { target: { value: 'Pune' } })
    fireEvent.change(document.getElementById('ship-weight-kg') as HTMLElement, { target: { value: '2000' } })
    fireEvent.change(document.getElementById('ship-pickup-date') as HTMLElement, { target: { value: '2027-01-10' } })
}

function cityFreight(from: string, to: string, vehicleType: string): number | null {
    const a = locateCity(from)
    const b = locateCity(to)
    if (!a || !b) throw new Error(`unknown city: ${from} or ${to}`)
    return routeCost(estimatedRoadKm(a, b), vehicleType, BUILTIN_TRUCK_CATALOG).amount
}

beforeEach(() => {
    vi.clearAllMocks()
    api.createBooking.mockResolvedValue({ id: 'ship-uuid-1' })
    api.rpc.mockResolvedValue({ data: 3, error: null })
    api.updateEWayBill.mockResolvedValue(undefined)
})

afterEach(() => cleanup())

describe('freightEstimate with PIN codes (BOOK-2)', () => {
    // Fixture in thousandths of a degree: 400001 near Mumbai, 110001 near Delhi.
    const pinTable = parsePincodeTable({ credit: 'test fixture', data: [400001, 18960, 72833, 110001, 28614, 77209] })

    it('prices a PIN-only pickup and delivery with a positive amount', () => {
        const result = freightEstimate('400001', '110001', 'eicher_14ft', BUILTIN_TRUCK_CATALOG, null, placeLocator(pinTable))
        if (!result.ok) throw new Error(result.reason)
        expect(result.km).toBeGreaterThan(0)
        expect(result.amount).toBeGreaterThan(0)
    })

    it('without the PIN table, PIN-only text gives the reason, but city names still price', () => {
        const pinOnly = freightEstimate('400001', '110001', 'eicher_14ft', BUILTIN_TRUCK_CATALOG, null, placeLocator(null))
        expect(pinOnly.ok).toBe(false)
        const cities = freightEstimate('Mumbai', 'Pune', 'eicher_14ft', BUILTIN_TRUCK_CATALOG, null, placeLocator(null))
        expect(cities.ok).toBe(true)
    })

    it('unknown text with no PIN code still gives the reason and asks for a city or PIN', () => {
        const result = freightEstimate('Somewhere Village', '110001', 'eicher_14ft', BUILTIN_TRUCK_CATALOG, null, placeLocator(pinTable))
        if (result.ok) throw new Error('expected a reason')
        expect(result.reason).toContain('the pickup city is not a known city')
        expect(result.reason).toContain('include the 6-digit PIN code')
    })
})

describe('NewShipmentPage', () => {
    it('saves the declared goods value as estimated_value only; freight (estimated_cost) is the rate-card estimate, not the goods value (BOOK-2)', async () => {
        renderPage()
        fillRequiredFields()
        fireEvent.change(document.getElementById('ship-estimated-value') as HTMLElement, { target: { value: '50000' } })

        fireEvent.click(screen.getByRole('button', { name: 'Book Now' }))
        expect(await screen.findByText('Booking Confirmed!')).toBeTruthy()
        const payload = api.createBooking.mock.calls[0][0]
        expect(payload.estimated_value).toBe(50000)
        expect(payload.estimated_cost).toBe(cityFreight('Mumbai', 'Pune', 'eicher_14ft'))
    })

    it('a booking with no goods value saves estimated_value 0 and a rate-card estimated_cost, never ₹0 freight (BOOK-2)', async () => {
        renderPage()
        fillRequiredFields()

        fireEvent.click(screen.getByRole('button', { name: 'Book Now' }))
        expect(await screen.findByText('Booking Confirmed!')).toBeTruthy()
        const payload = api.createBooking.mock.calls[0][0]
        expect(payload.estimated_cost).toBe(cityFreight('Mumbai', 'Pune', 'eicher_14ft'))
    })

    it('renders the booking heading, named controls and the submit action', () => {
        renderPage()

        expect(screen.getByRole('heading', { name: 'Book a Truck' })).toBeTruthy()
        expect(screen.getByRole('button', { name: 'Go back' })).toBeTruthy()
        expect(screen.getByRole('button', { name: 'Book Now' })).toBeTruthy()
        expect(document.getElementById('ship-weight-kg')).toBeTruthy()
    })

    it('shows the freight estimate in km and rupees before booking, and saves it as estimated_cost (BOOK-2)', async () => {
        renderPage()
        fillRequiredFields()
        expect(screen.getByTestId('ship-freight-estimate').textContent).toMatch(/Estimated freight: about \d+ km, ₹[\d,]+ at ₹22\/km/)

        fireEvent.click(screen.getByRole('button', { name: 'Book Now' }))
        expect(await screen.findByText('Booking Confirmed!')).toBeTruthy()
        const payload = api.createBooking.mock.calls[0][0]
        expect(payload.estimated_cost).toBe(cityFreight('Mumbai', 'Pune', 'eicher_14ft'))
        expect(payload.estimated_cost).toBeGreaterThan(0)
    })

    it('an unknown city shows the reason and blocks the booking, so nothing is sent and no 0 fare is saved (BOOK-2)', async () => {
        renderPage()
        fillRequiredFields()
        fireEvent.change(document.getElementById('ship-delivery-city') as HTMLElement, { target: { value: 'Gurgaon' } })
        expect(screen.getByTestId('ship-freight-estimate').textContent).toContain('the delivery city is not a known city')

        fireEvent.click(screen.getByRole('button', { name: 'Book Now' }))
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('the delivery city is not a known city')))
        expect(api.createBooking).not.toHaveBeenCalled()
    })

    it('books the shipment and offers the e-way bill step with the NIC coming-soon message', async () => {
        renderPage()
        fillRequiredFields()

        fireEvent.click(screen.getByRole('button', { name: 'Book Now' }))
        expect(await screen.findByText('Booking Confirmed!')).toBeTruthy()
        expect(api.createBooking).toHaveBeenCalledTimes(1)

        fireEvent.click(screen.getByRole('button', { name: 'E-Way Bill (Optional)' }))
        fireEvent.click(screen.getByRole('button', { name: 'Save E-Way Bill' }))

        await waitFor(() => expect(api.updateEWayBill).toHaveBeenCalledWith(
            'ship-uuid-1',
            'user-1',
            expect.objectContaining({ consignor_gstin: null, consignee_gstin: null }),
        ))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith(
            'E-way bill details saved. No e-way bill has been generated on the NIC portal.',
        ))
    })

    it('the e-way bill save says no e-way bill was generated on NIC (regression)', async () => {
        renderPage()
        fillRequiredFields()

        fireEvent.click(screen.getByRole('button', { name: 'Book Now' }))
        expect(await screen.findByText('Booking Confirmed!')).toBeTruthy()

        fireEvent.click(screen.getByRole('button', { name: 'E-Way Bill (Optional)' }))
        fireEvent.click(screen.getByRole('button', { name: 'Save E-Way Bill' }))

        await waitFor(() => expect(toast.success).toHaveBeenCalledWith(
            'E-way bill details saved. No e-way bill has been generated on the NIC portal.',
        ))
        expect(toast.success).not.toHaveBeenCalledWith('E-way bill saved — NIC API integration coming soon')
    })

    it('shows the error toast and keeps the form when the booking request fails', async () => {
        api.createBooking.mockRejectedValue(new Error('insert failed'))
        renderPage()
        fillRequiredFields()

        fireEvent.click(screen.getByRole('button', { name: 'Book Now' }))

        await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Something went wrong'))
        expect(screen.getByRole('button', { name: 'Book Now' })).toBeTruthy()
        expect(screen.queryByText('Booking Confirmed!')).toBeNull()
    })

    it('refuses a weight above the chosen truck payload and suggests the next type up (BOOK-15)', async () => {
        renderPage()
        fillRequiredFields()
        fireEvent.change(document.getElementById('ship-truck-type') as HTMLElement, { target: { value: 'tata_407' } })
        fireEvent.change(document.getElementById('ship-weight-kg') as HTMLElement, { target: { value: '3000' } })

        expect(screen.getByRole('alert').textContent).toBe(
            'Tata 407 (2.5T) carries up to 2.5T. Choose Eicher 14ft (4T) or a bigger truck.'
        )
        fireEvent.click(screen.getByRole('button', { name: 'Book Now' }))
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith(
            'Tata 407 (2.5T) carries up to 2.5T. Choose Eicher 14ft (4T) or a bigger truck.'
        ))
        expect(api.createBooking).not.toHaveBeenCalled()
    })

    it('the pickup date minimum is the local date, not the UTC date (BOOK-22)', () => {
        // 01:30 IST on 7 Dec is still 6 Dec in UTC: the old toISOString() minimum allowed yesterday.
        const previousTz = process.env.TZ
        process.env.TZ = 'Asia/Kolkata'
        vi.useFakeTimers({ toFake: ['Date'] })
        try {
            vi.setSystemTime(new Date('2026-12-06T20:00:00Z'))
            renderPage()
            expect(document.getElementById('ship-pickup-date')?.getAttribute('min')).toBe('2026-12-07')
        } finally {
            vi.useRealTimers()
            process.env.TZ = previousTz
        }
    })

    it('the success screen says how many drivers were contacted (BOOK-8)', async () => {
        renderPage()
        fillRequiredFields()
        fireEvent.click(screen.getByRole('button', { name: 'Book Now' }))
        expect(await screen.findByText('Your booking was sent to 3 drivers. You will see the driver on the Tracking page once one accepts.')).toBeTruthy()
    })

    it('the success screen never claims matching started when no driver was contacted (BOOK-8)', async () => {
        api.rpc.mockResolvedValue({ data: 0, error: null })
        renderPage()
        fillRequiredFields()
        fireEvent.click(screen.getByRole('button', { name: 'Book Now' }))
        expect(await screen.findByText('No driver with this truck type is free right now. Open Tracking and use Find drivers again in a few minutes.')).toBeTruthy()
        expect(screen.queryByText(/matching will begin shortly/)).toBeNull()
    })

    it('the success screen says when drivers could not be contacted (BOOK-8)', async () => {
        api.rpc.mockResolvedValue({ data: null, error: { message: 'boom' } })
        renderPage()
        fillRequiredFields()
        fireEvent.click(screen.getByRole('button', { name: 'Book Now' }))
        expect(await screen.findByText('Your booking is saved, but drivers could not be contacted just now. Open Tracking and use Find drivers again.')).toBeTruthy()
    })

    it('the success heading does not say Booking Confirmed! when no driver was notified (BOOK-8)', async () => {
        api.rpc.mockResolvedValue({ data: null, error: { message: 'boom' } })
        renderPage()
        fillRequiredFields()
        fireEvent.click(screen.getByRole('button', { name: 'Book Now' }))
        expect(await screen.findByText('Booking saved, driver not notified')).toBeTruthy()
        expect(screen.queryByText('Booking Confirmed!')).toBeNull()
    })

    describe('from the packing plan (BOOK-9, BOOK-24)', () => {
        const draft = {
            vehicleType: 'tata_407',
            truckName: 'Tata 407',
            weightKg: 460,
            volumeM3: 1.18,
            packedCount: 4,
            unfitCount: 1,
            origin: 'Delhi',
            destination: 'Jaipur',
            goodsDescription: '4 packages from packing plan',
        }
        const renderFromPacking = () =>
            render(
                createElement(
                    MemoryRouter,
                    { initialEntries: [{ pathname: '/booking/new', state: { fromPacking: draft } }] },
                    createElement(NewShipmentPage),
                ),
            )

        it('fills the truck type, packed weight, route and goods from the packing plan', () => {
            renderFromPacking()
            expect((document.getElementById('ship-truck-type') as HTMLSelectElement).value).toBe('tata_407')
            expect((document.getElementById('ship-weight-kg') as HTMLInputElement).value).toBe('460')
            expect((document.getElementById('ship-pickup-city') as HTMLInputElement).value).toBe('Delhi')
            expect((document.getElementById('ship-delivery-city') as HTMLInputElement).value).toBe('Jaipur')
            expect(screen.getByTestId('ship-from-packing').textContent).toContain('Tata 407')
            expect(screen.getByTestId('ship-from-packing').textContent).toContain('1 item did not fit')
        })

        it('books the packed load with its volume and dispatches it to drivers', async () => {
            renderFromPacking()
            fireEvent.change(document.getElementById('ship-pickup-date') as HTMLElement, { target: { value: '2027-01-10' } })
            fireEvent.click(screen.getByRole('button', { name: 'Book Now' }))
            expect(await screen.findByText('Booking Confirmed!')).toBeTruthy()
            const payload = api.createBooking.mock.calls[0][0]
            expect(payload.total_weight).toBe(460)
            expect(payload.total_volume).toBe(1.18)
            expect(payload.vehicle_type).toBe('tata_407')
            expect(payload.estimated_cost).toBe(cityFreight('Delhi', 'Jaipur', 'tata_407'))
            expect(api.rpc).toHaveBeenCalledWith('dispatch_job_to_drivers', { p_shipment_id: 'ship-uuid-1', p_vehicle_type: 'tata_407' })
            expect(payload.sale_order_id).toBeUndefined()
            expect(api.saleOrderStatus).not.toHaveBeenCalled()
        })

        it('links the sale order the packing plan came from and marks it processing', async () => {
            render(
                createElement(
                    MemoryRouter,
                    { initialEntries: [{ pathname: '/booking/new', state: { fromPacking: { ...draft, saleOrderId: 'so-1' } } }] },
                    createElement(NewShipmentPage),
                ),
            )
            fireEvent.change(document.getElementById('ship-pickup-date') as HTMLElement, { target: { value: '2027-01-10' } })
            fireEvent.click(screen.getByRole('button', { name: 'Book Now' }))
            expect(await screen.findByText('Booking Confirmed!')).toBeTruthy()
            expect(api.createBooking.mock.calls[0][0].sale_order_id).toBe('so-1')
            await waitFor(() => expect(api.saleOrderStatus).toHaveBeenCalledWith('so-1', 'processing'))
        })

        const bookFrom = async (fromPacking: Record<string, unknown>) => {
            render(
                createElement(
                    MemoryRouter,
                    { initialEntries: [{ pathname: '/booking/new', state: { fromPacking } }] },
                    createElement(NewShipmentPage),
                ),
            )
            fireEvent.change(document.getElementById('ship-pickup-date') as HTMLElement, { target: { value: '2027-01-10' } })
            fireEvent.click(screen.getByRole('button', { name: 'Book Now' }))
            expect(await screen.findByText('Booking Confirmed!')).toBeTruthy()
            return api.createBooking.mock.calls[0][0]
        }

        it('marks the booking as part of the sale order when items did not fit, so the trip does not deliver the whole order', async () => {
            const payload = await bookFrom({ ...draft, unfitCount: 2, saleOrderId: 'so-1' })
            expect(payload.sale_order_id).toBe('so-1')
            expect(payload.sale_order_partial).toBe(true)
        })

        it('a booking that carries the whole sale order is not marked partial', async () => {
            const payload = await bookFrom({ ...draft, unfitCount: 0, saleOrderId: 'so-1' })
            expect(payload.sale_order_id).toBe('so-1')
            expect(payload.sale_order_partial).toBeUndefined()
        })

        it('a packing booking with no sale order is never marked partial', async () => {
            const payload = await bookFrom({ ...draft, unfitCount: 2 })
            expect(payload.sale_order_partial).toBeUndefined()
        })
    })

    describe('from a saved route (BOOK-28)', () => {
        const fromRoute = {
            routeId: 'route-1',
            routeName: 'Weekly run',
            origin: 'Delhi',
            destination: 'Agra',
            via: ['Jaipur'],
            vehicleType: 'tata_407',
            km: 512,
        }
        const renderFromRoute = (state: unknown = { fromRoute }) =>
            render(
                createElement(
                    MemoryRouter,
                    { initialEntries: [{ pathname: '/booking/new', state }] },
                    createElement(NewShipmentPage),
                ),
            )

        it('fills the pickup, drop and truck type, and shows the route with its rate-card estimate', () => {
            renderFromRoute()
            expect((document.getElementById('ship-pickup-city') as HTMLInputElement).value).toBe('Delhi')
            expect((document.getElementById('ship-delivery-city') as HTMLInputElement).value).toBe('Agra')
            expect((document.getElementById('ship-truck-type') as HTMLSelectElement).value).toBe('tata_407')
            const panel = screen.getByTestId('ship-from-route').textContent ?? ''
            expect(panel).toContain('Delhi → Jaipur → Agra')
            expect(panel).toContain('₹9,216 at ₹18/km')
        })

        it('the estimate follows the truck type chosen on the form', () => {
            renderFromRoute()
            fireEvent.change(document.getElementById('ship-truck-type') as HTMLElement, { target: { value: 'eicher_14ft' } })
            expect(screen.getByTestId('ship-from-route').textContent).toContain('₹11,264 at ₹22/km')
        })

        it('links the booking to the route and saves its rate-card estimate as the freight', async () => {
            renderFromRoute()
            fireEvent.change(document.getElementById('ship-weight-kg') as HTMLElement, { target: { value: '1200' } })
            fireEvent.change(document.getElementById('ship-pickup-date') as HTMLElement, { target: { value: '2027-01-10' } })
            fireEvent.click(screen.getByRole('button', { name: 'Book Now' }))
            expect(await screen.findByText('Booking Confirmed!')).toBeTruthy()
            const payload = api.createBooking.mock.calls[0][0]
            expect(payload.route_id).toBe('route-1')
            expect(payload.origin).toBe('Delhi')
            expect(payload.destination).toBe('Agra')
            expect(payload.vehicle_type).toBe('tata_407')
            expect(payload.estimated_cost).toBe(9216)
        })

        it('saves the stops on the way, in route order, with the route link', async () => {
            renderFromRoute({ fromRoute: { ...fromRoute, via: ['Jaipur', 'Dausa'] } })
            fireEvent.change(document.getElementById('ship-weight-kg') as HTMLElement, { target: { value: '1200' } })
            fireEvent.change(document.getElementById('ship-pickup-date') as HTMLElement, { target: { value: '2027-01-10' } })
            fireEvent.click(screen.getByRole('button', { name: 'Book Now' }))
            expect(await screen.findByText('Booking Confirmed!')).toBeTruthy()
            const payload = api.createBooking.mock.calls[0][0]
            expect(payload.route_id).toBe('route-1')
            expect(payload.via_stops).toEqual(['Jaipur', 'Dausa'])
        })

        it('a different case or extra spaces in the pickup or drop still keeps the route', async () => {
            renderFromRoute()
            fireEvent.change(document.getElementById('ship-pickup-city') as HTMLElement, { target: { value: ' delhi ' } })
            fireEvent.change(document.getElementById('ship-delivery-city') as HTMLElement, { target: { value: 'AGRA' } })
            expect(screen.getByTestId('ship-from-route')).toBeTruthy()
            fireEvent.change(document.getElementById('ship-weight-kg') as HTMLElement, { target: { value: '1200' } })
            fireEvent.change(document.getElementById('ship-pickup-date') as HTMLElement, { target: { value: '2027-01-10' } })
            fireEvent.click(screen.getByRole('button', { name: 'Book Now' }))
            expect(await screen.findByText('Booking Confirmed!')).toBeTruthy()
            expect(api.createBooking.mock.calls[0][0].route_id).toBe('route-1')
        })

        it.each([
            ['pickup', 'ship-pickup-city', 'Jaipur'],
            ['drop', 'ship-delivery-city', 'Lucknow'],
        ])('once the %s is changed, the route summary goes and the booking carries no route link or stops', async (_label, id, value) => {
            renderFromRoute()
            fireEvent.change(document.getElementById(id) as HTMLElement, { target: { value } })
            expect(screen.queryByTestId('ship-from-route')).toBeNull()
            fireEvent.change(document.getElementById('ship-weight-kg') as HTMLElement, { target: { value: '1200' } })
            fireEvent.change(document.getElementById('ship-pickup-date') as HTMLElement, { target: { value: '2027-01-10' } })
            fireEvent.click(screen.getByRole('button', { name: 'Book Now' }))
            expect(await screen.findByText('Booking Confirmed!')).toBeTruthy()
            const payload = api.createBooking.mock.calls[0][0]
            expect(payload.route_id).toBeUndefined()
            expect(payload.via_stops).toBeUndefined()
        })

        it('changing only the truck type keeps the route link', async () => {
            renderFromRoute()
            fireEvent.change(document.getElementById('ship-truck-type') as HTMLElement, { target: { value: 'eicher_14ft' } })
            fireEvent.change(document.getElementById('ship-weight-kg') as HTMLElement, { target: { value: '1200' } })
            fireEvent.change(document.getElementById('ship-pickup-date') as HTMLElement, { target: { value: '2027-01-10' } })
            fireEvent.click(screen.getByRole('button', { name: 'Book Now' }))
            expect(await screen.findByText('Booking Confirmed!')).toBeTruthy()
            const payload = api.createBooking.mock.calls[0][0]
            expect(payload.route_id).toBe('route-1')
            expect(payload.via_stops).toEqual(['Jaipur'])
        })

        it('a booking not started from a route carries no route link', async () => {
            renderPage()
            fillRequiredFields()
            fireEvent.click(screen.getByRole('button', { name: 'Book Now' }))
            expect(await screen.findByText('Booking Confirmed!')).toBeTruthy()
            expect(api.createBooking.mock.calls[0][0].route_id).toBeUndefined()
            expect(api.createBooking.mock.calls[0][0].via_stops).toBeUndefined()
            expect(screen.queryByTestId('ship-from-route')).toBeNull()
        })
    })
})

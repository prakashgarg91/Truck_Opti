import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildLoadView, type LoadViewLine } from './loadPlan3d'
import { buildLoadViewOffThread, type LoadViewWorker } from './loadPlan3dAsync'

const line = (overrides: Partial<LoadViewLine> = {}): LoadViewLine => ({
    orderId: 'o-1', lineNo: 1, label: 'Order SO-1 line 1', units: 6, unitDimsM: [1, 1, 1],
    weightKg: 60, stackable: true, fragile: false, ...overrides,
})
const BODY = [4, 1.8, 1.8] as const

class FakeWorker implements LoadViewWorker {
    static made: FakeWorker[] = []
    posted: unknown[] = []
    terminated = false
    onmessage: ((e: MessageEvent) => void) | null = null
    onerror: ((e: ErrorEvent) => void) | null = null
    constructor() {
        FakeWorker.made.push(this)
    }
    postMessage(data: unknown) {
        this.posted.push(data)
    }
    terminate() {
        this.terminated = true
    }
}

afterEach(() => {
    FakeWorker.made = []
    vi.useRealTimers()
})

describe('buildLoadViewOffThread', () => {
    it('hands the body and lines to a worker and gives back what it answers, then stops the worker', async () => {
        const lines = [line()]
        const { result } = buildLoadViewOffThread(BODY, lines, () => new FakeWorker())
        const worker = FakeWorker.made[0]
        expect(worker.posted).toEqual([{ bodyDimsM: [4, 1.8, 1.8], lines }])
        const answer = buildLoadView(BODY, lines)
        worker.onmessage!({ data: answer } as MessageEvent)
        await expect(result).resolves.toEqual(answer)
        expect(worker.terminated).toBe(true)
    })

    it('works it out on this thread, after a pause for the screen to paint, where there are no workers', async () => {
        vi.useFakeTimers()
        let done = false
        const { result } = buildLoadViewOffThread(BODY, [line()], () => null)
        void result.then(() => {
            done = true
        })
        await Promise.resolve()
        expect(done).toBe(false)
        await vi.runAllTimersAsync()
        expect(done).toBe(true)
        expect((await result)!.boxes).toHaveLength(4)
    })

    it('falls back to this thread when the worker fails to start or errors', async () => {
        const throwing = buildLoadViewOffThread(BODY, [line()], () => {
            throw new Error('Workers blocked by policy')
        })
        expect((await throwing.result)!.boxes).toHaveLength(4)

        const failing = buildLoadViewOffThread(BODY, [line()], () => new FakeWorker())
        const worker = FakeWorker.made.at(-1)!
        worker.onerror!({ message: 'chunk failed' } as ErrorEvent)
        expect((await failing.result)!.boxes).toHaveLength(4)
        expect(worker.terminated).toBe(true)
    })

    it('stops the worker when cancelled', () => {
        const { cancel } = buildLoadViewOffThread(BODY, [line()], () => new FakeWorker())
        cancel()
        expect(FakeWorker.made[0].terminated).toBe(true)
    })
})

describe('the load view worker', () => {
    it('answers each request with buildLoadView', async () => {
        const scope = { onmessage: null as ((e: MessageEvent) => void) | null, postMessage: vi.fn() }
        vi.stubGlobal('self', scope)
        await import('../workers/loadPlan3dWorker')
        const lines = [line()]
        scope.onmessage!({ data: { bodyDimsM: BODY, lines } } as MessageEvent)
        expect(scope.postMessage).toHaveBeenCalledWith(buildLoadView(BODY, lines))
        vi.unstubAllGlobals()
    })
})

export class WebRTCTransport {
  /** @param {{iceServers?: RTCIceServer[], timeoutMs?:number}} [options] */
  constructor({ iceServers = [], timeoutMs = 15000 } = {}) {
    this.name = 'WebRTC'
    this.iceServers = iceServers
    this.timeoutMs = timeoutMs
    this.messages = new Set()
    this.closes = new Set()
    this.reliableMessages = new Set()
    this.current = null
  }
  /** @param {(bytes: Uint8Array) => void} callback */
  onMessage(callback) {
    this.messages.add(callback)
    return () => this.messages.delete(callback)
  }
  /** @param {(error: Error) => void} callback */
  onClose(callback) {
    this.closes.add(callback)
    return () => this.closes.delete(callback)
  }
  /** @param {Uint8Array} data */
  send(data) {
    const channel = this.current?.channel
    if (!(data instanceof Uint8Array) || channel?.readyState !== 'open' || channel.bufferedAmount > 2048)
      return false
    try {
      channel.send(data)
      return true
    } catch {
      return false
    }
  }
  get relayCommands() {
    return this.duplexCommands && this.current?.relay === true
  }
  get duplexCommands() {
    return this.reliable && this.current?.duplex === true
  }
  get reliable() {
    return !!(this.current?.negotiated && this.current?.reliableChannel?.readyState === 'open')
  }
  /** @param {Uint8Array} data */
  sendReliable(data) {
    const channel = this.current?.reliableChannel
    if (!this.reliable || !(data instanceof Uint8Array) || channel.bufferedAmount > 65536) return false
    try {
      channel.send(data)
      return true
    } catch {
      return false
    }
  }
  /** @param {(bytes: Uint8Array) => void} callback */
  onReliableMessage(callback) {
    this.reliableMessages.add(callback)
    const ctx = this.current
    if (ctx?.queued?.length)
      queueMicrotask(() => {
        if (this.current !== ctx || !this.reliableMessages.has(callback)) return
        const queued = ctx.queued.splice(0)
        ctx.queuedBytes = 0
        for (const bytes of queued) callback(bytes)
      })
    return () => this.reliableMessages.delete(callback)
  }
  disconnect() {
    if (this.current) this.finish(this.current, new Error('Transport disconnected'))
  }
  stopSignaling(ctx) {
    ctx.signalingActive = false
    for (const key of ['unSignal', 'unError']) {
      const unsubscribe = ctx[key]
      ctx[key] = null
      unsubscribe?.()
    }
  }
  finish(ctx, error) {
    if (this.current !== ctx) return
    this.current = null
    clearTimeout(ctx.timer)
    ctx.timer = null
    this.stopSignaling(ctx)
    ctx.abortCleanup?.()
    if (ctx.reliableChannel) {
      ctx.reliableChannel.onopen =
        ctx.reliableChannel.onmessage =
        ctx.reliableChannel.onclose =
        ctx.reliableChannel.onerror =
          null
      ctx.reliableChannel.close()
      ctx.queued = []
    }
    if (ctx.channel) {
      ctx.channel.onopen = ctx.channel.onmessage = ctx.channel.onclose = ctx.channel.onerror = null
      ctx.channel.close()
    }
    ctx.pc.onicecandidate = ctx.pc.ondatachannel = ctx.pc.onconnectionstatechange = null
    ctx.pc.close()
    if (ctx.reject) {
      const reject = ctx.reject
      ctx.reject = null
      reject(error)
    }
    if (ctx.open) for (const callback of this.closes) callback(error)
  }
  /**
   * @param {import('../contracts.js').SignalChannel} signaling
   * @param {{role:import('../contracts.js').Role,signal:AbortSignal}} options
   * @returns {Promise<void>}
   */
  connect(signaling, { role, signal } = {}) {
    if (this.current) return Promise.reject(new Error('Transport already connecting'))
    if (!['screen', 'phone'].includes(role)) return Promise.reject(new Error('Invalid role'))
    if (signal?.aborted) return Promise.reject(new Error('Connection aborted'))
    return new Promise((resolve, reject) => {
      let pc
      try {
        pc = new RTCPeerConnection({ iceServers: this.iceServers })
      } catch (error) {
        reject(error)
        return
      }
      const ctx = (this.current = {
        pc,
        channel: null,
        reliableChannel: null,
        negotiated: null,
        duplex: false,
        relay: false,
        queued: [],
        queuedBytes: 0,
        open: false,
        reject,
        timer: null,
        signalingActive: true
      })
      const alive = () => this.current === ctx
      const fail = (error) => {
        if (alive()) this.finish(ctx, error instanceof Error ? error : new Error(String(error)))
      }
      const timeout = () => {
        if (!ctx.timer)
          ctx.timer = setTimeout(() => fail(new Error('WebRTC connection timed out')), this.timeoutMs)
      }
      const abort = () => fail(new Error('Connection aborted'))
      signal?.addEventListener('abort', abort, { once: true })
      ctx.abortCleanup = () => signal?.removeEventListener('abort', abort)
      let queue = Promise.resolve(),
        candidates = []
      const enqueue = (fn) => {
        queue = queue
          .then(() => alive() && ctx.signalingActive && fn())
          .catch((error) => {
            if (alive() && ctx.signalingActive) fail(error)
          })
      }
      const sendSignal = async (value) => {
        if (!alive() || !ctx.signalingActive) return
        try {
          await signaling.send(value)
        } catch (error) {
          if (alive() && ctx.signalingActive) fail(error)
        }
      }
      const maybeReady = () => {
        if (!alive() || ctx.open || ctx.channel?.readyState !== 'open') return
        if (ctx.negotiated && ctx.reliableChannel?.readyState !== 'open') return
        if (role === 'phone' && ctx.negotiated == null) return
        ctx.open = true
        clearTimeout(ctx.timer)
        ctx.timer = null
        this.stopSignaling(ctx)
        ctx.reject = null
        resolve()
      }
      const attach = (channel) => {
        if (!alive() || ctx.channel) {
          channel.close()
          return
        }
        ctx.channel = channel
        channel.binaryType = 'arraybuffer'
        channel.onopen = maybeReady
        channel.onmessage = (event) => {
          if (!alive()) return
          const bytes =
            event.data instanceof ArrayBuffer
              ? new Uint8Array(event.data)
              : event.data instanceof Uint8Array
                ? event.data
                : null
          if (bytes) for (const callback of this.messages) callback(bytes)
        }
        channel.onclose = () => fail(new Error('WebRTC channel closed'))
        channel.onerror = () => fail(new Error('WebRTC channel error'))
      }
      const attachReliable = (channel) => {
        if (
          !alive() ||
          ctx.reliableChannel ||
          channel.ordered !== true ||
          channel.maxRetransmits != null ||
          channel.maxPacketLifeTime != null
        ) {
          channel.close()
          return
        }
        ctx.reliableChannel = channel
        channel.binaryType = 'arraybuffer'
        channel.onopen = maybeReady
        channel.onmessage = (event) => {
          if (!alive() || !ctx.negotiated) return
          const bytes =
            event.data instanceof ArrayBuffer
              ? new Uint8Array(event.data)
              : event.data instanceof Uint8Array
                ? event.data
                : null
          if (!bytes || bytes.byteLength > 4096) return
          if (!this.reliableMessages.size) {
            if (ctx.queued.length >= 32 || ctx.queuedBytes + bytes.byteLength > 65536)
              return fail(new Error('Reliable message queue exceeded'))
            ctx.queued.push(bytes)
            ctx.queuedBytes += bytes.byteLength
          } else for (const callback of this.reliableMessages) callback(bytes)
        }
        channel.onclose = () => fail(new Error('Reliable channel closed'))
        channel.onerror = () => fail(new Error('Reliable channel error'))
      }
      const applySignal = async (message) => {
        if (message?.type === 'candidate') {
          if (!pc.remoteDescription) candidates.push(message.candidate)
          else await pc.addIceCandidate(message.candidate)
          return
        }
        if (message?.type === 'offer' && role === 'screen') timeout()
        else if (!(message?.type === 'answer' && role === 'phone')) return
        ctx.negotiated = message.airpadReliable === 1
        ctx.duplex = ctx.negotiated && message.airpadDuplex === 1
        ctx.relay = ctx.duplex && message.airpadRelay === 1
        await pc.setRemoteDescription({ type: message.type, sdp: message.sdp })
        for (const candidate of candidates) {
          if (!alive() || !ctx.signalingActive) return
          await pc.addIceCandidate(candidate)
        }
        candidates = []
        if (role === 'phone' && ctx.negotiated)
          attachReliable(pc.createDataChannel('airpad-commands', { ordered: true }))
        maybeReady()
        if (role === 'screen' && alive() && ctx.signalingActive) {
          const answer = await pc.createAnswer()
          if (!alive() || !ctx.signalingActive) return
          await pc.setLocalDescription(answer)
          if (!alive() || !ctx.signalingActive) return
          await sendSignal({
            ...(pc.localDescription.toJSON ? pc.localDescription.toJSON() : pc.localDescription),
            ...(ctx.negotiated ? { airpadReliable: 1 } : {}),
            ...(ctx.duplex ? { airpadDuplex: 1 } : {}),
            ...(ctx.relay ? { airpadRelay: 1 } : {})
          })
        }
      }
      pc.onconnectionstatechange = () => {
        if (['failed', 'closed'].includes(pc.connectionState))
          fail(new Error('WebRTC connection ' + pc.connectionState))
      }
      pc.onicecandidate = (event) => {
        if (event.candidate)
          sendSignal({
            type: 'candidate',
            candidate: event.candidate.toJSON ? event.candidate.toJSON() : event.candidate
          })
      }
      pc.ondatachannel = (event) => {
        if (event.channel.label === 'airpad-commands' && role === 'screen' && ctx.negotiated)
          attachReliable(event.channel)
        else if (role === 'screen' && event.channel.label === 'airpad-input') attach(event.channel)
        else event.channel.close()
      }
      try {
        ctx.unSignal = signaling.onSignal((message) => enqueue(() => applySignal(message)))
        ctx.unError = signaling.onError((error) => {
          if (ctx.signalingActive) fail(error)
        })
        if (role === 'phone') {
          timeout()
          attach(pc.createDataChannel('airpad-input', { ordered: false, maxRetransmits: 0 }))
          enqueue(async () => {
            const offer = await pc.createOffer()
            if (!alive() || !ctx.signalingActive) return
            await pc.setLocalDescription(offer)
            if (!alive() || !ctx.signalingActive) return
            await sendSignal({
              ...(pc.localDescription.toJSON ? pc.localDescription.toJSON() : pc.localDescription),
              airpadReliable: 1,
              airpadDuplex: 1,
              airpadRelay: 1
            })
          })
        }
      } catch (error) {
        fail(error)
      }
    })
  }
}

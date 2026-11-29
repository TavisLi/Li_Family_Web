// pg wraps this Duplex in TLS. The native socket retains its bounded read buffer
// through the SSL negotiation, authentication, queries and connection shutdown.
import { Socket } from 'node:net'
import { Duplex } from 'node:stream'

export class MetadataSocket extends Duplex {
  received = 0
  #cap
  get cap() { return this.#cap }
  constructor(cap = 262144) {
    super()
    this.#cap = cap
    const raw = new Socket({ onread: {
      buffer: () => Buffer.alloc(Math.max(1, Math.min(16384, cap - this.received))),
      callback: (size, buffer) => {
        this.received += size
        if (this.received >= cap) {
          this.destroy(Object.assign(new Error('metadata response limit'), { code: 'TA_MEM_METADATA_WIRE_BUDGET' }))
          return false
        }
        const ready = this.push(buffer.subarray(0, size))
        if (!ready) raw.pause()
        return ready
      },
    } })
    this.raw = raw
    raw.once('connect', () => this.emit('connect'))
    raw.once('error', error => this.destroy(error))
    raw.once('end', () => this.push(null))
    raw.once('close', () => this.destroy())
  }
  connect(port, host) { this.raw.connect({ port, host, autoSelectFamily: false }) }
  setNoDelay(value) { this.raw.setNoDelay(value) }
  _read() { this.raw.resume() }
  _write(chunk, encoding, done) { this.raw.write(chunk, encoding, done) }
  _final(done) { this.raw.end(done) }
  _destroy(error, done) { this.raw.destroy(); done(error) }
}

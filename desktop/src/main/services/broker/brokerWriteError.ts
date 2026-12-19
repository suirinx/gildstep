// The broker may have acted before the connection failed. Never replay a write
// or present an ambiguous outcome as a definite failure.
export class BrokerWriteUnknownError extends Error {
  constructor() {
    super('The broker did not confirm the outcome. Check orders and fills before trying again.')
    this.name = 'BrokerWriteUnknownError'
  }
}

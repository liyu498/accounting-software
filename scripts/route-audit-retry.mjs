export async function auditWithContextRetry({ prepare, analyze }) {
  let retryReason = null
  for (let attempt = 0; attempt < 2; attempt++) {
    await prepare()
    try { return { result: await analyze(), retryReason } }
    catch (error) {
      const message = String(error?.message || error)
      if (attempt !== 0 || !/Execution context was destroyed|Cannot find context with specified id/i.test(message)) throw error
      retryReason = message
    }
  }
}

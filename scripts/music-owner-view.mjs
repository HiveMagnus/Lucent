// Human-readable responses for the disposable owner demo. Only the verified
// result of the authenticated owner route can supply a room for playback.
export function musicReply(action, result, baseline) {
  if (result?.reason === 'delivery_pending') {
    return action === 'play'
      ? 'Where would you like to hear jazz?'
      : 'Not saved yet. The connection was interrupted. I’ll wait for confirmation.';
  }
  if (!result || result.verified === false || result.reason) return 'I couldn’t verify your choice. Please check again.';
  if (action === 'withdraw' && result.status === 'withdrawn' && result.value === null)
    return 'Room preference withdrawn. I’ll ask next time.';
  if (result.status !== 'confirmed' || !result.value) return 'Where would you like to hear jazz?';
  if (action === 'play') return result.value === 'patio' ? 'Jazz on the patio.' : 'Jazz in the ' + result.value + '.';
  if (action === 'temporary' && baseline?.status === 'confirmed' && baseline.value && baseline.verified !== false)
    return 'The ' + result.value + ' for this conversation. The ' + baseline.value + ' is still saved.';
  if (action === 'save') return 'Saved. I’ll use the ' + result.value + ' for jazz.';
  return 'I couldn’t verify your choice. Please check again.';
}

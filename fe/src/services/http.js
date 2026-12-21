import { API_URL } from '../config.js'
import { getToken, clearSession } from '../features/auth/session.js'

export class ApiError extends Error {}

// Har admin API call ka ek wrapper: token lagata, JSON parse, error ko ApiError banata.
export async function api(path, { method = 'GET', body } = {}) {
  const token = getToken()
  let res
  try {
    res = await fetch(`${API_URL}/api/admin${path}`, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw new ApiError('Cannot reach the server. Is it running?')
  }
  const data = await res.json().catch(() => ({}))
  if (res.status === 401 && path !== '/login') {
    clearSession()
    throw new ApiError('Sign in again.')
  }
  if (!res.ok) {
    const e = new ApiError(data.message || `The server answered ${res.status}.`)
    e.data = data
    throw e
  }
  return data
}
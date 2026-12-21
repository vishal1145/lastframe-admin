// Admin ka token — sirf is browser tab ke liye.
const KEY = 'lf-admin-token'
const EMAIL = 'lf-admin-email'

export const getToken = () => sessionStorage.getItem(KEY)
export const getEmail = () => sessionStorage.getItem(EMAIL) || ''
export const isSignedIn = () => !!getToken()

export function saveSession(token, email) {
  sessionStorage.setItem(KEY, token)
  sessionStorage.setItem(EMAIL, email || '')
  announce()
}
export function clearSession() {
  sessionStorage.removeItem(KEY)
  sessionStorage.removeItem(EMAIL)
  announce()
}

// React ko batao ki sign-in badla, taaki wo login/dashboard swap kare.
const announce = () => window.dispatchEvent(new Event('lf-session'))
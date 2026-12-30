import { useState } from 'react'
import { api, ApiError } from '../../services/http.js'
import { saveSession } from '../../features/auth/session.js'

export function LoginForm() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function onSubmit(e) {
    e.preventDefault()          // form submit pe page reload mat karo
    setError('')
    setBusy(true)
    try {
      // backend pe email+password bhejo
      const data = await api('/login', { method: 'POST', body: { email, password } })
      // token + email save -> 'lf-session' signal -> screen dashboard pe swap
      saveSession(data.token, data.email)
    } catch (err) {
      // ApiError = backend ne mana kiya (galat login); warna network/server down
      setError(err instanceof ApiError ? 'Wrong email or password.' : 'Could not reach the server.')
      setBusy(false)
    }
  }

  return (
    <form className="login" onSubmit={onSubmit}>
      <img className="login-mark" src="/favicon-phoenix.png" alt="" width="72" height="72" />
      <h1>LastFrame <small>Admin</small></h1>

      <input
        type="email"
        placeholder="Email"
        value={email}
        onChange={e => setEmail(e.target.value)}
        required
      />
      <input
        type="password"
        placeholder="Password"
        value={password}
        onChange={e => setPassword(e.target.value)}
        required
      />

      {error && <p className="error">{error}</p>}

      <button type="submit" disabled={busy}>
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  )
}
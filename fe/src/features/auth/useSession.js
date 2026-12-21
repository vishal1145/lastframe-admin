import { useState, useEffect } from 'react'
import { isSignedIn, getEmail } from './session.js'

export function useSession() {
  // Abhi ka status yaad rakho (logged in? kaunsi email?)
  const [state, setState] = useState({
    signedIn: isSignedIn(),
    email: getEmail(),
  })

  useEffect(() => {
    // Jab bhi login/logout ho, status dobara padho
    const update = () => setState({
      signedIn: isSignedIn(),
      email: getEmail(),
    })

    // session.js ka 'lf-session' signal suno
    window.addEventListener('lf-session', update)

    // Component hatte to signal sunna band karo (safai)
    return () => window.removeEventListener('lf-session', update)
  }, [])

  return state
}
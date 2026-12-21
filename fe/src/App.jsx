import { useSession } from './features/auth/useSession.js'
import { LoginForm } from './features/auth/LoginForm.jsx'
import { clearSession } from './features/auth/session.js'
import { FilmList } from './features/videos/FilmList.jsx'
export default function App() {
  const { signedIn, email } = useSession()

  // Logged in nahi -> sirf login screen
  if (!signedIn) {
    return <LoginForm />
  }

  // Logged in -> dashboard
  return (
    <div className="app">
      <header className="topbar">
        <h1>LastFrame Admin</h1>
        <div className="user">
          <span>{email}</span>
          <button onClick={clearSession}>Sign out</button>
        </div>
      </header>

           <main>
        <FilmList />
      </main>
    </div>
  )
}
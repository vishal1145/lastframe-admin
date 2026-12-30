import { useSession } from './features/auth/useSession.js'
import { LoginForm } from './components/ui/LoginForm.jsx'
import { clearSession } from './features/auth/session.js'
import { FilmList } from './components/ui/FilmList.jsx'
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
        <h1>
          <img className="mark" src="/favicon-phoenix.png" alt="" width="36" height="36" />
          <span>LastFrame</span>
          <span className="wm-sub">Admin</span>
        </h1>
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
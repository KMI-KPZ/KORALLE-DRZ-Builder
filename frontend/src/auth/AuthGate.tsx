import { LogIn, LogOut } from 'lucide-react'
import { useEffect, type ReactNode } from 'react'
import { BrandMark } from '../components/Header'
import { useAuthStore } from './useAuthStore'

/** Shows the login until the user is signed in (when the backend requires it). */
export function AuthGate({ children }: { children: ReactNode }) {
  const status = useAuthStore((s) => s.status)
  const required = useAuthStore((s) => s.required)
  const error = useAuthStore((s) => s.error)
  const init = useAuthStore((s) => s.init)
  const login = useAuthStore((s) => s.login)
  const logout = useAuthStore((s) => s.logout)
  const user = useAuthStore((s) => s.user)
  const organizations = useAuthStore((s) => s.organizations)
  const platformAdmin = useAuthStore((s) => s.platformAdmin)

  useEffect(() => {
    void init()
  }, [init])

  if (status === 'init') {
    return (
      <div className="login">
        <p className="login__hint">Anmeldung wird geprüft …</p>
      </div>
    )
  }
  if ((status === 'signedOut' || status === 'error') && required) {
    return (
      <div className="login">
        <div className="login__card">
          <div className="login__brand">
            <BrandMark />
            <div>
              <div className="login__title">DRZ-Baukasten</div>
              <div className="login__sub">KORALLE</div>
            </div>
          </div>
          <button type="button" className="btn btn--primary login__button" onClick={() => void login()}>
            <LogIn size={16} aria-hidden="true" />
            Mit KORALLE-Konto anmelden
          </button>
          {error && (
            <p className="login__error" role="alert">
              {error}
            </p>
          )}
        </div>
      </div>
    )
  }
  if (status === 'signedIn' && !platformAdmin && organizations && organizations.length === 0) {
    return (
      <div className="login">
        <div className="login__card">
          <div className="login__brand">
            <BrandMark />
            <div>
              <div className="login__title">Noch kein Zugriff</div>
              <div className="login__sub">{user?.username}</div>
            </div>
          </div>
          <p className="login__text">
            Das Konto ist angemeldet, aber noch keiner Organisation zugeordnet. Bitte bei der Projektleitung freischalten
            lassen.
          </p>
          <button type="button" className="btn login__button" onClick={() => void logout()}>
            <LogOut size={16} aria-hidden="true" />
            Abmelden
          </button>
        </div>
      </div>
    )
  }
  return <>{children}</>
}

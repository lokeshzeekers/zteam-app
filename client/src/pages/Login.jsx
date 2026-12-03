import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import BrandMark from '../components/BrandMark';

function LoginIcon({ name, size = 19 }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  };

  const icons = {
    message: <><path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 8.5-8.5 8.5 8.5 0 0 1 8.5 8.5Z"/><path d="M8 12h8M8 9h5"/></>,
    folder: <><path d="M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><path d="M3 9h18"/></>,
    phone: <path d="M22 16.9v3a2 2 0 0 1-2.2 2A19.8 19.8 0 0 1 11.2 19a19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7 12.8 12.8 0 0 0 .7 2.8 2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4 12.8 12.8 0 0 0 2.8.7 2 2 0 0 1 1.7 2Z"/>,
    video: <><rect x="2" y="5" width="14" height="14" rx="3"/><path d="m16 10 5-3v10l-5-3"/></>,
    calendar: <><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18M8 14h3"/></>,
    shield: <><path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z"/><path d="m9 12 2 2 4-4"/></>,
    mail: <><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-8.9 5.7a2 2 0 0 1-2.2 0L2 7"/></>,
    lock: <><rect x="3" y="10" width="18" height="12" rx="2"/><path d="M7 10V7a5 5 0 0 1 10 0v3"/></>,
    eye: <><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></>,
    eyeOff: <><path d="m3 3 18 18"/><path d="M10.6 10.6a2 2 0 0 0 2.8 2.8"/><path d="M9.9 5.2A10.9 10.9 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.1 3.9M6.2 6.2C3.5 8 2 12 2 12s3.6 7 10 7a10 10 0 0 0 4-.8"/></>,
  };

  return <svg {...common}>{icons[name]}</svg>;
}

export default function Login() {
  const { login } = useAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function onSubmit(e) {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const user = await login(email, password);
      navigate(user.role === 'admin' ? '/admin' : '/');
    } catch (err) {
      setError(
        err?.response?.data?.error ||
        'Authentication failed. Check your credentials.'
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="auth-screen zteam-login-v2">

      {/* Decorative background and connector paths */}
      <div className="zteam-login-backdrop" aria-hidden="true">

        <svg
          className="zteam-login-vectors"
          viewBox="0 0 1440 900"
          preserveAspectRatio="xMidYMid slice"
          fill="none"
        >
          <defs>
            <linearGradient id="ztWaveOne" x1="0" y1="0" x2="1440" y2="900">
              <stop offset="0%" stopColor="#dceaff" stopOpacity=".8"/>
              <stop offset="55%" stopColor="#edf4ff" stopOpacity=".15"/>
              <stop offset="100%" stopColor="#c9ddff" stopOpacity=".7"/>
            </linearGradient>

            <linearGradient id="ztWaveTwo" x1="0" y1="900" x2="1440" y2="0">
              <stop offset="0%" stopColor="#dbeafe" stopOpacity=".1"/>
              <stop offset="100%" stopColor="#bfdbfe" stopOpacity=".45"/>
            </linearGradient>

            <linearGradient id="ztDashed" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#60a5fa"/>
              <stop offset="100%" stopColor="#2563eb"/>
            </linearGradient>
          </defs>

          {/* Soft flowing background shapes */}
          <path
            d="M-100 100 C200 0 380 80 580 180 C800 290 1030 100 1510 -40"
            fill="url(#ztWaveOne)"
            opacity=".48"
          />

          <path
            d="M-100 780 C200 650 390 820 630 800 C920 775 1190 650 1510 530 L1510 950 L-100 950Z"
            fill="url(#ztWaveTwo)"
          />

          <path
            d="M-50 210 C250 110 390 270 650 210 S1120 180 1490 280"
            stroke="#93b9f6"
            strokeOpacity=".20"
            strokeWidth="1.5"
          />

          <path
            d="M-40 680 C240 560 410 780 660 710 S1110 580 1480 680"
            stroke="#93b9f6"
            strokeOpacity=".20"
            strokeWidth="1.5"
          />

          {/* Message connector */}
          <path
            d="M160 330 C125 220 240 95 370 115 C465 120 510 150 570 190"
            stroke="url(#ztDashed)"
            strokeWidth="1.7"
            strokeDasharray="9 8"
            strokeLinecap="round"
            opacity=".8"
          />
          <path d="M565 182 L578 192 L562 196" fill="#3b82f6"/>

          {/* Phone connector */}
          <path
            d="M1120 160 C1180 100 1280 110 1320 165"
            stroke="url(#ztDashed)"
            strokeWidth="1.7"
            strokeDasharray="9 8"
            strokeLinecap="round"
            opacity=".8"
          />
          <path d="M1119 153 L1110 164 L1125 163" fill="#3b82f6"/>

          {/* Calendar connector */}
          <path
            d="M965 730 C1080 665 1190 680 1280 710"
            stroke="url(#ztDashed)"
            strokeWidth="1.7"
            strokeDasharray="9 8"
            strokeLinecap="round"
            opacity=".8"
          />

          {/* Security connector */}
          <path
            d="M1280 450 C1330 435 1340 385 1330 350"
            stroke="#60a5fa"
            strokeWidth="1.6"
            strokeDasharray="7 7"
            opacity=".65"
          />

          {/* Folder illustration connector */}
          <path
            d="M365 760 C445 720 480 760 545 765"
            stroke="#60a5fa"
            strokeWidth="1.7"
            strokeDasharray="8 8"
            opacity=".7"
          />

        </svg>

        {/* Floating icon chips */}
        <div className="zteam-icon-chip chip-message">
          <LoginIcon name="message" size={21}/>
        </div>

        <div className="zteam-icon-chip chip-files">
          <LoginIcon name="folder" size={23}/>
        </div>

        <div className="zteam-icon-chip chip-call">
          <LoginIcon name="phone" size={22}/>
        </div>

        <div className="zteam-icon-chip chip-video">
          <LoginIcon name="video" size={22}/>
        </div>

        <div className="zteam-icon-chip chip-calendar">
          <LoginIcon name="calendar" size={22}/>
        </div>

        {/* Security shield */}
        <div className="zteam-security-art">
          <svg viewBox="0 0 120 140" fill="none">
            <path
              d="M60 5 108 25V62C108 94 87 119 60 133C33 119 12 94 12 62V25L60 5Z"
              fill="#3B82F6"
              fillOpacity=".13"
            />
            <path
              d="M60 17 97 32V62C97 87 81 107 60 119C39 107 23 87 23 62V32L60 17Z"
              fill="#3B82F6"
              fillOpacity=".35"
            />
            <rect x="44" y="58" width="32" height="28" rx="6" fill="#fff"/>
            <path
              d="M50 58V49a10 10 0 0 1 20 0v9"
              stroke="#fff"
              strokeWidth="6"
              strokeLinecap="round"
            />
            <circle cx="60" cy="70" r="3" fill="#3B82F6"/>
            <path d="M60 73v6" stroke="#3B82F6" strokeWidth="3" strokeLinecap="round"/>
          </svg>
        </div>

        {/* Lower-left folder and document illustration */}
        <div className="zteam-workspace-panel">
          <svg viewBox="0 0 390 250" fill="none">
            <ellipse cx="190" cy="222" rx="172" ry="19" fill="#8CB7F5" fillOpacity=".15"/>

            {/* Left document */}
            <rect
              x="62" y="29" width="110" height="171" rx="17"
              transform="rotate(-5 62 29)"
              fill="#fff" stroke="#cbdfff" strokeWidth="2"
            />
            <rect x="81" y="55" width="70" height="9" rx="4.5" fill="#b8d1fa"/>
            <rect x="81" y="74" width="50" height="8" rx="4" fill="#d9e7fb"/>
            <rect x="81" y="148" width="67" height="8" rx="4" fill="#d9e7fb"/>
            <rect x="81" y="164" width="42" height="8" rx="4" fill="#d9e7fb"/>

            {/* Right document */}
            <rect
              x="222" y="39" width="110" height="161" rx="17"
              transform="rotate(4 222 39)"
              fill="#fff" stroke="#cbdfff" strokeWidth="2"
            />
            <rect x="245" y="65" width="67" height="9" rx="4.5" fill="#b8d1fa"/>
            <rect x="245" y="84" width="45" height="8" rx="4" fill="#d9e7fb"/>
            <rect x="245" y="153" width="70" height="8" rx="4" fill="#d9e7fb"/>
            <rect x="245" y="169" width="45" height="8" rx="4" fill="#d9e7fb"/>

            {/* Blue workspace folder */}
            <path d="M135 99H181L193 88H248Q258 88 258 99V203H135V99Z" fill="#1D4ED8"/>
            <path d="M135 113H258V203H135V113Z" fill="#3B82F6"/>
            <path d="M135 113H258V126H135Z" fill="#2563EB"/>
            <rect x="164" y="143" width="65" height="30" rx="6" fill="#fff"/>
            <rect x="176" y="153" width="41" height="9" rx="4.5" fill="#93C5FD"/>

            {/* Decorative leaves */}
            <path d="M48 202C18 188 8 158 12 132C43 144 60 168 48 202Z" fill="#BFDBFE"/>
            <path d="M50 207C23 209 8 194 2 174C28 174 47 185 50 207Z" fill="#D6E7FF"/>
            <path d="M43 200 25 163" stroke="#93B9F6" strokeWidth="1.5"/>
          </svg>
        </div>

      </div>

      {/* Login card */}
      <form
        className="auth-card zteam-login-card"
        onSubmit={onSubmit}
        noValidate={false}
      >

        {/* Existing logo - do not replace */}
        <div className="zteam-login-brand">
          <BrandMark size={40}/>
          <span className="zteam-brand-name">Zteam</span>
        </div>

        <div className="zteam-login-heading">
          <h1>Welcome Back!</h1>
          <p>Sign in to access your Zeekers workspace.</p>
        </div>

        {/* Authentication error */}
        {error && (
          <div className="auth-error zteam-login-error" role="alert">
            <span aria-hidden="true">!</span>
            <span>{error}</span>
          </div>
        )}

        {/* Work email */}
        <div className="zteam-form-group">
          <label htmlFor="zteam-email">Work Email</label>

          <div className="zteam-input-wrap">
            <span className="zteam-input-icon">
              <LoginIcon name="mail" size={19}/>
            </span>

            <input
              id="zteam-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@company.com"
              autoComplete="email"
              autoFocus
              required
            />
          </div>
        </div>

        {/* Password */}
        <div className="zteam-form-group">
          <label htmlFor="zteam-password">Password</label>

          <div className="zteam-input-wrap zteam-password-wrap">
            <span className="zteam-input-icon">
              <LoginIcon name="lock" size={19}/>
            </span>

            <input
              id="zteam-password"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your password"
              autoComplete="current-password"
              required
            />

            <button
              type="button"
              className="zteam-eye-toggle"
              onClick={() => setShowPassword((s) => !s)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              aria-pressed={showPassword}
            >
              <LoginIcon
                name={showPassword ? 'eyeOff' : 'eye'}
                size={20}
              />
            </button>
          </div>
        </div>

        {/* Sign in */}
        <button
          type="submit"
          className="zteam-login-submit"
          disabled={loading}
        >
          <span className="zteam-submit-content">
            {loading ? 'Signing in...' : 'Sign In'}
            {!loading && <span className="zteam-submit-arrow">→</span>}
          </span>
        </button>

        {/* Secure workspace footer */}
        <div className="zteam-login-secure">
          <span className="zteam-secure-line"/>
          <span className="zteam-secure-icon">
            <LoginIcon name="shield" size={17}/>
          </span>
          <span>Your workspace, securely connected.</span>
          <span className="zteam-secure-line"/>
        </div>

      </form>
    </main>
  );
}

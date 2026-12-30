import { Routes, Route, Link, Navigate } from 'react-router'
import ErrorBoundary from './components/ErrorBoundary'
import Landing from './pages/Landing'
import PollView from './pages/PollView'
import About from './pages/About'
import Privacy from './pages/Privacy'
import Terms from './pages/Terms'
import StandingAvailability from './pages/StandingAvailability'
import CallBooking from './pages/CallBooking'
import AnalyticsConsent from './components/AnalyticsConsent'

function NotFound() {
  return (
    <main style={{ maxWidth: 480, margin: '100px auto', padding: 20, textAlign: 'center' }}>
      <h1 style={{ marginBottom: 8, color: 'var(--cibc-color-text)' }}>404</h1>
      <p style={{ color: 'var(--cibc-color-text-secondary)', marginBottom: 24 }}>This page doesn't exist.</p>
      <Link to="/" style={{ color: 'var(--cibc-color-link)' }}>Go to Avails</Link>
    </main>
  )
}

export default function App() {
  return (
    <ErrorBoundary>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/about" element={<About />} />
        <Route path="/privacy" element={<Privacy />} />
        <Route path="/terms" element={<Terms />} />
        <Route path="/standing" element={<ErrorBoundary><StandingAvailability /></ErrorBoundary>} />
        <Route path="/calls/:id" element={<ErrorBoundary><CallBooking /></ErrorBoundary>} />
        {/* Everything in Avails is availability — the grid, a response, the
            heatmap — so /availability named this page with the one word that
            distinguishes it from nothing. /standing names what is actually
            different about it: it outlives any single poll. Renamed before the
            feature was announced, so no shared link could break; the redirect
            is here for links already pasted somewhere internal. */}
        <Route path="/availability" element={<Navigate to="/standing" replace />} />
        <Route path="/p/:did/:rkey" element={<ErrorBoundary><PollView /></ErrorBoundary>} />
        <Route path="/p/:slug" element={<ErrorBoundary><PollView /></ErrorBoundary>} />
        <Route path="*" element={<NotFound />} />
      </Routes>
      <AnalyticsConsent />
    </ErrorBoundary>
  )
}

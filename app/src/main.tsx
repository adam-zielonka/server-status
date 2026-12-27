import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './index.css'
import { applyAppearance, getPreferences, resolvedTheme } from './lib/preferences'

// Before the first paint, so the page never flashes in the other theme.
applyAppearance(resolvedTheme(getPreferences().theme), getPreferences().accent)

const root = document.getElementById('root')
if (!root) throw new Error('Application root was not found')
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

// Vitest globals are disabled, so @testing-library/react cannot auto-register
// its cleanup hook. Register it explicitly to isolate jsdom component tests.
afterEach(cleanup)

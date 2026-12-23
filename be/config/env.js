// Loads be/.env into process.env (values already set in the real environment win). Import this first.
import { fileURLToPath } from 'node:url'
try {
  process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url)))
} catch {
  /* no .env file: use the real environment */
}

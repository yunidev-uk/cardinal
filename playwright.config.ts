import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  timeout: 35000,
  workers: 1,
  reporter: 'list',
})

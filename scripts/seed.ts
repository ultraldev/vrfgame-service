import { buildApp } from '@/app'
import { seed } from '@/db/seed'
import { loadConfig } from '@/lib/config'

const config = loadConfig()
const app = await buildApp({ config })

await seed(app.db, {
  adminEmail: process.env.SEED_ADMIN_EMAIL,
  adminPassword: process.env.SEED_ADMIN_PASSWORD,
  nodeEnv: config.NODE_ENV,
})
app.log.info('seed complete')
await app.close()

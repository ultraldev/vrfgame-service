export function trustedCors(origins: string[]) {
  return {
    credentials: true,
    origin: origins,
  }
}

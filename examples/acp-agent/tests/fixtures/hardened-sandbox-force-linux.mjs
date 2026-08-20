// Give only sandbox-local's direct platform checks the Linux identity exercised by this fixture.
const hostPlatform = process.platform
Object.defineProperty(process, 'platform', {
  configurable: true,
  enumerable: true,
  get() {
    const directCaller = new Error().stack?.split('\n')[2] ?? ''
    return directCaller.includes('/packages/sandbox/sandbox-local/') ? 'linux' : hostPlatform
  },
})

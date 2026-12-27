// The milliseconds this process computed while fn ran. For "is it fast enough" and "does it stay linear": the time on
// the clock also counts what every other program on the PC does meanwhile.
export function cpuTime (fn) {
  const from = process.cpuUsage()
  fn()
  const { user, system } = process.cpuUsage(from)
  return (user + system) / 1000
}

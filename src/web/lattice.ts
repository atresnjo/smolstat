// The Fibonacci lattice the live globe puts its dots on: `count` points spread
// evenly over the sphere. scripts/globe.ts marks which are on land, and the
// browser rebuilds the same points from their index.
const goldenAngle = Math.PI * (3 - Math.sqrt(5))
const degrees = 180 / Math.PI

// Latitude and longitude of point `index`, in degrees.
export const latLonOf = (index: number, count: number): readonly [number, number] => {
  const y = 1 - ((index + 0.5) * 2) / count
  const theta = index * goldenAngle
  const lon = ((((theta * degrees) % 360) + 540) % 360) - 180
  return [Math.asin(y) * degrees, lon]
}

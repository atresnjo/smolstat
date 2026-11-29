// Bun's bundler turns an imported image into the URL of the copied file.
declare module "*.svg" {
  const url: string
  export default url
}

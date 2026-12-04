// Image modules for the auth artwork: Metro resolves each import to an asset id at bundle time, so the value is a number.
declare module '*.png' {
  const assetId: number;
  export default assetId;
}

declare module '*.jpg' {
  const assetId: number;
  export default assetId;
}

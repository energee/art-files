// Document helpers retain their extension for the existing filesystem scope.
// Export helpers receive exact-path permission from the native save lease.
export function saveArtifactPath(path: string, suffix: string): string {
  return path.replace(/(\.[^./\\]+)?$/, `.saving-${suffix}$1`);
}

export function isSaveArtifact(path: string): boolean {
  return /\.saving-(?:lock|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(?:label|master)$/i.test(path);
}

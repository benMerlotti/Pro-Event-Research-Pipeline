// A vendor lead's show is a plain name (e.g. "NRF 2026"). The show picker
// autocompletes from names already used so everyone reuses the same spelling.
export function cleanShowName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').slice(0, 120);
}

export function showKey(name: string): string {
  return cleanShowName(name).toLowerCase();
}

export function showFields(src?: { show?: string } | null): { show?: string } {
  return src?.show ? { show: src.show } : {};
}

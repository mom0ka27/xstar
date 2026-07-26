export type UserScript = {
  id: string;
  name: string;
  source: string;
  matches: string[];
  requires: string[];
  resources: Record<string, string>;
  connects: string[];
  values: Record<string, unknown>;
};

const stringList = (value: unknown, limit: number): string[] => Array.isArray(value)
  ? value.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean).slice(0, limit)
  : [];

export const isUrlMatched = (pattern: string, target: string): boolean => {
  try {
    const match = /^(\*|https?):\/\/([^/]+)(\/.*)$/.exec(pattern.trim());
    const url = new URL(target);
    if (!match || (match[1] !== "*" && `${match[1]}:` !== url.protocol)) return false;
    const hostname = url.hostname.toLowerCase();
    const hostPattern = match[2].toLowerCase();
    const hostMatches = hostPattern === "*" || hostPattern === hostname || (hostPattern.startsWith("*.") && hostname.endsWith(hostPattern.slice(1)));
    const pathPattern = match[3].replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
    return hostMatches && new RegExp(`^${pathPattern}$`).test(`${url.pathname}${url.search}`);
  } catch {
    return false;
  }
};

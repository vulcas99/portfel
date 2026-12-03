import { useEffect, useState } from 'react';

export interface Route {
  path: string;
  query: Record<string, string>;
}

function read(): Route {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, qs] = raw.split('?');
  return { path: path || 'dashboard', query: Object.fromEntries(new URLSearchParams(qs ?? '')) };
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(read);
  useEffect(() => {
    const h = () => setRoute(read());
    window.addEventListener('hashchange', h);
    return () => window.removeEventListener('hashchange', h);
  }, []);
  return route;
}

export function go(path: string, query?: Record<string, string>): void {
  const qs = query && Object.keys(query).length ? `?${new URLSearchParams(query).toString()}` : '';
  location.hash = `/${path}${qs}`;
}

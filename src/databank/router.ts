import { useEffect, useState } from "react";

// A hash router: #/rules lists a collection, #/rules/new creates, #/rules/<id> opens one.
// The hash survives a reload of a file:// page, which a path would not.

export type Route = { collection: string | null; id: string | null };

function parse(hash: string): Route {
  const [collection = null, id = null] = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  return { collection, id };
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parse(window.location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parse(window.location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

export const hrefOf = (collection: string, id?: string) => `#/${collection}${id ? `/${id}` : ""}`;
export const go = (collection: string, id?: string) => {
  window.location.hash = hrefOf(collection, id);
};

import type { ReactNode } from "react";

/**
 * A translated sentence with React nodes in it, e.g. a bold name inside "From {tenant}".
 * tr() leaves the {placeholders} it was not given, so whole sentences are
 * translated and the styled parts slot in where each language puts them.
 * Works in server and client components.
 */
export function rich(text: string, nodes: Record<string, ReactNode>): ReactNode[] {
  return text.split(/(\{\w+\})/g).map((part, i) => {
    const key = /^\{(\w+)\}$/.exec(part)?.[1];
    return key && key in nodes ? <span key={i}>{nodes[key]}</span> : part;
  });
}

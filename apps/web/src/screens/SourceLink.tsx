import { sourceLabel } from "../source-link.js";

interface SourceLinkProps {
  readonly url: string;
  readonly className?: string;
}

/** A link to the instance's source code (alpha A31): a new tab, never leaking the app's address. */
export function SourceLink({ url, className }: SourceLinkProps) {
  return (
    <a href={url} className={className} target="_blank" rel="noopener noreferrer">
      {sourceLabel(url)}
    </a>
  );
}

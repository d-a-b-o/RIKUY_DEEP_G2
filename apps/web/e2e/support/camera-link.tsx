import type { AnchorHTMLAttributes } from "react";

/** next/link fuera de Next (página de cámara simulada): un enlace normal. */
export default function Link({ href, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  return <a href={href} {...props} />;
}
